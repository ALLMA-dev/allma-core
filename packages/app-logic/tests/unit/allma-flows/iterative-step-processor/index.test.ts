import { vi, describe, it, expect, beforeEach } from 'vitest';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { mockClient, resetAwsClientMocks } from '../../_helpers/aws-mock.js';
import {
  StepType,
  SfnActionType,
  HttpMethod,
  SystemModuleIdentifiers,
  PermanentStepError,
  type FlowDefinition,
  type ProcessorInput,
  type ProcessorOutput,
  type StepHandler,
} from '@allma/core-types';
import { makeFlowDefinition, makeStepInstance, makeRuntimeState } from '../../_helpers/fixtures.js';

// external-step-invoker (imported transitively) reads the config table name at import time.
vi.hoisted(() => {
  process.env.ALLMA_CONFIG_TABLE_NAME = 'config-table';
});

// The whole point of Phase 3: flow definitions come from in-memory fixtures, not DynamoDB.
vi.mock('../../../../src/allma-core/config-loader.js', () => ({
  loadFlowDefinition: vi.fn(),
  loadStepDefinition: vi.fn(),
  loadFlowMetadata: vi.fn(),
}));
vi.mock('../../../../src/allma-core/step-handlers/handler-registry.js');
vi.mock('../../../../src/allma-core/execution-logger-client.js', () => ({
  executionLoggerClient: { logStepExecution: vi.fn().mockResolvedValue(undefined) },
}));

const { executionLoggerClient } = await import('../../../../src/allma-core/execution-logger-client.js');
const { handler } = await import('../../../../src/allma-flows/iterative-step-processor/index.js');
const { loadFlowDefinition } = await import('../../../../src/allma-core/config-loader.js');
const { getStepHandler } = await import(
  '../../../../src/allma-core/step-handlers/handler-registry.js'
);
const { handleDataTransformation } = await import(
  '../../../../src/allma-core/step-handlers/data-transformation-handler.js'
);

const mockedLoad = vi.mocked(loadFlowDefinition);
const mockedGetStepHandler = vi.mocked(getStepHandler);
const s3Mock = mockClient(S3Client);

const CTX = { functionName: undefined } as never;
const NOOP = (() => undefined) as never;

/** Invoke the processor and return the (always-present in these tests) ProcessorOutput. */
const invoke = async (input: ProcessorInput): Promise<ProcessorOutput> =>
  (await handler(input, CTX, NOOP)) as ProcessorOutput;

const echoHandler: StepHandler = async (_d, input) => ({ outputData: { ...input } });

/** Register fake handlers keyed by step type, falling back to a no-op echo. */
const useHandlers = (overrides: Partial<Record<StepType, StepHandler>> = {}): void => {
  mockedGetStepHandler.mockImplementation(
    (t: StepType) => overrides[t] ?? echoHandler,
  );
};

const baseInput = (flow: FlowDefinition, currentStepInstanceId: string, contextData = {}): ProcessorInput => ({
  runtimeState: makeRuntimeState({
    flowDefinitionId: flow.id,
    currentStepInstanceId,
    currentContextData: { steps_output: {}, ...contextData },
  }),
});

beforeEach(() => {
  mockedLoad.mockReset();
  mockedGetStepHandler.mockReset();
  resetAwsClientMocks(s3Mock);
  useHandlers();
});

