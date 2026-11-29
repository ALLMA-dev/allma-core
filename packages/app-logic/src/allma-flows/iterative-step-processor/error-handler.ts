import {
    FlowRuntimeState,
    StepInstance,
    AllmaError,
} from '@allma/core-types';
import {
    log_warn,
    log_error,
} from '@allma/core-sdk';

const LAST_ERROR_CONTEXT_KEY = 'lastError';

/**
 * Handles a terminal (non-retryable) error for a step. It updates the 
 * runtimeState with error information and determines if a fallback step should be 
 * executed or if the flow should fail.
 *
 * NOTE: Logging is now handled by the step-executor's catch block. This function's
 * only responsibility is to mutate the runtime state for flow control.
 *
 * @returns The updated FlowRuntimeState, now marked as FAILED or ready for a fallback.
 */
export const handleTerminalError = async (
    error: any,
    stepInstanceConfig: StepInstance,
    runtimeState: FlowRuntimeState,
): Promise<FlowRuntimeState> => {
    const correlationId = runtimeState.flowExecutionId;
    const currentStepInstanceId = runtimeState.currentStepInstanceId!;

    // The logging is already done by the step-executor's catch block.
    // This function's only job is to update the runtimeState for the next transition.
    const errorInfo: AllmaError = {
        errorName: error.name || 'StepProcessingError',
        errorMessage: error.message,
        errorDetails: { 
            failedStepInstanceId: currentStepInstanceId, 
            cause: error.cause, 
            stack: error.stack?.substring(0, 5000),
            ...error.details // Merge details from the thrown error (e.g., dynamodb_params)
        },
        isRetryable: false,
    };
    runtimeState.errorInfo = errorInfo;

    if (stepInstanceConfig.onError?.fallbackStepInstanceId) {
        if (stepInstanceConfig.onError.logLevel === 'ERROR') {
            const configuredRetries = stepInstanceConfig.onError.retries?.count
                ?? stepInstanceConfig.onError.retryOnContentError?.count
                ?? 0;
            const attempts = runtimeState.stepRetryAttempts?.[currentStepInstanceId] ?? 0;
            const retriesExhausted = attempts >= configuredRetries;
            const errorClass = error?.constructor?.name || (error instanceof Error ? 'Error' : typeof error);
            const errorName = error?.name || 'StepProcessingError';
            const errorMessage = error?.message ?? (typeof error === 'string' ? error : 'Unknown error');

            log_error(
                `Step '${currentStepInstanceId}' failed. Transitioning to fallback step '${stepInstanceConfig.onError.fallbackStepInstanceId}'.`,
                {
                    flowId: runtimeState.flowDefinitionId,
                    flowExecutionId: correlationId,
                    stepInstanceId: currentStepInstanceId,
                    fallbackStepInstanceId: stepInstanceConfig.onError.fallbackStepInstanceId,
                    errorClass,
                    errorName,
                    errorMessage,
                    retriesExhausted,
                    FlowFallbackFired: 1,
                    _aws: {
                        Timestamp: Date.now(),
                        CloudWatchMetrics: [
                            {
                                Namespace: 'Allma',
                                Dimensions: [['flowId', 'stepInstanceId']],
                                Metrics: [{ Name: 'FlowFallbackFired' }],
                            },
                        ],
                    },
                },
                correlationId,
            );
        } else {
            log_warn(`Step '${currentStepInstanceId}' failed. Transitioning to fallback step '${stepInstanceConfig.onError.fallbackStepInstanceId}'.`, { error: error.message }, correlationId);
        }
        runtimeState.currentStepInstanceId = stepInstanceConfig.onError.fallbackStepInstanceId;
        runtimeState.status = 'RUNNING'; // Still running if there's a fallback
        // The stack is dropped: this copy travels inline and the S3 offload is skipped for steps with disableS3Offload.
        runtimeState.currentContextData = {
            ...(runtimeState.currentContextData ?? {}),
            [LAST_ERROR_CONTEXT_KEY]: { ...errorInfo, errorDetails: { ...errorInfo.errorDetails, stack: undefined } },
        };
        delete runtimeState.errorInfo; // Clear flow-level error if we have a fallback
    } else {
        log_error(`Error processing step '${currentStepInstanceId}'. No fallback configured. Flow will fail.`, { error: error.message }, correlationId);
        runtimeState.status = 'FAILED';
        runtimeState.currentStepInstanceId = undefined; // No next step, flow ends
    }
    
    return runtimeState;
};