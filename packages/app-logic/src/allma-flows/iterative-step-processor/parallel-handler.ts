import { JSONPath } from 'jsonpath-plus';
import { v4 as uuidv4 } from 'uuid';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import {
    FlowRuntimeState,
    StepInstance,
    AggregationConfig,
    AggregationStrategy,
    AllmaError,
    BranchResult,
    ProcessorOutput,
    ProcessorInput,
    SfnActionType,
    BranchExecutionPayload,
    FlowDefinition,
    isS3OutputPointerWrapper,
    StepType,
    ENV_VAR_NAMES,
    PermanentStepError,
    S3Pointer,
    MappingEvent,
} from '@allma/core-types';
import {
    log_info, log_error, log_warn, log_debug, resolveS3Pointer, offloadIfLarge, fetchDistributedMapResults
} from '@allma/core-sdk';
import { processStepOutput, getSmartValueByJsonPath } from '../../allma-core/data-mapper.js';
import { executionLoggerClient } from '../../allma-core/execution-logger-client.js';
import { resolveNextStep } from './transition-resolver.js';
import { enforceTransitionLimits } from './transition-limits.js';
import { offloadFlowContextIfLarge } from '../../allma-core/utils/context-offload.js';
import { handleTerminalError } from './error-handler.js';

// Configure client with adaptive retry strategy to smoothly handle massive traffic spikes
const s3Client = new S3Client({ maxAttempts: 10, retryMode: 'adaptive' });
const EXECUTION_TRACES_BUCKET_NAME = process.env[ENV_VAR_NAMES.ALLMA_EXECUTION_TRACES_BUCKET_NAME];

// Reduced to 100KB to ensure that combining it with runtimeState doesn't exceed SFN's 256KB limit.
const SFN_INLINE_PAYLOAD_LIMIT_BYTES = 100 * 1024;

// Read global limit. Default to a safe "soft limit" of 20 if undefined.
const GLOBAL_MAX_CONCURRENCY_STR = process.env[ENV_VAR_NAMES.MAX_CONCURRENT_STEP_EXECUTIONS];
const GLOBAL_MAX_CONCURRENCY = GLOBAL_MAX_CONCURRENCY_STR ? parseInt(GLOBAL_MAX_CONCURRENCY_STR, 10) : 20;

// Bounded concurrency for resolving branch outputs during aggregation. An unbounded Promise.all over
// a Distributed Map's branches would hydrate every branch's full context into memory simultaneously,
// exhausting the aggregator lambda; we cap how many are resolved at once instead.
const DEFAULT_AGGREGATION_RESOLVE_CONCURRENCY = 10;
const MAX_AGGREGATION_RESOLVE_CONCURRENCY = 20;

/**
 * Maps over `items`, running at most `limit` async tasks concurrently and preserving input order in
 * the result. Used to bound how many branch contexts are materialized in memory at once during
 * parallel aggregation.
 */
async function mapWithConcurrency<T, R>(
    items: T[],
    fn: (item: T, index: number) => Promise<R>,
    limit: number,
): Promise<R[]> {
    const results: R[] = new Array(items.length);
    const workerCount = Math.min(Math.max(1, limit), items.length || 1);
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
        for (let current = nextIndex++; current < items.length; current = nextIndex++) {
            results[current] = await fn(items[current], current);
        }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
}

