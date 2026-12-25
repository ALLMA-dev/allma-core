import {
  FlowRuntimeState,
  StepDefinition,
  DataTransformationStepSchema,
  StepHandler,
  SystemModuleIdentifiers,
  SYSTEM_STEP_DEFINITIONS,
  StepType,
} from '@allma/core-types';
import { log_error } from '@allma/core-sdk';
import { executeComposeObjectTransformer } from '../data-transformers/compose-object-transformer.js';
import { executeGenerateArrayTransformer } from '../data-transformers/generate-array-transformer.js';
import { executeArrayAggregatorTransformer } from '../data-transformers/array-aggregator-transformer.js';
import { executeFlattenArrayTransformer } from '../data-transformers/flatten-array-transformer.js';
import { executeDateTimeCalculator } from '../data-transformers/date-time-calculator.js';
import { executeJoinDataTransformer } from '../data-transformers/join-data-transformer.js';
import { executeGenerateUuidTransformer } from '../data-transformers/generate-uuid-transformer.js';
import { executeListAppendTransformer } from '../data-transformers/list-append-transformer.js';
import { executeCounterIncrementTransformer } from '../data-transformers/counter-increment-transformer.js';
import { renderNestedTemplates } from '../../allma-core/utils/template-renderer.js';

const dataTransformationModuleRegistry = SYSTEM_STEP_DEFINITIONS
  .filter(def => def.stepType === StepType.DATA_TRANSFORMATION)
  .reduce((acc, def) => {
    switch (def.moduleIdentifier) {
      case SystemModuleIdentifiers.COMPOSE_OBJECT_FROM_INPUT:
        acc[def.moduleIdentifier] = executeComposeObjectTransformer;
        break;
      case SystemModuleIdentifiers.GENERATE_ARRAY:
        acc[def.moduleIdentifier] = executeGenerateArrayTransformer;
        break;
      case SystemModuleIdentifiers.ARRAY_AGGREGATOR:
        acc[def.moduleIdentifier] = executeArrayAggregatorTransformer;
        break;
      case SystemModuleIdentifiers.FLATTEN_ARRAY:
        acc[def.moduleIdentifier] = executeFlattenArrayTransformer;
        break;
      case SystemModuleIdentifiers.DATE_TIME_CALCULATOR:
        acc[def.moduleIdentifier] = executeDateTimeCalculator;
        break;
      case SystemModuleIdentifiers.JOIN_DATA:
        acc[def.moduleIdentifier] = executeJoinDataTransformer;
        break;
      case SystemModuleIdentifiers.GENERATE_UUID:
        acc[def.moduleIdentifier] = executeGenerateUuidTransformer;
        break;
      case SystemModuleIdentifiers.LIST_APPEND:
        acc[def.moduleIdentifier] = executeListAppendTransformer;
        break;
      case SystemModuleIdentifiers.COUNTER_INCREMENT:
        acc[def.moduleIdentifier] = executeCounterIncrementTransformer;
        break;
    }
    return acc;
  }, {} as Record<string, StepHandler>);

/**
 * Main handler for DATA_TRANSFORMATION steps. It acts as a dispatcher based on the moduleIdentifier.
 */
export const handleDataTransformation: StepHandler = async (
  stepDefinition: StepDefinition,
  stepInput: Record<string, any>,
  runtimeState: FlowRuntimeState,
) => {
  const correlationId = runtimeState.flowExecutionId;
  const parsedStepDef = DataTransformationStepSchema.safeParse(stepDefinition);

  if (!parsedStepDef.success) {
    log_error("StepDefinition for DATA_TRANSFORMATION is invalid.", { errors: parsedStepDef.error.flatten() }, correlationId);
    throw new Error("Invalid StepDefinition for DATA_TRANSFORMATION.");
  }

  const { moduleIdentifier } = parsedStepDef.data;
  const handler = moduleIdentifier ? dataTransformationModuleRegistry[moduleIdentifier] : undefined;

  if (handler) {
    // Isolate templating string resolution to the customConfig only
    const rawCustomConfig = parsedStepDef.data.customConfig || {};
    const templateContext = { ...runtimeState.currentContextData, ...runtimeState, ...stepInput };
    const renderedCustomConfig = await renderNestedTemplates(rawCustomConfig, templateContext, correlationId) || {};

    // Combine static config with dynamic input to make modules more configurable.
    // stepInput (from mappings) takes precedence over customConfig.
    const combinedInput = {
      ...renderedCustomConfig,
      ...stepInput,
    };
    return handler(stepDefinition, combinedInput, runtimeState);
  } else {
    log_error(`Unsupported or missing moduleIdentifier for DATA_TRANSFORMATION step: '${moduleIdentifier}'`, {}, correlationId);
    throw new Error(`Unsupported or unconfigured DATA_TRANSFORMATION module: ${moduleIdentifier}`);
  }
};