import { vi, describe, it, expect, beforeEach } from 'vitest';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  StepType,
  LLMProviderType,
  ContentBasedRetryableError,
  RetryableStepError,
  TransientStepError,
  PermanentStepError,
  SecurityViolationError,
  type StepHandler,
  type StepDefinition,
  type StepInstance,
} from '@allma/core-types';
import { mockClient, resetAwsClientMocks } from '../../_helpers/aws-mock.js';
import { makeStepInstance, makeRuntimeState } from '../../_helpers/fixtures.js';

// The execution-traces bucket name is read at import time; set it before importing the SUT.
vi.hoisted(() => {
  process.env.ALLMA_EXECUTION_TRACES_BUCKET_NAME = 'traces-bucket';
  process.env.ALLMA_CONFIG_TABLE_NAME = 'config-table';
});

// Inject fake step handlers via the registry seam (real handlers are covered in Phase 2).
vi.mock('../../../../src/allma-core/step-handlers/handler-registry.js');
// The logger client fans out to a downstream Lambda; stub it everywhere.
vi.mock('../../../../src/allma-core/execution-logger-client.js', () => ({
  executionLoggerClient: { logStepExecution: vi.fn().mockResolvedValue(undefined) },
}));

import * as coreSdk from '@allma/core-sdk';

const { executeStandardStep } = await import(
  '../../../../src/allma-flows/iterative-step-processor/step-executor.js'
);
const { handleTerminalError } = await import(
  '../../../../src/allma-flows/iterative-step-processor/error-handler.js'
);
const { getStepHandler } = await import(
  '../../../../src/allma-core/step-handlers/handler-registry.js'
);
const { executionLoggerClient } = await import(
  '../../../../src/allma-core/execution-logger-client.js'
);

const mockedGetStepHandler = vi.mocked(getStepHandler);
const mockedLogger = vi.mocked(executionLoggerClient);
const s3Mock = mockClient(S3Client);

/** Register a single fake handler and return its mock so calls can be asserted. */
const stubHandler = (output: unknown): ReturnType<typeof vi.fn> => {
  const handler = vi.fn().mockResolvedValue(output) as unknown as StepHandler;
  mockedGetStepHandler.mockReturnValue(handler);
  return handler as unknown as ReturnType<typeof vi.fn>;
};

const START_TIME = '2024-01-01T00:00:00.000Z';

/** Run executeStandardStep with sensible defaults; `step` doubles as the stepDef. */
const run = (step: StepInstance, runtimeState = makeRuntimeState(), stepInput: Record<string, any> = {}) =>
  executeStandardStep(
    step,
    step as unknown as StepDefinition,
    runtimeState,
    stepInput,
    [],
    START_TIME,
    'corr-1',
  );

beforeEach(() => {
  resetAwsClientMocks(s3Mock);
  s3Mock.on(PutObjectCommand).resolves({});
  mockedGetStepHandler.mockReset();
});