function aggregateBranchOutputs(
    branchOutputs: BranchResult[],
    aggregationConfig: AggregationConfig,
    runtimeState: FlowRuntimeState,
    correlationId: string
): Record<string, any> | null {
    log_debug('Aggregating branch outputs.', { branchOutputsCount: branchOutputs.length, aggregationConfig }, correlationId);

    let effectiveDataPath = aggregationConfig.dataPath;

    // SFN orchestration explicitly extracts `$.runtimeState.currentContextData.output` for inline payloads.
    // We normalize S3 payloads to match this. Therefore, the object we receive is ALREADY the output.
    // If no dataPath is provided (or if legacy '$.output' is requested), we default to root ('') to prevent null results.
    if (!effectiveDataPath || effectiveDataPath === '$.output') {
        effectiveDataPath = '';
    }

    // Step 1: Process all branch outputs to extract data or preserve errors.
    const processedOutputs = branchOutputs.map(branchResult => {
        if (branchResult.error) {
            return { branchId: branchResult.branchId, error: branchResult.error };
        }

        const dataToExtractFrom = branchResult.output;
        let extractedValue: any;

        // Failsafe: if dataPath is STILL exactly $.output, but our object doesn't possess it, safely route to root.
        if (effectiveDataPath === '$.output' && dataToExtractFrom && typeof dataToExtractFrom === 'object' && !('output' in dataToExtractFrom)) {
            effectiveDataPath = '';
        }

        if (effectiveDataPath === '' || effectiveDataPath === '$.') {
            // User explicitly requested the entire branch context (which is now just the output)
            extractedValue = dataToExtractFrom;
        } else {
            // Targeted extraction using JSONPath
            try {
                extractedValue = JSONPath({ path: effectiveDataPath!, json: dataToExtractFrom, wrap: false });
            } catch (e: any) {
                log_warn(`Failed to apply dataPath '${effectiveDataPath}' to a branch output.`, { branchId: branchResult.branchId, error: e.message }, correlationId);
                return { branchId: branchResult.branchId, error: { errorName: 'DataPathError', errorMessage: `Failed to extract data using path: ${e.message}`, isRetryable: false } };
            }
        }

        return { branchId: branchResult.branchId, output: extractedValue };
    });

    const successfulResults = processedOutputs.filter(res => !res.error).map(res => res.output);
    const errorResults = processedOutputs.filter(res => res.error);

    // Step 2: Check for failures if failOnBranchError is true.
    if (aggregationConfig.failOnBranchError && errorResults.length > 0) {
        log_error('Aggregation failed due to branch error(s) and failOnBranchError is true.', {
            branchErrors: errorResults
        }, correlationId);
        runtimeState.errorInfo = {
            errorName: 'ParallelBranchExecutionError',
            errorMessage: `One or more parallel branches failed. First error: ${errorResults[0].error?.errorMessage}`,
            errorDetails: { branchErrors: errorResults },
            isRetryable: false,
        };
        runtimeState.status = 'FAILED';
        return null;
    }

    // Step 3: Perform aggregation based on strategy.
    let aggregatedResult: any;
    switch (aggregationConfig.strategy) {
        case AggregationStrategy.MERGE_OBJECTS:
            aggregatedResult = {};
            for (const output of successfulResults) {
                if (typeof output === 'object' && output !== null && !Array.isArray(output)) {
                    Object.assign(aggregatedResult, output);
                } else {
                    log_warn('MERGE_OBJECTS strategy encountered non-object output from a branch, skipping.', { output }, correlationId);
                }
            }
            if (!aggregationConfig.failOnBranchError && errorResults.length > 0) {
                aggregatedResult._branchErrors = errorResults;
            }
            break;

        case AggregationStrategy.SUM:
            aggregatedResult = successfulResults.reduce((sum, output) => {
                if (typeof output === 'number') {
                    return sum + output;
                }
                log_warn('SUM aggregation strategy encountered non-numeric output from a branch, skipping.', { output }, correlationId);
                return sum;
            }, 0);
            break;

        case AggregationStrategy.CUSTOM_MODULE:
            log_error('CUSTOM_MODULE aggregation strategy not yet implemented.', {}, correlationId);
            aggregatedResult = successfulResults;
            break;

        case AggregationStrategy.COLLECT_ARRAY:
        default:
            if (aggregationConfig.failOnBranchError) {
                aggregatedResult = successfulResults;
            } else {
                aggregatedResult = processedOutputs.map(processedOutput => {
                    if (processedOutput.error) {
                        return { branchId: processedOutput.branchId, error: processedOutput.error };
                    } else {
                        return processedOutput.output;
                    }
                });
            }
            break;
    }

    return { aggregatedData: aggregatedResult };
}

/**
 * Determines whether a branch's (unresolved) output represents a failure by reading ONLY the small,
 * inline finalize output (`status` / `error`) — it never resolves the branch's S3 context. This lets
 * the NONE aggregation strategy honor `failOnBranchError` without paying the memory cost of hydration.
 */
