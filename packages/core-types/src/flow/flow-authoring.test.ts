import { describe, it, expect } from 'vitest';
import { StepType } from '../common/enums.js';
import { StepErrorHandlerSchema, OutputValidationSchema } from '../steps/common.js';
import { StepInstanceSchema } from '../steps/definitions.js';
import {
  FlowDefinitionSchema,
  FlowAuthoringSchema,
  applyFlowImportDefaults,
} from './core.js';

/** A minimal, structurally valid authoring-format flow (no server-owned fields, no version). */
const authoringFlow = () => ({
  id: 'test-flow',
  steps: {
    start: { stepInstanceId: 'start', stepType: StepType.NO_OP },
  },
  startStepInstanceId: 'start',
});

/** The same flow as a full, server-owned FlowDefinition. */
const fullFlow = () => ({
  ...authoringFlow(),
  version: 3,
  isPublished: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-02T00:00:00.000Z',
  publishedAt: '2026-02-02T00:00:00.000Z',
});

describe('FlowAuthoringSchema', () => {
  it('accepts a flow missing createdAt/updatedAt/publishedAt/isPublished and defaults version to 1', () => {
    const parsed = FlowAuthoringSchema.parse(authoringFlow()) as { version: number; createdAt?: unknown };
    expect(parsed.version).toBe(1);
    expect(parsed.createdAt).toBeUndefined();
  });

  it('preserves an explicit version', () => {
    const parsed = FlowAuthoringSchema.parse({ ...authoringFlow(), version: 7 }) as { version: number };
    expect(parsed.version).toBe(7);
  });

  it('still enforces cross-reference validation (dangling transition target fails)', () => {
    const broken = {
      ...authoringFlow(),
      steps: {
        start: {
          stepInstanceId: 'start',
          stepType: StepType.NO_OP,
          transitions: [{ condition: '$.x', nextStepInstanceId: 'does-not-exist' }],
        },
      },
    };
    const result = FlowAuthoringSchema.safeParse(broken);
    expect(result.success).toBe(false);
  });

  it.each([
    ['transition', (onMaxTransitions: object) => ({ transitions: [{ condition: '$.x', nextStepInstanceId: 'start', onMaxTransitions }] })],
    ['default transition', (defaultNextOnMaxTransitions: object) => ({ defaultNextOnMaxTransitions })],
    ['step', (onMaxTransitions: object) => ({ onMaxTransitions })],
  ])('rejects a %s limit exit with no target or a dangling one', (_level, declare) => {
    const parses = (outcome: object) => FlowAuthoringSchema.safeParse({
      ...authoringFlow(),
      steps: { start: { stepInstanceId: 'start', stepType: StepType.NO_OP, ...declare(outcome) } },
    }).success;

    expect(parses({ behavior: 'GO_TO_STEP', nextStepInstanceId: 'start' })).toBe(true);
    expect(parses({ behavior: 'GO_TO_STEP', nextStepInstanceId: 'does-not-exist' })).toBe(false);
    expect(parses({ behavior: 'GO_TO_STEP' })).toBe(false);
  });

  it('still enforces a valid start step', () => {
    const result = FlowAuthoringSchema.safeParse({ ...authoringFlow(), startStepInstanceId: 'nope' });
    expect(result.success).toBe(false);
  });
});

