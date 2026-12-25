import {
  StepHandler,
  StepHandlerOutput,
  StepDefinition,
  PermanentStepError,
  ListAppendCustomConfigSchema as ListAppendInputSchema,
} from '@allma/core-types';

export const executeListAppendTransformer: StepHandler = async (
  stepDefinition: StepDefinition,
  stepInput: Record<string, unknown>,
): Promise<StepHandlerOutput> => {
  const validation = ListAppendInputSchema.safeParse(stepInput);
  if (!validation.success) {
    throw new PermanentStepError(`Invalid input for system/list-append: ${validation.error.message}`);
  }

  const { item, items, maxLength } = validation.data;
  const list: unknown = validation.data.list ?? [];
  if (!Array.isArray(list)) {
    throw new PermanentStepError(`Invalid input for system/list-append: 'list' must be an array, but received ${typeof list}.`);
  }

  const appended = [...list, ...(items ?? [item])];

  return {
    outputData: {
      result: maxLength === undefined ? appended : appended.slice(-maxLength),
    },
  };
};