function isBranchFailed(branchResult: BranchResult): { failed: boolean; error?: AllmaError } {
    if (branchResult.error) {
        return { failed: true, error: branchResult.error };
    }
    let output = branchResult.output;
    if (typeof output === 'string') {
        try {
            output = JSON.parse(output);
        } catch {
            /* not JSON — treat as a non-failure opaque output */
        }
    }
    if (output && typeof output === 'object' && output.status === 'FAILED') {
        return {
            failed: true,
            error: output.errorInfo || { errorName: 'BranchFailed', errorMessage: 'Branch flow failed', isRetryable: false },
        };
    }
    return { failed: false };
}

type MapResultsDetails = NonNullable<Exclude<ProcessorInput['parallelAggregateInput'], undefined>['mapResultsDetails']>;
type FetchableMapResultsDetails = Exclude<MapResultsDetails, BranchResult[]>;

/**
 * Whether the Distributed Map wrote a manifest we can read. Key is required because
 * fetchDistributedMapResults (core-sdk s3Utils.ts) returns [] when Bucket or Key is missing, which
 * would turn a malformed descriptor into a silent empty aggregation.
 */
function hasFetchableResultWriterManifest(details: MapResultsDetails | undefined): details is FetchableMapResultsDetails {
    return !!details && !Array.isArray(details)
        && !!details.MapRunArn && !!details.ResultWriterDetails?.Bucket && !!details.ResultWriterDetails?.Key;
}

