import { describe, it, expect } from 'vitest';
import { PermanentStepError, StepType, SystemModuleIdentifiers } from '@allma/core-types';
import { handleDataTransformation } from '../../../../src/allma-core/step-handlers/data-transformation-handler.js';
import { makeStepInstance, makeRuntimeState } from '../../_helpers/fixtures.js';

const exec = async (customConfig: Record<string, unknown>, stepInput: Record<string, unknown> = {}, context = {}) => {
  const step = makeStepInstance({
    stepType: StepType.DATA_TRANSFORMATION,
    moduleIdentifier: SystemModuleIdentifiers.COUNTER_INCREMENT,
    customConfig,
  } as never);
  const { outputData } = await handleDataTransformation(step as never, stepInput, makeRuntimeState({ currentContextData: context }));
  return outputData?.result;
};

describe('counter-increment-transformer', () => {
  it.each([
    [{ value: 5 }, 6],
    [{ value: 5, by: 10 }, 15],
    [{ value: 5, by: -1 }, 4],
    [{ value: 0, start: 10 }, 1],
    [{ value: null }, 1],
    [{ start: 10 }, 11],
    [{ value: ' 3 ' }, 4],
  ])('increments %j to %d', async (input, expected) => {
    expect(await exec({}, input)).toBe(expected);
  });

  it.each(['$.count', '{{count}}'])('starts from start when %s is unset', async (value) => {
    expect(await exec({ value, start: 10 })).toBe(11);
  });

  it.each(['abc', true, [], {}, NaN, Infinity, 'Infinity'])('fails permanently when value is %j', async (value) => {
    await expect(exec({}, { value })).rejects.toBeInstanceOf(PermanentStepError);
  });

  it('fails permanently when by is not a number', async () => {
    await expect(exec({}, { value: 1, by: 'abc' })).rejects.toBeInstanceOf(PermanentStepError);
  });
});