describe('FlowDefinitionSchema backward compatibility', () => {
  it('still parses a full flow with timestamps unchanged', () => {
    const parsed = FlowDefinitionSchema.parse(fullFlow()) as { version: number; isPublished: boolean; createdAt: string };
    expect(parsed.version).toBe(3);
    expect(parsed.isPublished).toBe(true);
    expect(parsed.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('rejects an authoring-format flow without stamping (timestamps are required)', () => {
    const result = FlowDefinitionSchema.safeParse(authoringFlow());
    expect(result.success).toBe(false);
  });
});

describe('authoringSource marker', () => {
  it('defaults to "visual" so existing flows are unchanged', () => {
    const parsed = FlowAuthoringSchema.parse(authoringFlow()) as { authoringSource: string };
    expect(parsed.authoringSource).toBe('visual');
  });

  it('accepts an explicit "code" marker (what the builder stamps)', () => {
    const parsed = FlowAuthoringSchema.parse({ ...authoringFlow(), authoringSource: 'code' }) as {
      authoringSource: string;
    };
    expect(parsed.authoringSource).toBe('code');
  });

  it('rejects an unknown authoringSource value', () => {
    const result = FlowAuthoringSchema.safeParse({ ...authoringFlow(), authoringSource: 'gui' });
    expect(result.success).toBe(false);
  });

  it('round-trips on the full FlowDefinitionSchema too', () => {
    const parsed = FlowDefinitionSchema.parse({ ...fullFlow(), authoringSource: 'code' }) as {
      authoringSource: string;
    };
    expect(parsed.authoringSource).toBe('code');
  });
});

describe('applyFlowImportDefaults', () => {
  const now = '2026-06-28T12:00:00.000Z';

  it('stamps createdAt/updatedAt and defaults version for an authoring flow, then it passes FlowDefinitionSchema', () => {
    const stamped = applyFlowImportDefaults(authoringFlow(), now);
    expect(stamped.createdAt).toBe(now);
    expect(stamped.updatedAt).toBe(now);
    expect(stamped.version).toBe(1);
    expect(FlowDefinitionSchema.safeParse(stamped).success).toBe(true);
  });

  it('preserves existing timestamps and version (full flow passes through unchanged)', () => {
    const stamped = applyFlowImportDefaults(fullFlow(), now);
    expect(stamped.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(stamped.updatedAt).toBe('2026-02-02T00:00:00.000Z');
    expect(stamped.version).toBe(3);
  });

  it('does not mutate the input object', () => {
    const input = authoringFlow();
    applyFlowImportDefaults(input, now);
    expect('createdAt' in input).toBe(false);
  });
});

describe('StepErrorHandlerSchema logLevel', () => {
  it('accepts ERROR and WARN', () => {
    expect(StepErrorHandlerSchema.parse({ logLevel: 'ERROR' }).logLevel).toBe('ERROR');
    expect(StepErrorHandlerSchema.parse({ logLevel: 'WARN' }).logLevel).toBe('WARN');
  });

  it('allows logLevel to be omitted', () => {
    expect(StepErrorHandlerSchema.parse({}).logLevel).toBeUndefined();
  });

  it('rejects invalid logLevel values', () => {
    expect(StepErrorHandlerSchema.safeParse({ logLevel: 'INFO' }).success).toBe(false);
    expect(StepErrorHandlerSchema.safeParse({ logLevel: 'DEBUG' }).success).toBe(false);
  });

  it('accepts onError.logLevel in full flow authoring definition', () => {
    const flow = {
      ...authoringFlow(),
      steps: {
        start: {
          stepInstanceId: 'start',
          stepType: StepType.NO_OP,
          onError: {
            fallbackStepInstanceId: 'recover',
            logLevel: 'ERROR',
          },
        },
        recover: {
          stepInstanceId: 'recover',
          stepType: StepType.NO_OP,
        },
      },
    };
    expect(FlowAuthoringSchema.safeParse(flow).success).toBe(true);
  });
});

describe('StepErrorHandlerSchema retries', () => {
  it('parses retries with schema defaults when empty object provided', () => {
    const parsed = StepErrorHandlerSchema.parse({ retries: {} });
    expect(parsed.retries).toEqual({
      count: 0,
      intervalSeconds: 5,
      backoffRate: 2.0,
    });
  });

  it('parses custom retries configuration including errorEquals', () => {
    const parsed = StepErrorHandlerSchema.parse({
      retries: {
        count: 3,
        intervalSeconds: 10,
        backoffRate: 1.5,
        errorEquals: ['TimeoutError', 'ThrottlingException'],
      },
    });
    expect(parsed.retries).toEqual({
      count: 3,
      intervalSeconds: 10,
      backoffRate: 1.5,
      errorEquals: ['TimeoutError', 'ThrottlingException'],
    });
  });

  it('rejects retries with out-of-range values', () => {
    expect(StepErrorHandlerSchema.safeParse({ retries: { count: -1 } }).success).toBe(false);
    expect(StepErrorHandlerSchema.safeParse({ retries: { count: 6 } }).success).toBe(false);
    expect(StepErrorHandlerSchema.safeParse({ retries: { intervalSeconds: 0 } }).success).toBe(false);
    expect(StepErrorHandlerSchema.safeParse({ retries: { intervalSeconds: 301 } }).success).toBe(false);
    expect(StepErrorHandlerSchema.safeParse({ retries: { backoffRate: 0.5 } }).success).toBe(false);
    expect(StepErrorHandlerSchema.safeParse({ retries: { backoffRate: 5.5 } }).success).toBe(false);
  });

  it('accepts onError.retries in full flow authoring definition', () => {
    const flow = {
      ...authoringFlow(),
      steps: {
        start: {
          stepInstanceId: 'start',
          stepType: StepType.NO_OP,
          onError: {
            retries: { count: 3, intervalSeconds: 2, backoffRate: 2.0 },
            fallbackStepInstanceId: 'recover',
          },
        },
        recover: {
          stepInstanceId: 'recover',
          stepType: StepType.NO_OP,
        },
      },
    };
    expect(FlowAuthoringSchema.safeParse(flow).success).toBe(true);
  });
});

describe('OutputValidationSchema and StepInstanceSchema outputValidation', () => {
  it('accepts requiredFields strings, { path, type } entries, and typeChecks across all 5 types', () => {
    const outputValidation = {
      requiredFields: [
        '$.result.id',
        { path: '$.anomalies', type: 'array' as const },
        { path: '$.metadata', type: 'object' as const },
        { path: '$.summary', type: 'string' as const },
        { path: '$.score', type: 'number' as const },
        { path: '$.approved', type: 'boolean' as const },
      ],
      typeChecks: [
        { path: '$.items', type: 'array' as const },
        { path: '$.details', type: 'object' as const },
        { path: '$.label', type: 'string' as const },
        { path: '$.count', type: 'number' as const },
        { path: '$.flag', type: 'boolean' as const },
      ],
    };

    expect(OutputValidationSchema.safeParse(outputValidation).success).toBe(true);

    const stepResult = StepInstanceSchema.safeParse({
      stepInstanceId: 'check_step',
      stepType: StepType.NO_OP,
      outputValidation,
    });
    expect(stepResult.success).toBe(true);

    const flowResult = FlowAuthoringSchema.safeParse({
      ...authoringFlow(),
      steps: {
        start: {
          stepInstanceId: 'start',
          stepType: StepType.NO_OP,
          outputValidation,
        },
      },
    });
    expect(flowResult.success).toBe(true);
  });

  it('rejects invalid outputValidation entries on StepInstanceSchema and FlowAuthoringSchema', () => {
    const invalidConfigs = [
      { requiredFields: ['not-a-jsonpath'] },
      { requiredFields: [{ path: 'bad-path', type: 'array' }] },
      { requiredFields: [{ path: '$.anomalies', type: 'function' }] },
      { requiredFields: [{ path: '$.anomalies' }] },
      { requiredFields: [{ type: 'array' }] },
      { requiredFields: [{ path: '$.anomalies', type: 'array', extra: true }] },
      { typeChecks: [{ path: 'not-a-jsonpath', type: 'object' }] },
      { typeChecks: [{ path: '$.anomalies', type: 'invalid' }] },
      { typeChecks: ['$.anomalies'] },
      { requiredFields: ['$.ok'], unknownKey: true },
    ];

    for (const invalid of invalidConfigs) {
      expect(OutputValidationSchema.safeParse(invalid).success).toBe(false);
      expect(
        StepInstanceSchema.safeParse({
          stepInstanceId: 'start',
          stepType: StepType.NO_OP,
          outputValidation: invalid,
        }).success,
      ).toBe(false);
      expect(
        FlowAuthoringSchema.safeParse({
          ...authoringFlow(),
          steps: {
            start: {
              stepInstanceId: 'start',
              stepType: StepType.NO_OP,
              outputValidation: invalid,
            },
          },
        }).success,
      ).toBe(false);
    }
  });
});