export const handleParallelAggregation = async (
    parallelAggregateInput: Exclude<ProcessorInput['parallelAggregateInput'], undefined>,
    runtimeState: FlowRuntimeState,
    flowDef: FlowDefinition,
    correlationId: string
): Promise<{ updatedRuntimeState: FlowRuntimeState; nextStepId: string | undefined; }> => {
    log_info('Performing parallel branch aggregation.', { originalStepInstanceId: parallelAggregateInput.originalStepInstanceId }, correlationId);

    const originalStepId = parallelAggregateInput.originalStepInstanceId;
    const stepInstanceConfig = flowDef.steps[originalStepId];
    if (!stepInstanceConfig) throw new Error(`Config for parent parallel step '${originalStepId}' not found.`);

    const aggregationConfig: AggregationConfig = parallelAggregateInput.aggregationConfig || {
        strategy: AggregationStrategy.COLLECT_ARRAY,
        failOnBranchError: true,
        maxConcurrency: 0,
    };

    let branchOutputs: BranchResult[] = [];

    // The NONE strategy is a barrier that does not collect branch results. With failOnBranchError it
    // still needs the small per-branch statuses; with failOnBranchError=false it needs nothing at all,
    // so we can skip fetching the Distributed Map results entirely (pure fire-and-forget).
    const isNoneStrategy = aggregationConfig.strategy === AggregationStrategy.NONE;
    const skipBranchFetch = isNoneStrategy && !aggregationConfig.failOnBranchError;

    if (!skipBranchFetch) {
        const { mapResultsDetails } = parallelAggregateInput;
        if (hasFetchableResultWriterManifest(mapResultsDetails)) {
            log_info('Detected Distributed Map results. Fetching from S3 manifest...', { mapResultsDetails }, correlationId);
            try {
                branchOutputs = await fetchDistributedMapResults(mapResultsDetails, correlationId);
            } catch (e: any) {
                log_error(`Failed to fetch Distributed Map results: ${e.message}`, { error: e }, correlationId);
                throw new PermanentStepError(`Failed to fetch Distributed Map results: ${e.message}`);
            }
        } else if (Array.isArray(mapResultsDetails)) {
            branchOutputs = mapResultsDetails;
        } else if (parallelAggregateInput.branchOutputs) {
            branchOutputs = parallelAggregateInput.branchOutputs;
        } else {
            const message = 'Cannot aggregate parallel branches: mapResultsDetails is missing or unrecognized and no branchOutputs were provided. The Distributed Map may lack a ResultWriter.';
            log_error(message, { mapResultsDetails }, correlationId);
            throw new PermanentStepError(message);
        }
    }

    // Extract the configured dataPath DURING resolution (below), not after. Applying it here — while
    // each branch's full context is briefly in scope — means only the small extracted value is
    // retained; the full context is released before the next branch is processed. Combined with the
    // bounded concurrency below, this keeps the aggregator's memory O(concurrency) instead of
    // O(branchCount), which is what previously exhausted it. Mirrors aggregateBranchOutputs' own
    // normalization of `dataPath` (empty / '$.output' => collect the whole branch output).
    let effectiveDataPath = aggregationConfig.dataPath;
    if (!effectiveDataPath || effectiveDataPath === '$.output') {
        effectiveDataPath = '';
    }
    const extractsDataPath = effectiveDataPath !== '' && effectiveDataPath !== '$.';

    const resolveBranch = async (branchResult: BranchResult): Promise<BranchResult> => {
        let finalizeOutput = branchResult.output;

        // Parse stringified JSON output from SFN RUN_JOB execution if necessary
        if (typeof finalizeOutput === 'string') {
            try {
                finalizeOutput = JSON.parse(finalizeOutput);
            } catch (e) {
                // Not JSON, leave it as is
            }
        }

        // 1. Handle offloaded branch context first
        // SFN explicitly sets this field if it evaluates currentContextData._s3_context_pointer as present
        if (finalizeOutput && typeof finalizeOutput === 'object' && finalizeOutput._branch_context_s3_pointer) {
            log_info(`Resolving S3 branch context pointer for branch '${branchResult.branchId}' before aggregation.`, {}, correlationId);
            try {
                const resolvedContext = await resolveS3Pointer(finalizeOutput._branch_context_s3_pointer, correlationId, true);
                finalizeOutput = resolvedContext.output || {};
            } catch (e: any) {
                log_error(`Failed to resolve S3 pointer for branch '${branchResult.branchId}'. Treating as branch error.`, { error: e.message }, correlationId);
                return {
                    branchId: branchResult.branchId,
                    error: { errorName: 'S3PointerResolutionError', errorMessage: e.message, isRetryable: false }
                };
            }
        }

        // Handle Branch's FinalizeOutput object appropriately
        if (finalizeOutput && typeof finalizeOutput === 'object') {
            if (finalizeOutput.status === 'FAILED') {
                return {
                    branchId: branchResult.branchId,
                    error: finalizeOutput.errorInfo || { errorName: 'BranchFailed', errorMessage: 'Branch flow failed', isRetryable: false }
                };
            }

            if (finalizeOutput.finalContextDataS3Pointer) {
                log_info(`Resolving S3 final context pointer for branch '${branchResult.branchId}' before aggregation.`, {}, correlationId);
                try {
                    const resolvedData = await resolveS3Pointer(finalizeOutput.finalContextDataS3Pointer, correlationId, true);
                    finalizeOutput = resolvedData;
                } catch (e: any) {
                    log_error(`Failed to resolve S3 pointer for branch '${branchResult.branchId}'. Treating as branch error.`, { error: e.message }, correlationId);
                    return {
                        branchId: branchResult.branchId,
                        error: { errorName: 'S3PointerResolutionError', errorMessage: e.message, isRetryable: false }
                    };
                }
            } else if (finalizeOutput.finalContextData) {
                finalizeOutput = finalizeOutput.finalContextData;
            }
        }

        // Fallback for standard S3 output pointers if manually passed or correctly extracted
        if (finalizeOutput && isS3OutputPointerWrapper(finalizeOutput)) {
            log_info(`Resolving direct S3 output pointer for branch '${branchResult.branchId}' before aggregation.`, {}, correlationId);
            try {
                const resolvedData = await resolveS3Pointer(finalizeOutput._s3_output_pointer, correlationId, true);
                const { _s3_output_pointer, ...otherKeys } = finalizeOutput;

                // SFN inline naturally returns $.runtimeState.currentContextData.output
                // _s3_output_pointer resolves to the FULL currentContextData.
                // We must extract `.output` here so S3 payloads structurally match inline payloads.
                let normalizedOutput = resolvedData;
                if (resolvedData && typeof resolvedData === 'object' && 'output' in resolvedData) {
                    normalizedOutput = resolvedData.output;
                }

                if (Object.keys(otherKeys).length > 0) {
                    if (typeof normalizedOutput === 'object' && normalizedOutput !== null && !Array.isArray(normalizedOutput)) {
                        finalizeOutput = { ...normalizedOutput, ...otherKeys };
                    } else {
                        finalizeOutput = { content: normalizedOutput, ...otherKeys };
                    }
                } else {
                    finalizeOutput = normalizedOutput;
                }
            } catch (e: any) {
                return { branchId: branchResult.branchId, error: { errorName: 'S3OutputPointerResolutionError', errorMessage: e.message, isRetryable: false } };
            }
        }

        // Extract the dataPath now, while the (potentially large) full context is in scope, so only
        // the small result survives once this branch returns. A bad path is treated as a branch error,
        // matching the previous behaviour when extraction lived in aggregateBranchOutputs.
        if (extractsDataPath) {
            try {
                finalizeOutput = JSONPath({ path: effectiveDataPath, json: finalizeOutput, wrap: false });
            } catch (e: any) {
                log_warn(`Failed to apply dataPath '${effectiveDataPath}' to a branch output.`, { branchId: branchResult.branchId, error: e.message }, correlationId);
                return { branchId: branchResult.branchId, error: { errorName: 'DataPathError', errorMessage: `Failed to extract data using path: ${e.message}`, isRetryable: false } };
            }
        }

        return { ...branchResult, output: finalizeOutput };
    };

    let resolvedBranchOutputs: BranchResult[];
    let aggregationResult: Record<string, any> | null;

    if (isNoneStrategy) {
        // Barrier: skip resolving/collecting branch contexts entirely (the memory-heavy work that
        // OOMs on large fan-outs). Only honor failOnBranchError from the small inline branch statuses.
        resolvedBranchOutputs = [];
        const failedBranches = aggregationConfig.failOnBranchError
            ? branchOutputs.map(isBranchFailed).filter(result => result.failed)
            : [];

        if (failedBranches.length > 0) {
            log_error('NONE aggregation: one or more branches failed and failOnBranchError is true.', { failedCount: failedBranches.length }, correlationId);
            runtimeState.errorInfo = {
                errorName: 'ParallelBranchExecutionError',
                errorMessage: `One or more parallel branches failed. First error: ${failedBranches[0].error?.errorMessage}`,
                errorDetails: { branchErrors: failedBranches.map(result => result.error) },
                isRetryable: false,
            };
            runtimeState.status = 'FAILED';
            aggregationResult = null;
        } else {
            // A small summary stands in for the (deliberately uncollected) branch results.
            aggregationResult = {
                aggregatedData: null,
                aggregationSkipped: true,
                ...(skipBranchFetch ? {} : { branchCount: branchOutputs.length, failedBranchCount: 0 }),
            };
            log_info('NONE aggregation strategy: branch results were not collected (barrier only).', { branchCount: skipBranchFetch ? undefined : branchOutputs.length }, correlationId);
        }
    } else {
        const resolveConcurrency = Math.min(
            Math.max(1, aggregationConfig.maxConcurrency || DEFAULT_AGGREGATION_RESOLVE_CONCURRENCY),
            MAX_AGGREGATION_RESOLVE_CONCURRENCY,
        );
        resolvedBranchOutputs = await mapWithConcurrency(branchOutputs, resolveBranch, resolveConcurrency);

        // dataPath extraction has already been applied per branch above, so clear it here to avoid a
        // second (redundant) extraction pass in aggregateBranchOutputs.
        aggregationResult = aggregateBranchOutputs(
            resolvedBranchOutputs,
            { ...aggregationConfig, dataPath: undefined },
            runtimeState,
            correlationId
        );
    }

    if (aggregationResult === null) {
        // Explicitly log the failure state of the aggregator
        if (runtimeState.enableExecutionLogs) {
            await executionLoggerClient.logStepExecution({
                flowExecutionId: correlationId,
                stepInstanceId: originalStepId,
                stepDefinitionId: stepInstanceConfig.stepDefinitionId || 'parallel_fork_manager',
                stepType: 'PARALLEL_AGGREGATOR',
                status: 'FAILED',
                startTime: runtimeState._internal?.currentStepStartTime || new Date().toISOString(),
                eventTimestamp: new Date().toISOString(),
                endTime: new Date().toISOString(),
                inputMappingResult: resolvedBranchOutputs, // Log the actual resolved outputs used for aggregation
                errorInfo: runtimeState.errorInfo,
                outputMappingContext: runtimeState.currentContextData,
            });
        }
        const branchFailure = Object.assign(new Error(runtimeState.errorInfo!.errorMessage), {
            name: runtimeState.errorInfo!.errorName,
            details: runtimeState.errorInfo!.errorDetails,
        });
        runtimeState.currentStepInstanceId = originalStepId;
        const failedState = await handleTerminalError(branchFailure, stepInstanceConfig, runtimeState);
        return { updatedRuntimeState: failedState, nextStepId: failedState.currentStepInstanceId };
    }

    if (!EXECUTION_TRACES_BUCKET_NAME) {
        throw new PermanentStepError('ALLMA_EXECUTION_TRACES_BUCKET_NAME is not configured.');
    }

    const s3KeyPrefix = `step_outputs/${runtimeState.flowExecutionId}/${originalStepId}`;
    let finalOutputForMapping;

    if (stepInstanceConfig.forceS3Offload) {
        log_info(`'forceS3Offload' is true for step '${originalStepId}'. Offloading output regardless of size.`, {}, correlationId);
        finalOutputForMapping = await offloadIfLarge(aggregationResult, EXECUTION_TRACES_BUCKET_NAME, s3KeyPrefix, correlationId, 0);
    } else if (stepInstanceConfig.disableS3Offload) {
        log_info(`S3 offload is disabled for step '${originalStepId}'.`, {}, correlationId);
        finalOutputForMapping = aggregationResult;
    } else {
        // Automatically offload the result if it's large, preventing Step Functions DataLimitExceeded error
        finalOutputForMapping = await offloadIfLarge(aggregationResult, EXECUTION_TRACES_BUCKET_NAME, s3KeyPrefix, correlationId);
    }

    const effectiveOutputMappings = stepInstanceConfig.outputMappings === undefined
        ? { [`$.steps_output.${originalStepId}`]: '$' }
        : stepInstanceConfig.outputMappings;

    let outputMappingEvents: MappingEvent[] = [];
    if (Object.keys(effectiveOutputMappings).length > 0 && finalOutputForMapping) {
        outputMappingEvents = await processStepOutput(effectiveOutputMappings, finalOutputForMapping, runtimeState.currentContextData, correlationId);
    }

    const { nextStepId: resolvedStepId, transitionDetails } = await resolveNextStep(stepInstanceConfig, runtimeState);
    const { nextStepId } = enforceTransitionLimits(stepInstanceConfig, resolvedStepId, transitionDetails, runtimeState, correlationId);

    const eventTimestamp = new Date().toISOString();
    if (runtimeState.enableExecutionLogs) {
        await executionLoggerClient.logStepExecution({
            flowExecutionId: correlationId,
            stepInstanceId: originalStepId,
            stepDefinitionId: stepInstanceConfig.stepDefinitionId || 'parallel_fork_manager',
            stepType: 'PARALLEL_AGGREGATOR',
            status: 'COMPLETED',
            startTime: runtimeState._internal?.currentStepStartTime || new Date().toISOString(),
            eventTimestamp: eventTimestamp,
            endTime: eventTimestamp,
            inputMappingResult: resolvedBranchOutputs, // Record the actual array we tried to aggregate
            outputData: finalOutputForMapping,
            mappingEvents: outputMappingEvents,
            outputMappingContext: runtimeState.currentContextData, // Ensured the final context is captured
            logDetails: {
                transitionEvaluation: transitionDetails,
            }
        });
    }

    return { updatedRuntimeState: runtimeState, nextStepId };
};

