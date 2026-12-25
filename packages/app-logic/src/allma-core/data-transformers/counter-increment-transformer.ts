import { inspect } from 'node:util';
import {
  StepHandler,
  StepHandlerOutput,
  StepDefinition,
  PermanentStepError,
  CounterIncrementCustomConfigSchema as CounterIncrementInputSchema,
} from '@allma/core-types';

const MAX_RECEIVED_PREVIEW_LENGTH = 200;

// A `{{path}}` template renders an unset counter as '', and Number('') is 0, so a blank string must
// be read as "unset" or the configured `start` is silently ignored.
const isUnset = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

function resolveCurrentValue(value: unknown, start: number): number {
  if (isUnset(value)) return start;

  const current = typeof value === 'string' ? Number(value) : value;
  if (typeof current !== 'number' || !Number.isFinite(current)) {
    const received = inspect(value).slice(0, MAX_RECEIVED_PREVIEW_LENGTH);
    throw new PermanentStepError(`Invalid input for system/counter-increment: 'value' must be a number, but received ${received}.`);
  }
  return current;
}

export const executeCounterIncrementTransformer: StepHandler = async (
  stepDefinition: StepDefinition,
  stepInput: Record<string, unknown>,
): Promise<StepHandlerOutput> => {
  const validation = CounterIncrementInputSchema.safeParse(stepInput);
  if (!validation.success) {
    throw new PermanentStepError(`Invalid input for system/counter-increment: ${validation.error.message}`);
  }

  const { value, by, start } = validation.data;

  return {
    outputData: {
      result: resolveCurrentValue(value, start) + by,
    },
  };
};