describe('executeStandardStep', () => {
  it('dispatches to the resolved handler and merges output under the default mapping', async () => {
    const handler = stubHandler({ outputData: { greeting: 'hi' } });
    const step = makeStepInstance({ stepInstanceId: 'step-1', defaultNextStepInstanceId: 'step-2' });
    const runtimeState = makeRuntimeState({ currentContextData: { steps_output: {} } });

    const { updatedRuntimeState, nextStepId } = await run(step, runtimeState, { seed: 1 });

    expect(handler).toHaveBeenCalledTimes(1);
    // Handler receives (stepDef, finalStepInput, runtimeState).
    expect(handler.mock.calls[0][1]).toEqual({ seed: 1 });
    expect(handler.mock.calls[0][2]).toBe(runtimeState);
    expect(nextStepId).toBe('step-2');
    expect(updatedRuntimeState.currentContextData.steps_output['step-1']).toEqual({ greeting: 'hi' });
  });

  it('renders literals into the handler input', async () => {
    const handler = stubHandler({ outputData: {} });
    const step = makeStepInstance({
      literals: { label: 'static', echo: '{{seed}}' },
    });

    await run(step, makeRuntimeState(), { seed: 42 });

    const passedInput = handler.mock.calls[0][1];
    expect(passedInput.label).toBe('static');
    // Handlebars renders against the merged context (which includes the step input).
    expect(passedInput.echo).toBe('42');
  });

  it('applies explicit output mappings into the context', async () => {
    stubHandler({ outputData: { value: { nested: 7 } } });
    const step = makeStepInstance({
      outputMappings: { '$.result': '$.value.nested' },
    });

    const { updatedRuntimeState } = await run(step);

    expect(updatedRuntimeState.currentContextData.result).toBe(7);
  });

  it('emits STARTED and COMPLETED execution logs when logging is enabled', async () => {
    stubHandler({ outputData: { ok: true } });
    const step = makeStepInstance();
    const runtimeState = makeRuntimeState({ enableExecutionLogs: true });

    await run(step, runtimeState);

    const statuses = mockedLogger.logStepExecution.mock.calls.map(c => c[0].status);
    expect(statuses).toContain('STARTED');
    expect(statuses).toContain('COMPLETED');
  });

  it('promotes cache token counts to the COMPLETED log record', async () => {
    const tokenUsage = { inputTokens: 7, outputTokens: 2, cachedInputTokens: 3000, cacheWriteInputTokens: 0 };
    stubHandler({ outputData: { ok: true, _meta: { tokenUsage } } });
    mockedLogger.logStepExecution.mockClear();

    await run(makeStepInstance(), makeRuntimeState({ enableExecutionLogs: true }));

    const completed = mockedLogger.logStepExecution.mock.calls.map(c => c[0]).find(r => r.status === 'COMPLETED');
    expect(completed).toMatchObject(tokenUsage);
  });

  describe('error handling', () => {
    it('converts a content error into a RetryableStepError while attempts remain', async () => {
      const handler = vi.fn().mockRejectedValue(new ContentBasedRetryableError('bad json'));
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);
      const step = makeStepInstance({
        onError: { retryOnContentError: { count: 3, intervalSeconds: 1, backoffRate: 1 } },
      });

      await expect(run(step)).rejects.toBeInstanceOf(RetryableStepError);
    });

    it('throws ContentBasedRetryableError when output validation fails with no retry budget', async () => {
      stubHandler({ outputData: { result: { name: 'only-name' } } });
      const step = makeStepInstance({
        outputValidation: { requiredFields: ['$.result.id'] },
      });

      await expect(run(step)).rejects.toBeInstanceOf(ContentBasedRetryableError);
    });

    it('bounds content retries when outputValidation type check fails and routes to fallbackStepInstanceId', async () => {
      const handler = stubHandler({ outputData: { anomalies: { unexpected: 'object' } } });
      const step = makeStepInstance({
        stepInstanceId: 'llm_check',
        outputValidation: {
          requiredFields: [{ path: '$.anomalies', type: 'array' }],
        },
        onError: {
          retryOnContentError: { count: 2, intervalSeconds: 1, backoffRate: 1 },
          fallbackStepInstanceId: 'fallback_step',
        },
      });
      const runtimeState = makeRuntimeState({
        currentStepInstanceId: 'llm_check',
        stepRetryAttempts: {},
      });

      // Attempt 1: stepRetryAttempts becomes 1 (< 2) -> throws RetryableStepError
      await expect(run(step, runtimeState)).rejects.toBeInstanceOf(RetryableStepError);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(runtimeState.stepRetryAttempts.llm_check).toBe(1);

      // Attempt 2: stepRetryAttempts becomes 2 (>= 2) -> throws ContentBasedRetryableError (exhausted)
      let terminalError: unknown;
      try {
        await run(step, runtimeState);
      } catch (err) {
        terminalError = err;
      }
      expect(terminalError).toBeInstanceOf(ContentBasedRetryableError);
      expect(handler).toHaveBeenCalledTimes(2);
      expect(runtimeState.stepRetryAttempts.llm_check).toBe(2);

      const terminalState = await handleTerminalError(terminalError, step, runtimeState);
      expect(terminalState.currentStepInstanceId).toBe('fallback_step');
      expect(terminalState.status).toBe('RUNNING');
    });

    it('passes outputValidation on the first try when $.anomalies is an array (including empty array)', async () => {
      const handler = stubHandler({ outputData: { anomalies: [] } });
      const step = makeStepInstance({
        stepInstanceId: 'llm_check',
        defaultNextStepInstanceId: 'next_step',
        outputValidation: {
          requiredFields: [{ path: '$.anomalies', type: 'array' }],
        },
        onError: {
          retryOnContentError: { count: 2, intervalSeconds: 1, backoffRate: 1 },
          fallbackStepInstanceId: 'fallback_step',
        },
      });

      const { nextStepId } = await run(step);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(nextStepId).toBe('next_step');
    });

    it('validates requiredFields strings and object, string, number, and boolean type checks', async () => {
      stubHandler({
        outputData: {
          present: 'ok',
          obj: { a: 1 },
          str: 'hello',
          num: 42,
          bool: false,
        },
      });
      const validStep = makeStepInstance({
        outputValidation: {
          requiredFields: [
            '$.present',
            { path: '$.obj', type: 'object' },
            { path: '$.str', type: 'string' },
          ],
          typeChecks: [
            { path: '$.num', type: 'number' },
            { path: '$.bool', type: 'boolean' },
          ],
        },
      });
      await expect(run(validStep)).resolves.toBeDefined();

      // Array is not a plain object
      stubHandler({ outputData: { obj: [1, 2] } });
      await expect(
        run(makeStepInstance({ outputValidation: { requiredFields: [{ path: '$.obj', type: 'object' }] } })),
      ).rejects.toBeInstanceOf(ContentBasedRetryableError);

      // Wrong primitive types
      stubHandler({ outputData: { str: 123 } });
      await expect(
        run(makeStepInstance({ outputValidation: { typeChecks: [{ path: '$.str', type: 'string' }] } })),
      ).rejects.toBeInstanceOf(ContentBasedRetryableError);

      stubHandler({ outputData: { num: '42' } });
      await expect(
        run(makeStepInstance({ outputValidation: { typeChecks: [{ path: '$.num', type: 'number' }] } })),
      ).rejects.toBeInstanceOf(ContentBasedRetryableError);

      stubHandler({ outputData: { bool: 'false' } });
      await expect(
        run(makeStepInstance({ outputValidation: { typeChecks: [{ path: '$.bool', type: 'boolean' }] } })),
      ).rejects.toBeInstanceOf(ContentBasedRetryableError);
    });

    it('rejects with SecurityViolationError when an LLM response trips the forbidden-string check', async () => {
      stubHandler({ outputData: { llm_response: 'the secret token is 123' } });
      const step = makeStepInstance({
        stepType: StepType.LLM_INVOCATION,
        llmProvider: LLMProviderType.GEMINI,
        modelId: 'gemini-pro',
        promptTemplateId: 'p1',
        securityValidatorConfig: { forbiddenStrings: ['secret'] },
      } as Partial<StepInstance>);

      await expect(run(step)).rejects.toBeInstanceOf(SecurityViolationError);
    });

    it('suppresses the error and writes error output when continueOnFailure is set', async () => {
      const handler = vi.fn().mockRejectedValue(new Error('boom'));
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);
      const step = makeStepInstance({
        stepInstanceId: 'step-1',
        defaultNextStepInstanceId: 'step-2',
        onError: { continueOnFailure: true },
      });
      const runtimeState = makeRuntimeState({ currentContextData: { steps_output: {} } });

      const { updatedRuntimeState, nextStepId } = await run(step, runtimeState);

      expect(nextStepId).toBe('step-2');
      const captured = updatedRuntimeState.currentContextData.steps_output['step-1'];
      expect(captured.errorMessage).toBe('boom');
      expect(captured.isRetryable).toBe(false);
    });

    it('rethrows a plain error when no fallback handling applies', async () => {
      const handler = vi.fn().mockRejectedValue(new Error('hard failure'));
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

      await expect(run(makeStepInstance())).rejects.toThrow('hard failure');
    });

    it('fails immediately as PermanentStepError without retrying and logs FAILED without RETRYING_SFN', async () => {
      const handler = vi.fn().mockRejectedValue(
        new PermanentStepError('ValidationException: Empty GSI sort key', {
          errorType: 'ValidationException',
          isRetryable: false,
        })
      );
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);
      const step = makeStepInstance({ stepInstanceId: 'persist_supplier' });
      const runtimeState = makeRuntimeState({ enableExecutionLogs: true });

      await expect(run(step, runtimeState)).rejects.toBeInstanceOf(PermanentStepError);

      // Handler is invoked exactly once (no retry attempts)
      expect(handler).toHaveBeenCalledTimes(1);

      const loggedStatuses = mockedLogger.logStepExecution.mock.calls.map(c => c[0].status);
      expect(loggedStatuses).toContain('STARTED');
      expect(loggedStatuses).toContain('FAILED');
      expect(loggedStatuses).not.toContain('RETRYING_SFN');
      expect(loggedStatuses).not.toContain('RETRYING_CONTENT');

      const failedLog = mockedLogger.logStepExecution.mock.calls
        .map(c => c[0])
        .find(r => r.status === 'FAILED');
      expect(failedLog?.errorInfo?.isRetryable).toBe(false);
      expect(failedLog?.errorInfo?.errorMessage).toBe('ValidationException: Empty GSI sort key');
    });

    it('logs RETRYING_SFN and sets isRetryable: true when failing with a persistent TransientStepError', async () => {
      vi.useFakeTimers();
      try {
        const handler = vi.fn().mockRejectedValue(new TransientStepError('Throttling: Rate exceeded'));
        mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);
        const step = makeStepInstance({ stepInstanceId: 'throttled_step' });
        const runtimeState = makeRuntimeState({ enableExecutionLogs: true });

        const rejectionPromise = expect(run(step, runtimeState)).rejects.toBeInstanceOf(TransientStepError);
        await vi.runAllTimersAsync();
        await rejectionPromise;

        // 5 internal retry attempts were made
        expect(handler).toHaveBeenCalledTimes(5);

        const loggedStatuses = mockedLogger.logStepExecution.mock.calls.map(c => c[0].status);
        expect(loggedStatuses).toContain('STARTED');
        expect(loggedStatuses).toContain('RETRYING_SFN');
        expect(loggedStatuses).not.toContain('FAILED');

        const retryingLog = mockedLogger.logStepExecution.mock.calls
          .map(c => c[0])
          .find(r => r.status === 'RETRYING_SFN');
        expect(retryingLog?.errorInfo?.isRetryable).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('transient retry loop', () => {
    it('retries a TransientStepError and then succeeds', async () => {
      vi.useFakeTimers();
      try {
        const handler = vi
          .fn()
          .mockRejectedValueOnce(new TransientStepError('throttled'))
          .mockResolvedValueOnce({ outputData: { ok: true } });
        mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

        const promise = run(makeStepInstance());
        await vi.runAllTimersAsync();
        await promise;

        expect(handler).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('onError.retries configured retry loop', () => {
    it('drives retries with count, intervalSeconds, and backoffRate and succeeds on final retry', async () => {
      vi.useFakeTimers();
      try {
        const handler = vi
          .fn()
          .mockRejectedValueOnce(new TransientStepError('fail 1'))
          .mockRejectedValueOnce(new TransientStepError('fail 2'))
          .mockRejectedValueOnce(new TransientStepError('fail 3'))
          .mockResolvedValueOnce({ outputData: { success: true } });
        mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

        const step = makeStepInstance({
          stepInstanceId: 'api_step',
          onError: {
            retries: { count: 3, intervalSeconds: 2, backoffRate: 2.0 },
          },
        });
        const runtimeState = makeRuntimeState();

        const promise = run(step, runtimeState);

        expect(handler).toHaveBeenCalledTimes(1);
        expect(runtimeState.stepRetryAttempts?.api_step).toBe(0);

        await vi.advanceTimersByTimeAsync(1999);
        expect(handler).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        expect(handler).toHaveBeenCalledTimes(2);
        expect(runtimeState.stepRetryAttempts?.api_step).toBe(1);

        await vi.advanceTimersByTimeAsync(3999);
        expect(handler).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(1);
        expect(handler).toHaveBeenCalledTimes(3);
        expect(runtimeState.stepRetryAttempts?.api_step).toBe(2);

        await vi.advanceTimersByTimeAsync(7999);
        expect(handler).toHaveBeenCalledTimes(3);

        await vi.advanceTimersByTimeAsync(1);
        expect(handler).toHaveBeenCalledTimes(4);
        expect(runtimeState.stepRetryAttempts?.api_step).toBe(3);

        const result = await promise;
        expect(result.updatedRuntimeState.currentContextData.steps_output['api_step']).toEqual({ success: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it('exhausts retries, updates stepRetryAttempts to count, logs FAILED, and rethrows', async () => {
      vi.useFakeTimers();
      try {
        const handler = vi.fn().mockRejectedValue(new TransientStepError('persistent failure'));
        mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

        const step = makeStepInstance({
          stepInstanceId: 'exhaust_step',
          onError: {
            retries: { count: 2, intervalSeconds: 1, backoffRate: 2.0 },
          },
        });
        const runtimeState = makeRuntimeState({ enableExecutionLogs: true });

        const rejectionPromise = expect(run(step, runtimeState)).rejects.toThrow('persistent failure');
        await vi.runAllTimersAsync();
        await rejectionPromise;

        expect(handler).toHaveBeenCalledTimes(3);
        expect(runtimeState.stepRetryAttempts?.exhaust_step).toBe(2);

        const loggedStatuses = mockedLogger.logStepExecution.mock.calls.map(c => c[0].status);
        expect(loggedStatuses).toContain('STARTED');
        expect(loggedStatuses).toContain('FAILED');
        expect(loggedStatuses).not.toContain('RETRYING_SFN');

        const failedLog = mockedLogger.logStepExecution.mock.calls
          .map(c => c[0])
          .find(r => r.status === 'FAILED');
        expect(failedLog?.errorInfo?.isRetryable).toBe(false);
        expect(failedLog?.attemptNumber).toBe(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it('fails immediately without retrying when count: 0', async () => {
      const handler = vi.fn().mockRejectedValue(new TransientStepError('immediate failure'));
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

      const step = makeStepInstance({
        stepInstanceId: 'zero_retries_step',
        onError: {
          retries: { count: 0, intervalSeconds: 5, backoffRate: 2.0 },
        },
      });
      const runtimeState = makeRuntimeState({ enableExecutionLogs: true });

      await expect(run(step, runtimeState)).rejects.toThrow('immediate failure');

      expect(handler).toHaveBeenCalledTimes(1);
      expect(runtimeState.stepRetryAttempts?.zero_retries_step).toBe(0);

      const failedLog = mockedLogger.logStepExecution.mock.calls
        .map(c => c[0])
        .find(r => r.status === 'FAILED');
      expect(failedLog?.errorInfo?.isRetryable).toBe(false);
    });

    it('retries only errors matching errorEquals and succeeds on retry', async () => {
      vi.useFakeTimers();
      try {
        const error = Object.assign(new Error('timeout on socket'), { name: 'CustomTimeout' });
        const handler = vi
          .fn()
          .mockRejectedValueOnce(error)
          .mockResolvedValueOnce({ outputData: { recovered: true } });
        mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

        const step = makeStepInstance({
          stepInstanceId: 'custom_err_step',
          onError: {
            retries: { count: 2, intervalSeconds: 1, backoffRate: 1.0, errorEquals: ['CustomTimeout', 'Throttling'] },
          },
        });
        const runtimeState = makeRuntimeState();

        const promise = run(step, runtimeState);
        await vi.runAllTimersAsync();
        const result = await promise;

        expect(handler).toHaveBeenCalledTimes(2);
        expect(runtimeState.stepRetryAttempts?.custom_err_step).toBe(1);
        expect(result.updatedRuntimeState.currentContextData.steps_output['custom_err_step']).toEqual({ recovered: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it('fails immediately without retrying when error does not match errorEquals', async () => {
      const error = Object.assign(new Error('unmatched error'), { name: 'ValidationException' });
      const handler = vi.fn().mockRejectedValue(error);
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

      const step = makeStepInstance({
        stepInstanceId: 'unmatched_step',
        onError: {
          retries: { count: 3, intervalSeconds: 1, backoffRate: 2.0, errorEquals: ['CustomTimeout'] },
        },
      });
      const runtimeState = makeRuntimeState({ enableExecutionLogs: true });

      await expect(run(step, runtimeState)).rejects.toThrow('unmatched error');

      expect(handler).toHaveBeenCalledTimes(1);
      expect(runtimeState.stepRetryAttempts?.unmatched_step).toBe(0);

      const failedLog = mockedLogger.logStepExecution.mock.calls
        .map(c => c[0])
        .find(r => r.status === 'FAILED');
      expect(failedLog?.errorInfo?.isRetryable).toBe(false);
    });

    it('uses isRetryableError when errorEquals is omitted, rejecting permanent errors immediately', async () => {
      const handler = vi.fn().mockRejectedValue(new PermanentStepError('fatal database error'));
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

      const step = makeStepInstance({
        stepInstanceId: 'perm_err_step',
        onError: {
          retries: { count: 3, intervalSeconds: 1, backoffRate: 1.0 },
        },
      });
      const runtimeState = makeRuntimeState();

      await expect(run(step, runtimeState)).rejects.toBeInstanceOf(PermanentStepError);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(runtimeState.stepRetryAttempts?.perm_err_step).toBe(0);
    });

    it('signals retriesExhausted: true to handleTerminalError when retries are exhausted on a step with fallback', async () => {
      vi.useFakeTimers();
      try {
        const errorSpy = vi.spyOn(coreSdk, 'log_error').mockImplementation(() => {});
        vi.spyOn(coreSdk, 'log_warn').mockImplementation(() => {});

        const handler = vi.fn().mockRejectedValue(new TransientStepError('network drop'));
        mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

        const step = makeStepInstance({
          stepInstanceId: 'step_with_fb',
          onError: {
            retries: { count: 2, intervalSeconds: 1, backoffRate: 1.0 },
            fallbackStepInstanceId: 'recover_step',
            logLevel: 'ERROR',
          },
        });
        const runtimeState = makeRuntimeState({
          currentStepInstanceId: 'step_with_fb',
          flowDefinitionId: 'flow-test',
          enableExecutionLogs: true,
        });

        let thrownError: unknown;
        const promise = run(step, runtimeState).catch(err => {
          thrownError = err;
        });
        await vi.runAllTimersAsync();
        await promise;

        expect(thrownError).toBeInstanceOf(TransientStepError);
        expect(runtimeState.stepRetryAttempts?.step_with_fb).toBe(2);

        const terminalResult = await handleTerminalError(thrownError, step, runtimeState);

        expect(terminalResult.currentStepInstanceId).toBe('recover_step');
        expect(terminalResult.status).toBe('RUNNING');
        expect(errorSpy).toHaveBeenCalledWith(
          "Step 'step_with_fb' failed. Transitioning to fallback step 'recover_step'.",
          expect.objectContaining({
            retriesExhausted: true,
            FlowFallbackFired: 1,
            fallbackStepInstanceId: 'recover_step',
          }),
          runtimeState.flowExecutionId,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('signals retriesExhausted: false to handleTerminalError when non-matching error fails before retries are exhausted', async () => {
      const errorSpy = vi.spyOn(coreSdk, 'log_error').mockImplementation(() => {});
      vi.spyOn(coreSdk, 'log_warn').mockImplementation(() => {});

      const error = Object.assign(new Error('bad config'), { name: 'ConfigurationError' });
      const handler = vi.fn().mockRejectedValue(error);
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);

      const step = makeStepInstance({
        stepInstanceId: 'step_with_fb_unmatched',
        onError: {
          retries: { count: 3, intervalSeconds: 1, backoffRate: 1.0, errorEquals: ['TimeoutError'] },
          fallbackStepInstanceId: 'recover_step',
          logLevel: 'ERROR',
        },
      });
      const runtimeState = makeRuntimeState({
        currentStepInstanceId: 'step_with_fb_unmatched',
        flowDefinitionId: 'flow-test',
        enableExecutionLogs: true,
      });

      let thrownError: unknown;
      try {
        await run(step, runtimeState);
      } catch (err) {
        thrownError = err;
      }

      expect(thrownError).toBe(error);
      expect(runtimeState.stepRetryAttempts?.step_with_fb_unmatched).toBe(0);

      const terminalResult = await handleTerminalError(thrownError, step, runtimeState);

      expect(terminalResult.currentStepInstanceId).toBe('recover_step');
      expect(errorSpy).toHaveBeenCalledWith(
        "Step 'step_with_fb_unmatched' failed. Transitioning to fallback step 'recover_step'.",
        expect.objectContaining({
          retriesExhausted: false,
          fallbackStepInstanceId: 'recover_step',
        }),
        runtimeState.flowExecutionId,
      );
    });
  });

  describe('output mapping fallbacks and logging', () => {
    it('falls back to the step input when a mapped source is absent from the output', async () => {
      // The handler output lacks `echoed`, but it exists in the step input — the smart
      // mapping rewrites the source to the non-enumerable `_step_input` fallback.
      stubHandler({ outputData: { unrelated: true } });
      const step = makeStepInstance({ outputMappings: { '$.captured': '$.echoed' } });

      const { updatedRuntimeState } = await run(step, makeRuntimeState(), { echoed: 'from-input' });

      expect(updatedRuntimeState.currentContextData.captured).toBe('from-input');
    });

    it('logs a COMPLETED record carrying the handled error when continueOnFailure is set', async () => {
      const handler = vi.fn().mockRejectedValue(new Error('handled'));
      mockedGetStepHandler.mockReturnValue(handler as unknown as StepHandler);
      const step = makeStepInstance({ onError: { continueOnFailure: true } });

      await run(step, makeRuntimeState({ enableExecutionLogs: true }));

      const completed = mockedLogger.logStepExecution.mock.calls
        .map(c => c[0])
        .find(r => r.status === 'COMPLETED');
      expect(completed?.errorInfo?.errorMessage).toBe('handled');
    });

    it('captures the sandbox debug-log pointer when running in sandbox mode', async () => {
      mockedLogger.logStepExecution.mockResolvedValue({ bucket: 'b', key: 'k' } as never);
      stubHandler({ outputData: { ok: true } });
      const runtimeState = makeRuntimeState({
        enableExecutionLogs: true,
        _internal: { sandboxMode: true },
      });

      await run(makeStepInstance(), runtimeState);

      expect(runtimeState._internal?.sandboxDebugLogS3Pointer).toEqual({ bucket: 'b', key: 'k' });
      mockedLogger.logStepExecution.mockResolvedValue(undefined);
    });
  });

  describe('S3 offload toggles', () => {
    it('offloads output to S3 when forceS3Offload is set', async () => {
      stubHandler({ outputData: { payload: 'small-but-forced' } });
      const step = makeStepInstance({ forceS3Offload: true });

      await run(step);

      expect(s3Mock).toHaveReceivedCommand(PutObjectCommand);
    });

    it('does not offload output when disableS3Offload is set', async () => {
      stubHandler({ outputData: { payload: 'kept-inline' } });
      const step = makeStepInstance({ disableS3Offload: true });

      await run(step);

      expect(s3Mock).not.toHaveReceivedCommand(PutObjectCommand);
    });

    it('leaves small payloads inline by default', async () => {
      stubHandler({ outputData: { small: true } });

      await run(makeStepInstance());

      expect(s3Mock).not.toHaveReceivedCommand(PutObjectCommand);
    });
  });
});