export const handleParallelFork = async (
    stepInstanceConfig: StepInstance,
    runtimeState: FlowRuntimeState,
    correlationId: string
): Promise<ProcessorOutput | null> => {
    if (stepInstanceConfig.stepType !== StepType.PARALLEL_FORK_MANAGER) {
        throw new Error(`handleParallelFork called with incorrect step type: ${stepInstanceConfig.stepType}`);
    }

    log_info(`Step '${stepInstanceConfig.stepInstanceId}' is a parallel fork. Preparing branches.`, {}, correlationId);

    const { itemsPath, parallelBranches, aggregationConfig } = stepInstanceConfig;

    const branchTemplates = parallelBranches || [];
    if (branchTemplates.length === 0) {
        log_warn(`Step '${stepInstanceConfig.stepInstanceId}' is PARALLEL_FORK_MANAGER but has no parallelBranches defined.`, {}, correlationId);
        return null;
    }

    if (!itemsPath) {
        throw new Error(`Parallel fork step '${stepInstanceConfig.stepInstanceId}' must have an 'itemsPath' defined.`);
    }

    const userMaxConcurrency = aggregationConfig?.maxConcurrency;
    const safeLimit = Math.max(1, Math.floor(GLOBAL_MAX_CONCURRENCY * 0.8));
    let effectiveMaxConcurrency = safeLimit;
    if (userMaxConcurrency && userMaxConcurrency > 0) {
        effectiveMaxConcurrency = Math.min(userMaxConcurrency, safeLimit);
        if (effectiveMaxConcurrency !== userMaxConcurrency) {
            log_warn(`User requested maxConcurrency ${userMaxConcurrency} clamped to ${effectiveMaxConcurrency} (80% of global limit ${GLOBAL_MAX_CONCURRENCY}).`, {}, correlationId);
        }
    } else {
        log_info(`No specific maxConcurrency set in step. Defaulting to safe limit: ${safeLimit} (80% of global limit).`, {}, correlationId);
    }

    const finalAggregationConfig: AggregationConfig = {
        strategy: AggregationStrategy.COLLECT_ARRAY,
        failOnBranchError: true,
        ...aggregationConfig,
        maxConcurrency: effectiveMaxConcurrency,
    };

    const { value: itemsValue, events } = await getSmartValueByJsonPath(itemsPath, runtimeState.currentContextData, true, correlationId);

    let itemsToProcess: any[] = [];
    if (Array.isArray(itemsValue)) {
        itemsToProcess = itemsValue;
    } else if (itemsValue) {
        itemsToProcess = [itemsValue];
    }

    if (!EXECUTION_TRACES_BUCKET_NAME) {
        throw new PermanentStepError('ALLMA_EXECUTION_TRACES_BUCKET_NAME is not configured.');
    }

    const branchesToExecute: BranchExecutionPayload[] = [];
    for (const item of itemsToProcess) {
        const itemContext = { ...runtimeState.currentContextData, currentItem: item };

        for (const branchTemplate of branchTemplates) {
            if (branchTemplate.condition) {
                const { value: conditionMet } = await getSmartValueByJsonPath(branchTemplate.condition, itemContext, true, correlationId);
                if (!conditionMet) {
                    continue;
                }
            }

            // Offload the `currentItem` if it's large before creating the payload
            const offloadedItem = await offloadIfLarge(
                item,
                EXECUTION_TRACES_BUCKET_NAME,
                `branch_inputs/${correlationId}/${branchTemplate.branchId}-${uuidv4()}`,
                correlationId
            );

            // Only put currentItem in branchInput. SFN States.JsonMerge natively merges it dynamically over S3 pointers.
            const branchInputPayload = {
                currentItem: offloadedItem,
            };

            branchesToExecute.push({
                branchId: branchTemplate.branchId,
                branchDefinition: branchTemplate,
                branchInput: branchInputPayload, // Use the minimal context for the branch
                parentFlowExecutionId: correlationId,
                parentFlowDefinitionId: runtimeState.flowDefinitionId,
                parentFlowDefinitionVersion: runtimeState.flowDefinitionVersion,
                enableExecutionLogs: runtimeState.enableExecutionLogs,
            });
        }
    }

    // Check the size of the combined branches AND the runtimeState context to ensure
    // the Lambda's response payload won't exceed the 256KB Step Functions limit.
    const branchesSize = Buffer.byteLength(JSON.stringify(branchesToExecute), 'utf-8');
    const stateSize = Buffer.byteLength(JSON.stringify(runtimeState), 'utf-8');
    const totalOutputSize = branchesSize + stateSize;

    if (totalOutputSize > SFN_INLINE_PAYLOAD_LIMIT_BYTES) {
        log_warn(`Branch payload + state is large (${totalOutputSize} bytes). Automatically creating S3 manifest and switching to Distributed Map.`, {}, correlationId);

        runtimeState.currentContextData = await offloadFlowContextIfLarge(
            runtimeState.currentContextData,
            EXECUTION_TRACES_BUCKET_NAME,
            `shared_context/${correlationId}/${stepInstanceConfig.stepInstanceId}`,
            correlationId,
            0 // Force offload for state payload limits
        );

        const manifestContent = JSON.stringify(branchesToExecute);
        const manifestKey = `manifests/${correlationId}/${stepInstanceConfig.stepInstanceId}-${new Date().toISOString()}-${uuidv4()}.json`;

        await s3Client.send(new PutObjectCommand({
            Bucket: EXECUTION_TRACES_BUCKET_NAME,
            Key: manifestKey,
            Body: manifestContent,
            ContentType: 'application/json',
        }));

        log_info(`Auto-created manifest for Distributed Map with ${branchesToExecute.length} branch executions.`, { manifestKey }, correlationId);

        return {
            runtimeState,
            sfnAction: SfnActionType.PARALLEL_FORK_S3,
            s3ItemReader: {
                bucket: EXECUTION_TRACES_BUCKET_NAME,
                key: manifestKey,
                parallelBranches: branchTemplates,
                aggregationConfig: finalAggregationConfig,
                originalStepInstanceId: stepInstanceConfig.stepInstanceId,
            }
        };
    }

    const eventTimestamp = new Date().toISOString();

    if (branchesToExecute.length === 0) {
        log_info('No branches eligible for execution in parallel step.', {}, correlationId);
        if (runtimeState.enableExecutionLogs) {
            await executionLoggerClient.logStepExecution({
                flowExecutionId: correlationId,
                stepInstanceId: stepInstanceConfig.stepInstanceId,
                stepDefinitionId: stepInstanceConfig.stepDefinitionId || 'parallel_fork_manager',
                stepType: 'PARALLEL_FORK_MANAGER',
                status: 'COMPLETED',
                startTime: runtimeState._internal?.currentStepStartTime || eventTimestamp,
                eventTimestamp: eventTimestamp,
                endTime: eventTimestamp,
                durationMs: 0,
                inputMappingContext: runtimeState.currentContextData,
                mappingEvents: events,
                outputData: {
                    itemsPath: itemsPath,
                    resolvedItemCount: itemsToProcess.length,
                    executedBranchCount: 0,
                    message: "Fork completed but no branches were executed. This is usually because the 'itemsPath' resolved to an empty array or no items met their branch conditions.",
                    itemsPreview: itemsToProcess.slice(0, 5)
                },
            });
        }
        return null;
    }

    if (runtimeState.enableExecutionLogs) {
        await executionLoggerClient.logStepExecution({
            flowExecutionId: correlationId,
            stepInstanceId: stepInstanceConfig.stepInstanceId,
            stepDefinitionId: stepInstanceConfig.stepDefinitionId || 'parallel_fork_manager',
            stepType: 'PARALLEL_FORK_MANAGER',
            status: 'COMPLETED',
            startTime: runtimeState._internal?.currentStepStartTime || eventTimestamp,
            eventTimestamp: eventTimestamp,
            endTime: eventTimestamp,
            durationMs: 0,
            inputMappingContext: runtimeState.currentContextData,
            mappingEvents: events,
            outputData: {
                itemsPath: itemsPath,
                resolvedItemCount: itemsToProcess.length,
                executedBranchCount: branchesToExecute.length,
            },
        });
    }

    return {
        runtimeState,
        sfnAction: SfnActionType.PARALLEL_FORK,
        parallelForkInput: {
            branchesToExecute: branchesToExecute,
            aggregationConfig: finalAggregationConfig,
            originalStepInstanceId: stepInstanceConfig.stepInstanceId,
        }
    };
};