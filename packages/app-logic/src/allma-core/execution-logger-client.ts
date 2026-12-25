import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { v4 as uuidv4 } from 'uuid';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import {
    ENV_VAR_NAMES,
    ExecutionLoggerPayload,
    S3Pointer,
    AllmaFlowExecutionRecord,
    type LogStepExecutionRecord,
    type MinimalLogStepExecutionRecord,
    isS3OutputPointerWrapper,
} from '@allma/core-types';
import { log_error, log_debug, recursivelyOffloadLargeFields } from '@allma/core-sdk';

// Configure clients with adaptive retry strategy to smoothly handle massive traffic spikes and AWS API 429 throttles
const lambdaClient = new LambdaClient({ maxAttempts: 10, retryMode: 'adaptive' });
const s3Client = new S3Client({ maxAttempts: 10, retryMode: 'adaptive' });

const EXECUTION_LOGGER_LAMBDA_ARN = process.env.EXECUTION_LOGGER_LAMBDA_ARN!;
const EXECUTION_TRACES_BUCKET_NAME = process.env[ENV_VAR_NAMES.ALLMA_EXECUTION_TRACES_BUCKET_NAME]!;
const LAMBDA_PAYLOAD_LIMIT_BYTES = 240 * 1024;
const LOG_FIELD_OFFLOAD_THRESHOLD = 50 * 1024; // 50KB

class ExecutionLoggerClient {
    private async invokeLogger(payload: ExecutionLoggerPayload, correlationId: string): Promise<void> {
        if (!EXECUTION_LOGGER_LAMBDA_ARN) {
            log_error('EXECUTION_LOGGER_LAMBDA_ARN is not configured. Cannot log execution event.', { action: payload.action }, correlationId);
            return;
        }

        try {
            const finalPayloadString = JSON.stringify(payload);
            const finalPayloadSize = Buffer.byteLength(finalPayloadString, 'utf-8');

            if (finalPayloadSize > LAMBDA_PAYLOAD_LIMIT_BYTES) {
                log_error(
                    'Minimal ExecutionLogger payload exceeds size limit. This should not happen. Event will be dropped.',
                    {
                        error: `${finalPayloadSize} byte payload is too large for the Event invocation type (limit ${LAMBDA_PAYLOAD_LIMIT_BYTES} bytes)`,
                        action: payload.action,
                    },
                    correlationId
                );
                return;
            }

            await lambdaClient.send(new InvokeCommand({
                FunctionName: EXECUTION_LOGGER_LAMBDA_ARN,
                Payload: finalPayloadString,
                InvocationType: 'Event', // Fire-and-forget
            }));
        } catch (e: any) {
            log_error('Failed to invoke ExecutionLogger Lambda.', { error: e.message, action: payload.action }, correlationId);
        }
    }

    public async createMetadataRecord(
        record: Pick<AllmaFlowExecutionRecord, 'flowExecutionId' | 'flowDefinitionId' | 'flowDefinitionVersion' | 'startTime' | 'initialInputPayload' | 'triggerSource' | 'enableExecutionLogs'>
            & Partial<Pick<AllmaFlowExecutionRecord, 'parentFlowExecutionId' | 'parentStepInstanceId' | 'rootFlowExecutionId' | 'depth' | 'executionKind' | 'notificationConfig'>>
    ): Promise<void> {
        const payload: ExecutionLoggerPayload = {
            action: 'CREATE_METADATA',
            record,
        };
        await this.invokeLogger(payload, record.flowExecutionId);
    }

    public async updateFinalStatus(
        updateData: Omit<ExecutionLoggerPayload & { action: 'UPDATE_FINAL_STATUS' }, 'action'>
    ): Promise<void> {
        const payload: ExecutionLoggerPayload = {
            action: 'UPDATE_FINAL_STATUS',
            ...updateData,
        };
        await this.invokeLogger(payload, updateData.flowExecutionId);
    }

    /**
     * Stamps live progress onto the execution's metadata record (and optionally bubbles a roll-up
     * up to the root). Fire-and-forget like the other logger actions — progress is best-effort and
     * must never slow down or fail the orchestration loop.
     */
    public async updateProgress(
        updateData: Omit<ExecutionLoggerPayload & { action: 'UPDATE_PROGRESS' }, 'action'>
    ): Promise<void> {
        const payload: ExecutionLoggerPayload = {
            action: 'UPDATE_PROGRESS',
            ...updateData,
        };
        await this.invokeLogger(payload, updateData.flowExecutionId);
    }