describe('iterativeStepProcessor handler (orchestration loop)', () => {
  it('does not execute or map a step when input payload reading fails', async () => {
    const flow = makeFlowDefinition({
      id: 'failed-input-read',
      steps: {
        step: makeStepInstance({
          stepInstanceId: 'step',
          stepType: StepType.NO_OP,
          inputMappings: { value: '$.payload.value' },
          outputMappings: { '$.payload.value': '$.value' },
        }),
      },
    });
    mockedLoad.mockResolvedValue(flow);
    const stepHandler = vi.fn(async () => ({ outputData: { value: 'replacement' } }));
    useHandlers({ [StepType.NO_OP]: stepHandler });
    s3Mock.on(GetObjectCommand).rejects(new Error('AccessDenied'));

    await expect(invoke(baseInput(flow, 'step', {
      payload: { _s3_output_pointer: { bucket: 'b', key: 'existing.json' } },
    }))).rejects.toMatchObject({ name: 'RetryableStepError' });
    expect(stepHandler).not.toHaveBeenCalled();
  });

  it('does not execute a standard literal step when its payload read fails', async () => {
    const flow = makeFlowDefinition({
      id: 'failed-literal-read',
      steps: {
        step: makeStepInstance({
          stepInstanceId: 'step',
          stepType: StepType.NO_OP,
          literals: { value: '$.payload.value' },
          outputMappings: { '$.steps_output.step': '$.' },
        }),
      },
    });
    mockedLoad.mockResolvedValue(flow);
    const stepHandler = vi.fn(async () => ({ outputData: { value: 'replacement' } }));
    useHandlers({ [StepType.NO_OP]: stepHandler });
    s3Mock.on(GetObjectCommand).rejects(new Error('AccessDenied'));

    await invoke(baseInput(flow, 'step', {
      payload: { _s3_output_pointer: { bucket: 'b', key: 'existing.json' } },
    }));
    expect(stepHandler).not.toHaveBeenCalled();
  });

  it('does not dispatch a data transformation with an unreadable customConfig value', async () => {
    s3Mock.on(GetObjectCommand).rejects(new Error('AccessDenied'));
    const step = makeStepInstance({
      stepInstanceId: 'step',
      stepType: StepType.DATA_TRANSFORMATION,
      moduleIdentifier: SystemModuleIdentifiers.COMPOSE_OBJECT_FROM_INPUT,
      customConfig: { value: '$.payload.value' },
    });
    const runtimeState = makeRuntimeState({
      currentContextData: { payload: { _s3_output_pointer: { bucket: 'b', key: 'existing.json' } } },
    });

    await expect(handleDataTransformation(step as never, {}, runtimeState)).rejects.toMatchObject({
      name: 'TransientStepError',
      message: expect.stringContaining('AccessDenied'),
    });
  });

  it('does not promote a failed transition read to a whole-task retry after the handler ran', async () => {
    const flow = makeFlowDefinition({
      id: 'failed-transition-read',
      steps: {
        step: makeStepInstance({
          stepInstanceId: 'step',
          stepType: StepType.NO_OP,
          transitions: [{ condition: '$.payload.value > 0', nextStepInstanceId: 'next' }],
          outputMappings: { '$.steps_output.step': '$.' },
        }),
        next: makeStepInstance({ stepInstanceId: 'next', stepType: StepType.END_FLOW }),
      },
    });
    mockedLoad.mockResolvedValue(flow);
    const stepHandler = vi.fn(async () => ({ outputData: { completed: true } }));
    useHandlers({ [StepType.NO_OP]: stepHandler });
    s3Mock.on(GetObjectCommand).rejects(new Error('AccessDenied'));

    await expect(invoke(baseInput(flow, 'step', {
      payload: { _s3_output_pointer: { bucket: 'b', key: 'existing.json' } },
    }))).resolves.toMatchObject({ runtimeState: { status: 'FAILED' } });
    expect(stepHandler).toHaveBeenCalledTimes(1);
  });

  it('runs a linear flow step-by-step to COMPLETED', async () => {
    const flow = makeFlowDefinition({
      id: 'linear',
      steps: {
        step1: makeStepInstance({
          stepInstanceId: 'step1',
          stepType: StepType.DATA_TRANSFORMATION,
          moduleIdentifier: SystemModuleIdentifiers.COMPOSE_OBJECT_FROM_INPUT,
          outputMappings: { '$.steps_output.step1_result': '$.' },
          defaultNextStepInstanceId: 'step2',
        }),
        step2: makeStepInstance({ stepInstanceId: 'step2', stepType: StepType.NO_OP, defaultNextStepInstanceId: 'step3' }),
        step3: makeStepInstance({ stepInstanceId: 'step3', stepType: StepType.END_FLOW }),
      },
    });
    mockedLoad.mockResolvedValue(flow);
    useHandlers({
      [StepType.DATA_TRANSFORMATION]: async () => ({ outputData: { message: 'hello' } }),
    });

    const r1 = await invoke(baseInput(flow, 'step1', { initial: { greeting: 'hello' } }));
    expect(r1.runtimeState.currentStepInstanceId).toBe('step2');
    expect(r1.runtimeState.currentContextData.steps_output.step1_result).toEqual({ message: 'hello' });

    const r2 = await invoke({ runtimeState: r1.runtimeState });
    expect(r2.runtimeState.currentStepInstanceId).toBe('step3');

    const r3 = await invoke({ runtimeState: r2.runtimeState });
    expect(r3.runtimeState.currentStepInstanceId).toBeUndefined();
    expect(r3.runtimeState.status).toBe('COMPLETED');
  });

  it('follows a conditional transition based on context data', async () => {
    const flow = makeFlowDefinition({
      id: 'conditional',
      steps: {
        start: makeStepInstance({
          stepInstanceId: 'start',
          stepType: StepType.NO_OP,
          transitions: [{ condition: '$.input.value > 10', nextStepInstanceId: 'high' }],
          defaultNextStepInstanceId: 'low',
        }),
        high: makeStepInstance({ stepInstanceId: 'high', stepType: StepType.END_FLOW }),
        low: makeStepInstance({ stepInstanceId: 'low', stepType: StepType.END_FLOW }),
      },
    });
    mockedLoad.mockResolvedValue(flow);

    const high = await invoke(baseInput(flow, 'start', { input: { value: 15 } }));
    expect(high.runtimeState.currentStepInstanceId).toBe('high');

    const low = await invoke(baseInput(flow, 'start', { input: { value: 5 } }));
    expect(low.runtimeState.currentStepInstanceId).toBe('low');
  });

  it('terminates a flow path on an END_FLOW step', async () => {
    const flow = makeFlowDefinition({
      id: 'end',
      steps: { only: makeStepInstance({ stepInstanceId: 'only', stepType: StepType.END_FLOW }) },
    });
    mockedLoad.mockResolvedValue(flow);

    const result = await invoke(baseInput(flow, 'only'));
    expect(result.runtimeState.currentStepInstanceId).toBeUndefined();
    expect(result.runtimeState.status).toBe('COMPLETED');
  });

  it('transitions to the fallback step when a step fails terminally', async () => {
    const flow = makeFlowDefinition({
      id: 'fallback',
      steps: {
        failing: makeStepInstance({
          stepInstanceId: 'failing',
          stepType: StepType.DATA_LOAD,
          moduleIdentifier: SystemModuleIdentifiers.S3_DATA_LOADER,
          onError: { fallbackStepInstanceId: 'fallback', continueOnFailure: false },
        }),
        fallback: makeStepInstance({ stepInstanceId: 'fallback', stepType: StepType.END_FLOW }),
      },
    });
    mockedLoad.mockResolvedValue(flow);
    const failing = vi.fn().mockRejectedValue(new Error('S3 Bucket Not Found'));
    useHandlers({ [StepType.DATA_LOAD]: failing as unknown as StepHandler });

    const result = await invoke(baseInput(flow, 'failing'));
    expect(failing).toHaveBeenCalledTimes(1);
    expect(result.runtimeState.status).toBe('RUNNING');
    expect(result.runtimeState.errorInfo).toBeUndefined();
    expect(result.runtimeState.currentStepInstanceId).toBe('fallback');
  });

  it('fails the flow when a step fails without a fallback', async () => {
    const flow = makeFlowDefinition({
      id: 'no-fallback',
      steps: {
        failing: makeStepInstance({
          stepInstanceId: 'failing',
          stepType: StepType.DATA_LOAD,
          moduleIdentifier: SystemModuleIdentifiers.S3_DATA_LOADER,
        }),
      },
    });
    mockedLoad.mockResolvedValue(flow);
    useHandlers({
      [StepType.DATA_LOAD]: (vi.fn().mockRejectedValue(new Error('S3 Bucket Not Found')) as unknown) as StepHandler,
    });

    const result = await invoke(baseInput(flow, 'failing'));
    expect(result.runtimeState.status).toBe('FAILED');
    expect(result.runtimeState.errorInfo?.errorMessage).toBe('S3 Bucket Not Found');
    expect(result.runtimeState.currentStepInstanceId).toBeUndefined();
  });

  it('returns the WAIT_FOR_EXTERNAL_EVENT action when the next step is an async wait', async () => {
    const flow = makeFlowDefinition({
      id: 'wait',
      steps: {
        setup: makeStepInstance({ stepInstanceId: 'setup', stepType: StepType.NO_OP, defaultNextStepInstanceId: 'wait_step' }),
        wait_step: makeStepInstance({
          stepInstanceId: 'wait_step',
          stepType: StepType.WAIT_FOR_EXTERNAL_EVENT,
          correlationKeyTemplate: 'test-key',
        }),
      },
    });
    mockedLoad.mockResolvedValue(flow);

    const result = await invoke(baseInput(flow, 'setup'));
    expect(result.runtimeState.currentStepInstanceId).toBe('wait_step');
    expect(result.sfnAction).toBe(SfnActionType.WAIT_FOR_EXTERNAL_EVENT);
    expect(result.pollingTaskInput).toBeUndefined();
  });

  it('returns the POLL_EXTERNAL_API action with a specialized polling input', async () => {
    const apiCallDefinition = {
      apiUrlTemplate: { template: 'http://test.com' },
      apiHttpMethod: HttpMethod.GET,
      apiStaticHeaders: {},
    };
    const pollingConfig = { intervalSeconds: 10, maxAttempts: 5 };
    const exitConditions = { successCondition: '$.status == "COMPLETE"', failureCondition: '$.status == "FAILED"' };
    const flow = makeFlowDefinition({
      id: 'poll',
      steps: {
        prep: makeStepInstance({ stepInstanceId: 'prep', stepType: StepType.NO_OP, defaultNextStepInstanceId: 'poll_step' }),
        poll_step: makeStepInstance({
          stepInstanceId: 'poll_step',
          stepType: StepType.POLL_EXTERNAL_API,
          name: 'Poll External API',
          apiCallDefinition,
          pollingConfig,
          exitConditions,
        } as never),
      },
    });
    mockedLoad.mockResolvedValue(flow);

    const result = await invoke(baseInput(flow, 'prep'));
    expect(result.runtimeState.currentStepInstanceId).toBe('poll_step');
    expect(result.sfnAction).toBe(SfnActionType.POLL_EXTERNAL_API);
    expect(result.pollingTaskInput).toEqual({ apiCallDefinition, pollingConfig, exitConditions });
  });

  it('resumes a paused flow by mapping the resumePayload through the wait step', async () => {
    const flow = makeFlowDefinition({
      id: 'resume',
      steps: {
        wait_step: makeStepInstance({
          stepInstanceId: 'wait_step',
          stepType: StepType.WAIT_FOR_EXTERNAL_EVENT,
          correlationKeyTemplate: 'test-key',
          outputMappings: { '$.user_response': '$.response_text' },
          defaultNextStepInstanceId: 'final',
        }),
        final: makeStepInstance({ stepInstanceId: 'final', stepType: StepType.END_FLOW }),
      },
    });
    mockedLoad.mockResolvedValue(flow);

    const result = await invoke({
      runtimeState: makeRuntimeState({
        flowDefinitionId: flow.id,
        currentStepInstanceId: 'wait_step',
        currentContextData: { existing_data: 123 },
      }),
      resumePayload: { response_text: 'the user input', some_other_data: 'ignore' },
    });

    expect(result.runtimeState.currentContextData.user_response).toBe('the user input');
    expect(result.runtimeState.currentContextData.existing_data).toBe(123);
    expect(result.runtimeState.status).toBe('COMPLETED');
    expect(result.runtimeState.currentStepInstanceId).toBeUndefined();
    expect(result.sfnAction).toBe(SfnActionType.PROCESS_STEP);
  });

  describe('a transition limit with a declared exit', () => {
    const limited = {
      stepInstanceId: 'src',
      defaultNextStepInstanceId: 'loop',
      defaultNextMaxTransitions: 1,
      defaultNextOnMaxTransitions: { behavior: 'GO_TO_STEP', nextStepInstanceId: 'exit' },
    };
    const flowWith = (src: object) => makeFlowDefinition({
      id: 'limited',
      steps: {
        src: makeStepInstance({ ...limited, ...src } as never),
        loop: makeStepInstance({ stepInstanceId: 'loop', stepType: StepType.NO_OP, defaultNextStepInstanceId: 'src' }),
        exit: makeStepInstance({ stepInstanceId: 'exit', stepType: StepType.NO_OP, defaultNextStepInstanceId: 'end' }),
        end: makeStepInstance({ stepInstanceId: 'end', stepType: StepType.END_FLOW }),
      },
    });
    const logStep = vi.mocked(executionLoggerClient.logStepExecution);
    const exitRecords = () => logStep.mock.calls.map(([record]) => record).filter(
      (record) => (record as { logDetails?: { transitionEvaluation?: { type?: string } } }).logDetails?.transitionEvaluation?.type === 'MAX_TRANSITIONS_REACHED',
    );
    const expectedRecord = expect.objectContaining({
      stepInstanceId: 'src',
      status: 'COMPLETED',
      logDetails: expect.objectContaining({ transitionEvaluation: expect.objectContaining({ chosenNextStepId: 'exit' }) }),
    });

    beforeEach(() => logStep.mockClear());

    it('ends a bounded loop at the exit step', async () => {
      const flow = flowWith({ stepType: StepType.NO_OP, defaultNextMaxTransitions: 2 });
      mockedLoad.mockResolvedValue(flow);

      const visited: string[] = [];
      let runtimeState = makeRuntimeState({ flowDefinitionId: flow.id, currentStepInstanceId: 'src', enableExecutionLogs: true });
      while (runtimeState.currentStepInstanceId && visited.length < 20) {
        visited.push(runtimeState.currentStepInstanceId);
        ({ runtimeState } = await invoke({ runtimeState }));
      }

      expect(visited).toEqual(['src', 'loop', 'src', 'loop', 'src', 'exit', 'end']);
      expect(runtimeState.status).toBe('COMPLETED');
      expect(exitRecords()).toEqual([expectedRecord]);
    });

    // A resumed step and a returned sub-flow run the next step in the same invocation.
    it.each([
      ['an async resume', { stepType: StepType.WAIT_FOR_EXTERNAL_EVENT, correlationKeyTemplate: 'k' }, { resumePayload: { ok: true } }, 'end'],
      ['a sync sub-flow result', { stepType: StepType.START_FLOW_EXECUTION, flowDefinitionId: 'child', customConfig: { sync: true } },
        { syncFlowResult: { Status: 'SUCCEEDED', Output: JSON.stringify({ runtimeState: { status: 'COMPLETED', currentContextData: {} } }) } }, 'end'],
      ['a fork with no branch to run', { stepType: StepType.PARALLEL_FORK_MANAGER, itemsPath: '$.items' }, {}, 'exit'],
    ])('takes the exit after %s', async (_name, src, input, expectedStep) => {
      const flow = flowWith(src);
      mockedLoad.mockResolvedValue(flow);

      const result = await invoke({
        runtimeState: makeRuntimeState({
          flowDefinitionId: flow.id,
          currentStepInstanceId: 'src',
          enableExecutionLogs: true,
          transitionCounts: { src_default: 1 },
          currentContextData: { items: [] },
        }),
        ...input,
      } as ProcessorInput);

      expect(result.runtimeState.currentStepInstanceId).toBe(expectedStep);
      expect(exitRecords()).toEqual([expectedRecord]);
    });
  });

  describe('a failed async task applies the step onError', () => {
    const childFailure = {
      Error: 'States.TaskFailed',
      Cause: JSON.stringify({
        ExecutionArn: 'arn:aws:states:us-east-1:0:execution:orchestrator:child-1',
        Status: 'FAILED',
        Error: 'ParallelBranchExecutionError',
        Cause: 'One or more parallel branches failed.',
      }),
    };
    const syncFlow = (onError?: { fallbackStepInstanceId: string }) => makeFlowDefinition({
      id: 'parent',
      steps: {
        run_child: makeStepInstance({
          stepInstanceId: 'run_child',
          stepType: StepType.START_FLOW_EXECUTION,
          flowDefinitionId: 'child',
          customConfig: { sync: true },
          defaultNextStepInstanceId: 'done',
          ...(onError && { onError: { ...onError, continueOnFailure: false } }),
        } as never),
        on_failure: makeStepInstance({ stepInstanceId: 'on_failure', stepType: StepType.NO_OP }),
        done: makeStepInstance({ stepInstanceId: 'done', stepType: StepType.END_FLOW }),
      },
    });
    const failedSyncInput = (flow: FlowDefinition): ProcessorInput => ({
      runtimeState: makeRuntimeState({ flowDefinitionId: flow.id, currentStepInstanceId: 'run_child', enableExecutionLogs: true }),
      asyncTaskFailure: childFailure,
    });

    it('routes a failed sync sub-flow to the fallback and records the child error', async () => {
      const flow = syncFlow({ fallbackStepInstanceId: 'on_failure' });
      mockedLoad.mockResolvedValue(flow);
      const logStep = vi.mocked(executionLoggerClient.logStepExecution);
      logStep.mockClear();

      const result = await invoke(failedSyncInput(flow));

      expect(result.runtimeState.status).toBe('RUNNING');
      expect(result.runtimeState.currentStepInstanceId).toBe('on_failure');
      expect(logStep).toHaveBeenCalledWith(expect.objectContaining({
        stepInstanceId: 'run_child',
        status: 'FAILED',
        errorInfo: expect.objectContaining({
          errorName: 'ParallelBranchExecutionError',
          errorMessage: 'One or more parallel branches failed.',
          errorDetails: expect.objectContaining({ childExecutionArn: 'arn:aws:states:us-east-1:0:execution:orchestrator:child-1' }),
        }),
      }));
    });

    it('fails the parent flow when the sync step has no onError', async () => {
      const flow = syncFlow();
      mockedLoad.mockResolvedValue(flow);

      const result = await invoke(failedSyncInput(flow));

      expect(result.runtimeState.status).toBe('FAILED');
      expect(result.runtimeState.currentStepInstanceId).toBeUndefined();
      expect(result.runtimeState.errorInfo?.errorName).toBe('ParallelBranchExecutionError');
    });

    it('routes a failOnBranchError fork failure to the fork step fallback', async () => {
      const flow = makeFlowDefinition({
        id: 'fork',
        steps: {
          fork: makeStepInstance({
            stepInstanceId: 'fork',
            stepType: StepType.PARALLEL_FORK_MANAGER,
            onError: { fallbackStepInstanceId: 'on_failure', continueOnFailure: false },
          } as never),
          on_failure: makeStepInstance({ stepInstanceId: 'on_failure', stepType: StepType.NO_OP }),
        },
      });
      mockedLoad.mockResolvedValue(flow);

      const result = await invoke({
        runtimeState: makeRuntimeState({ flowDefinitionId: flow.id, currentStepInstanceId: 'fork' }),
        parallelAggregateInput: {
          originalStepInstanceId: 'fork',
          branchOutputs: [{ branchId: 'b1', error: { errorName: 'PermanentStepError', errorMessage: 'boom', isRetryable: false } }],
        },
      } as ProcessorInput);

      expect(result.runtimeState.status).toBe('RUNNING');
      expect(result.runtimeState.currentStepInstanceId).toBe('on_failure');
    });
  });

  it('fails with a ConfigurationError when the current step is missing from the flow definition', async () => {
    const flow = makeFlowDefinition({
      id: 'missing',
      steps: { real: makeStepInstance({ stepInstanceId: 'real', stepType: StepType.END_FLOW }) },
    });
    mockedLoad.mockResolvedValue(flow);

    const result = await invoke(baseInput(flow, 'ghost'));
    expect(result.runtimeState.status).toBe('FAILED');
    expect(result.runtimeState.errorInfo?.errorName).toBe('ConfigurationError');
    expect(result.runtimeState.currentStepInstanceId).toBeUndefined();
  });

  it('propagates a load failure as a catastrophic configuration error', async () => {
    mockedLoad.mockRejectedValue(new PermanentStepError('Flow Definition not found'));

    const result = await invoke(
      baseInput(makeFlowDefinition({ id: 'broken' }), 'step-1'),
    );
    expect(result.runtimeState.status).toBe('FAILED');
  });
});
