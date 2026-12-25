import { FlowRuntimeState, StepInstance, PermanentStepError, TransitionEvaluationEvent, TransitionLimitOutcome } from '@allma/core-types';
import { log_error, log_debug, log_info } from '@allma/core-sdk';

const DEFAULT_MAX_TRANSITIONS = 5;

export interface TransitionLimitResult {
    /** The step to continue at. Differs from the resolved step only when `limitReached` is true. */
    nextStepId: string | undefined;
    limitReached: boolean;
}

/**
 * Enforces execution limits on transitions to prevent infinite loops.
 * Modifies runtimeState.transitionCounts to track executions.
 * At a limit, applies the declared `onMaxTransitions` outcome, or throws a PermanentStepError.
 */
export function enforceTransitionLimits(
    stepInstanceConfig: StepInstance,
    nextStepId: string | undefined,
    transitionDetails: TransitionEvaluationEvent,
    runtimeState: FlowRuntimeState,
    correlationId: string
): TransitionLimitResult {
    if (!nextStepId || !transitionDetails) return { nextStepId, limitReached: false };

    const stepId = stepInstanceConfig.stepInstanceId;
    let maxTransitions: number;
    let transitionKey: string;
    let edgeOutcome: TransitionLimitOutcome | undefined;

    // Ensure transitionCounts exists in the state
    if (!runtimeState.transitionCounts) {
        runtimeState.transitionCounts = {};
    }

    if (transitionDetails.type === 'DEFAULT') {
        maxTransitions = stepInstanceConfig.defaultNextMaxTransitions ?? DEFAULT_MAX_TRANSITIONS;
        transitionKey = `${stepId}_default`;
        edgeOutcome = stepInstanceConfig.defaultNextOnMaxTransitions;
    } else if (transitionDetails.type === 'CONDITION') {
        // Find the exact transition configuration that was matched
        const matchedIndex = stepInstanceConfig.transitions?.findIndex(
            t => t.condition === transitionDetails.condition && t.nextStepInstanceId === nextStepId
        ) ?? -1;

        if (matchedIndex !== -1) {
            const matchedTransition = stepInstanceConfig.transitions![matchedIndex];
            maxTransitions = matchedTransition.maxTransitions ?? DEFAULT_MAX_TRANSITIONS;
            transitionKey = `${stepId}_transition_${matchedIndex}`;
            edgeOutcome = matchedTransition.onMaxTransitions;
        } else {
            // Fallback key if direct match fails
            maxTransitions = DEFAULT_MAX_TRANSITIONS;
            transitionKey = `${stepId}_to_${nextStepId}`;
        }
    } else {
        // END_OF_PATH or other terminal events don't loop
        return { nextStepId, limitReached: false };
    }

    // 0 means infinite
    if (maxTransitions === 0) return { nextStepId, limitReached: false };

    const currentCount = runtimeState.transitionCounts[transitionKey] || 0;

    if (currentCount < maxTransitions) {
        runtimeState.transitionCounts[transitionKey] = currentCount + 1;
        delete runtimeState.limitExitsTaken;
        log_debug(`Incremented transition count for '${transitionKey}'. Current count: ${currentCount + 1}/${maxTransitions}`, {}, correlationId);
        return { nextStepId, limitReached: false };
    }

    // Mutate details for accurate execution logging
    transitionDetails.type = 'MAX_TRANSITIONS_REACHED';
    transitionDetails.chosenNextStepId = undefined;

    const outcome = edgeOutcome ?? stepInstanceConfig.onMaxTransitions ?? { behavior: 'FAIL' };
    const logContext = { transitionKey, currentCount, behavior: outcome.behavior };

    if (outcome.behavior === 'END_PATH') {
        log_info(`Transition limit of ${maxTransitions} reached for '${transitionKey}'. Ending the path.`, logContext, correlationId);
        return { nextStepId: undefined, limitReached: true };
    }

    if (outcome.behavior === 'GO_TO_STEP') {
        const limitExitsTaken = runtimeState.limitExitsTaken ?? [];
        if (limitExitsTaken.includes(transitionKey)) {
            log_error(`Limit exit of '${transitionKey}' loops back to itself.`, logContext, correlationId);
            throw new PermanentStepError(
                `Infinite loop prevented: The limit exit of transition '${transitionKey}' to step '${outcome.nextStepInstanceId}' returned to the same exhausted transition, and no transition with a limit was taken in between. Point 'onMaxTransitions' at a step outside the loop.`
            );
        }
        runtimeState.limitExitsTaken = [...limitExitsTaken, transitionKey];
        transitionDetails.chosenNextStepId = outcome.nextStepInstanceId;
        log_info(`Transition limit of ${maxTransitions} reached for '${transitionKey}'. Continuing at '${outcome.nextStepInstanceId}'.`, logContext, correlationId);
        return { nextStepId: outcome.nextStepInstanceId, limitReached: true };
    }

    log_error(`Transition limit reached for step '${stepId}'. Limit: ${maxTransitions}`, logContext, correlationId);
    throw new PermanentStepError(
        `Infinite loop prevented: Transition limit of ${maxTransitions} reached for step '${stepId}' (transition '${transitionKey}'). Declare 'onMaxTransitions' to continue elsewhere at the limit, or set the limit to 0 to remove it.`
    );
}