    /**
     * Logs a step execution.
     * Uploads the full record to S3 and sends a minimal record to DynamoDB via Lambda.
     * @returns The S3Pointer to the full record if successful, otherwise void.
     */
    public async logStepExecution(
        fullRecordData: LogStepExecutionRecord
    ): Promise<S3Pointer | void> {
        const correlationId = fullRecordData.flowExecutionId;
        const s3Identifier = `${fullRecordData.stepInstanceId}_${fullRecordData.attemptNumber || 1}`;
        log_debug(`[execution-logger-client] Logging step execution for '${fullRecordData.stepInstanceId}' using hybrid storage model.`, {}, correlationId);

        try {
            // Create a mutable copy to process for logging.
            const recordToLog = { ...fullRecordData };
            
            // Proactively and recursively offload heavy fields within the log record.
            const logArtifactPrefix = `log_artifacts/${correlationId}/${s3Identifier}`;
            
            const fieldsToProcess: (keyof LogStepExecutionRecord)[] = [
                'inputMappingResult',
                'outputData',
                'inputMappingContext',
                'outputMappingContext',
                'templateContextMappingContext',
                'logDetails',
            ];

            for (const field of fieldsToProcess) {
                if (recordToLog[field]) {
                    (recordToLog as any)[field] = await recursivelyOffloadLargeFields(
                        recordToLog[field],
                        EXECUTION_TRACES_BUCKET_NAME,
                        `${logArtifactPrefix}/${field}`, // e.g., log_artifacts/.../inputMappingResult
                        correlationId,
                        LOG_FIELD_OFFLOAD_THRESHOLD
                    );
                }
            }
            
            // ALWAYS upload the (now potentially modified) full record to S3.
            const fullRecordString = JSON.stringify(recordToLog);
            const s3Key = `full_step_records/${correlationId}/${s3Identifier}_${new Date().toISOString()}_${uuidv4()}.json`;
            
            await s3Client.send(new PutObjectCommand({
                Bucket: EXECUTION_TRACES_BUCKET_NAME,
                Key: s3Key,
                Body: fullRecordString,
                ContentType: 'application/json',
            }));

            const s3Pointer: S3Pointer = { bucket: EXECUTION_TRACES_BUCKET_NAME, key: s3Key };
            
            // Construct the minimal record for DynamoDB.
            const minimalRecordForDb: MinimalLogStepExecutionRecord = {
                flowExecutionId: fullRecordData.flowExecutionId,
                branchId: fullRecordData.branchId,
                branchExecutionId: fullRecordData.branchExecutionId,
                eventTimestamp: fullRecordData.eventTimestamp,
                stepInstanceId: fullRecordData.stepInstanceId,
                stepDefinitionId: fullRecordData.stepDefinitionId,
                stepDefinitionVersion: fullRecordData.stepDefinitionVersion,
                stepType: fullRecordData.stepType,
                flowDefinitionId: fullRecordData.flowDefinitionId,
                flowDefinitionVersion: fullRecordData.flowDefinitionVersion,
                status: fullRecordData.status,
                startTime: fullRecordData.startTime,
                endTime: fullRecordData.endTime,
                durationMs: fullRecordData.durationMs,
                ...(fullRecordData.inputTokens !== undefined && { inputTokens: fullRecordData.inputTokens }),
                ...(fullRecordData.outputTokens !== undefined && { outputTokens: fullRecordData.outputTokens }),
                ...(fullRecordData.cachedInputTokens !== undefined && { cachedInputTokens: fullRecordData.cachedInputTokens }),
                ...(fullRecordData.cacheWriteInputTokens !== undefined && { cacheWriteInputTokens: fullRecordData.cacheWriteInputTokens }),
                attemptNumber: fullRecordData.attemptNumber,
                ...(fullRecordData.errorInfo && { 
                    errorInfoSummary: {
                        errorName: fullRecordData.errorInfo.errorName,
                        errorMessage: fullRecordData.errorInfo.errorMessage,
                    }
                }),
                fullRecordS3Pointer: s3Pointer,
            };

            // Create the payload for the logger Lambda. This payload is now always small.
            const payload: ExecutionLoggerPayload = {
                action: 'LOG_STEP_EXECUTION',
                record: minimalRecordForDb,
            };

            // Invoke the logger.
            await this.invokeLogger(payload, correlationId);

            return s3Pointer;

        } catch (e: any) {
             log_error(`[execution-logger-client] Failed during S3 upload or payload construction for step '${s3Identifier}'`, { error: e.message }, correlationId);
             // We do not throw here to avoid failing the main execution flow due to a logging error.
        }
    }
}

export const executionLoggerClient = new ExecutionLoggerClient();