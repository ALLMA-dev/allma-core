import { describe, it, expect } from 'vitest';
import { PermanentStepError, StepType, SystemModuleIdentifiers } from '@allma/core-types';
import { handleDataTransformation } from '../../../../src/allma-core/step-handlers/data-transformation-handler.js';
import { makeStepInstance, makeRuntimeState } from '../../_helpers/fixtures.js';

const exec = async (customConfig: Record<string, unknown>, stepInput: Record<string, unknown> = {}, context = {}) => {
  const step = makeStepInstance({
    stepType: StepType.DATA_TRANSFORMATION,
    moduleIdentifier: SystemModuleIdentifiers.LIST_APPEND,
    customConfig,
  } as never);
  const { outputData } = await handleDataTransformation(step as never, stepInput, makeRuntimeState({ currentContextData: context }));
  return outputData?.result;
};

describe('list-append-transformer', () => {
  it.each([
    ['one item to a populated list', { list: [1, 2], item: 3 }, [1, 2, 3]],
    ['several items in order', { list: [1], items: [2, 3] }, [1, 2, 3]],
    ['an array item as one element', { list: [[1]], item: [2, 3] }, [[1], [2, 3]]],
    ['a null item as a value', { list: [1], item: null }, [1, null]],
    ['to a null list', { list: null, item: 'a' }, ['a']],
    ['nothing for empty items', { list: [1, 2], items: [] }, [1, 2]],
    ['and keeps the newest maxLength entries', { list: [1, 2, 3], items: [4, 5], maxLength: 2 }, [4, 5]],
  ])('appends %s', async (_name, input, expected) => {
    expect(await exec({}, input)).toEqual(expected);
  });

  it('starts a new list when the configured path is unset', async () => {
    expect(await exec({ list: '$.log', item: '$.entry' }, {}, { entry: 'a' })).toEqual(['a']);
  });

  it('does not mutate the input list', async () => {
    const list = [1];
    await exec({}, { list, item: 2 });
    expect(list).toEqual([1]);
  });

  it.each(['text', 5, { a: 1 }, false, ''])('fails permanently when list is %j', async (list) => {
    await expect(exec({}, { list, item: 1 })).rejects.toBeInstanceOf(PermanentStepError);
  });

  it.each([
    ['both item and items', { list: [], item: 1, items: [2] }],
    ['neither item nor items', { list: [] }],
    ['an unresolved entry in items', { list: [], items: [1, undefined] }],
  ])('fails permanently with %s', async (_name, input) => {
    await expect(exec({}, input)).rejects.toBeInstanceOf(PermanentStepError);
  });
});
