import { describe, it, expect } from 'vitest';
import { PermanentStepError, type FlowRuntimeState, type StepInstance, type TransitionEvaluationEvent } from '@allma/core-types';
import { enforceTransitionLimits } from '../../../../src/allma-flows/iterative-step-processor/transition-limits.js';
import { makeStepInstance, makeRuntimeState } from '../../_helpers/fixtures.js';

const cid = 'cid';

describe('enforceTransitionLimits', () => {
  it('is a no-op when there is no next step', () => {
    const rt = makeRuntimeState();
    enforceTransitionLimits(makeStepInstance(), undefined, { type: 'DEFAULT' }, rt, cid);
    expect(rt.transitionCounts).toEqual({});
  });

  it('is a no-op for terminal (END_OF_PATH) transitions', () => {
    const rt = makeRuntimeState();
    enforceTransitionLimits(makeStepInstance(), 'next', { type: 'END_OF_PATH' }, rt, cid);
    expect(rt.transitionCounts).toEqual({});
  });

  it('increments the default-transition counter', () => {
    const step = makeStepInstance({ stepInstanceId: 's1', defaultNextMaxTransitions: 5 });
    const rt = makeRuntimeState();
    enforceTransitionLimits(step, 'next', { type: 'DEFAULT' }, rt, cid);
    expect(rt.transitionCounts!['s1_default']).toBe(1);
  });

  it('increments the matched condition-transition counter using its index', () => {
    const step = makeStepInstance({
      stepInstanceId: 's1',
      transitions: [
        { condition: '$.a', nextStepInstanceId: 'A', maxTransitions: 5 },
        { condition: '$.b', nextStepInstanceId: 'B', maxTransitions: 5 },
      ],
    });
    const rt = makeRuntimeState();
    enforceTransitionLimits(step, 'B', { type: 'CONDITION', condition: '$.b' }, rt, cid);
    expect(rt.transitionCounts!['s1_transition_1']).toBe(1);
  });

  it('throws PermanentStepError and marks details when the limit is reached', () => {
    const step = makeStepInstance({ stepInstanceId: 's1', defaultNextMaxTransitions: 2 });
    const rt = makeRuntimeState({ transitionCounts: { s1_default: 2 } });
    const details: Record<string, unknown> = { type: 'DEFAULT' };

    expect(() => enforceTransitionLimits(step, 'next', details, rt, cid)).toThrow(PermanentStepError);
    expect(details.type).toBe('MAX_TRANSITIONS_REACHED');
    expect(details.chosenNextStepId).toBeUndefined();
  });

  it('treats maxTransitions of 0 as infinite (no enforcement, no increment)', () => {
    const step = makeStepInstance({ stepInstanceId: 's1', defaultNextMaxTransitions: 0 });
    const rt = makeRuntimeState({ transitionCounts: { s1_default: 999 } });
    enforceTransitionLimits(step, 'next', { type: 'DEFAULT' }, rt, cid);
    expect(rt.transitionCounts!['s1_default']).toBe(999);
  });

  it('uses a fallback key when the condition cannot be matched', () => {
    const step = makeStepInstance({ stepInstanceId: 's1', transitions: [] });
    const rt = makeRuntimeState();
    enforceTransitionLimits(step, 'X', { type: 'CONDITION', condition: '$.unmatched' }, rt, cid);
    expect(rt.transitionCounts!['s1_to_X']).toBe(1);
  });
});

describe('enforceTransitionLimits at a limit with a declared outcome', () => {
  const goTo = (nextStepInstanceId: string) => ({ behavior: 'GO_TO_STEP' as const, nextStepInstanceId });
  const conditional = (over: object = {}) => ({ condition: '$.a', nextStepInstanceId: 'loop', maxTransitions: 1, ...over });
  const COUNTS = { s1_default: 1, s1_transition_0: 1, s1_to_loop: 5 };

  const enforce = (step: Partial<StepInstance>, type: 'DEFAULT' | 'CONDITION', rt: FlowRuntimeState) => {
    const details: TransitionEvaluationEvent = { type, ...(type === 'CONDITION' && { condition: '$.a' }), chosenNextStepId: 'loop' };
    const result = enforceTransitionLimits(
      makeStepInstance({ stepInstanceId: 's1', defaultNextStepInstanceId: 'loop', defaultNextMaxTransitions: 1, ...step } as Partial<StepInstance>),
      'loop', details, rt, cid,
    );
    return { result, details };
  };

  it.each([
    ['default edge', 'DEFAULT', { defaultNextOnMaxTransitions: goTo('exit') }, 'exit'],
    ['conditional edge', 'CONDITION', { transitions: [conditional({ onMaxTransitions: goTo('exit') })] }, 'exit'],
    ['step level for a silent default edge', 'DEFAULT', { onMaxTransitions: goTo('exit') }, 'exit'],
    ['step level for a silent conditional edge', 'CONDITION', { transitions: [conditional()], onMaxTransitions: goTo('exit') }, 'exit'],
    ['step level for an unmatched condition', 'CONDITION', { transitions: [], onMaxTransitions: goTo('exit') }, 'exit'],
    ['edge wins over step level', 'DEFAULT', { defaultNextOnMaxTransitions: { behavior: 'END_PATH' }, onMaxTransitions: goTo('exit') }, undefined],
  ] as const)('%s', (_name, type, step, expected) => {
    const rt = makeRuntimeState({ transitionCounts: { ...COUNTS } });

    const { result, details } = enforce(step as unknown as Partial<StepInstance>, type, rt);

    expect(result).toEqual({ nextStepId: expected, limitReached: true });
    expect(details).toMatchObject({ type: 'MAX_TRANSITIONS_REACHED', chosenNextStepId: expected });
    expect(rt.transitionCounts).toEqual(COUNTS);
  });

  it('an explicit FAIL on the edge wins over a step-level exit', () => {
    const rt = makeRuntimeState({ transitionCounts: { ...COUNTS } });
    expect(() => enforce({ defaultNextOnMaxTransitions: { behavior: 'FAIL' }, onMaxTransitions: goTo('exit') }, 'DEFAULT', rt)).toThrow(PermanentStepError);
  });

  it('fails when an exit returns to its exhausted transition without a counted transition in between', () => {
    const rt = makeRuntimeState({ transitionCounts: { ...COUNTS } });
    const exhausted = { defaultNextOnMaxTransitions: goTo('s1') };
    const counted = makeStepInstance({ stepInstanceId: 's2', defaultNextMaxTransitions: 2 });
    const unlimited = makeStepInstance({ stepInstanceId: 's3', defaultNextMaxTransitions: 0 });

    enforce(exhausted, 'DEFAULT', rt);
    enforceTransitionLimits(counted, 's1', { type: 'DEFAULT' }, rt, cid);
    expect(enforce(exhausted, 'DEFAULT', rt).result.nextStepId).toBe('s1');

    enforceTransitionLimits(unlimited, 's1', { type: 'DEFAULT' }, rt, cid);
    expect(() => enforce(exhausted, 'DEFAULT', rt)).toThrow(PermanentStepError);
  });
});
