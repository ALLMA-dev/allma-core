---
title: Advanced Error Handling
sidebar_position: 5
---

# Advanced Error Handling

Real-world automations must be resilient to failure. Allma provides a multi-layered error handling system to manage different types of errors, from temporary network hiccups to invalid data from an AI model.

This guide covers four key strategies: **Transient Retries**, **Content-Based Retries**, **Fallbacks**, and **Limit Exits** for loops.

---

### Scenario 1: Handling Transient API Failures

Transient errors are temporary issues, like a brief network outage or a third-party API returning a `503 Service Unavailable` error. These can often be resolved by simply trying again.

**Use Case:** An `API_CALL` step that might occasionally fail due to network instability.

**Configuration:**

1.  Select your `API_CALL` step.
2.  Go to the **Error Handling** section.
3.  Configure the `onError.retries` block:

    ```json
    "onError": {
      "retries": {
        "count": 3,
        "intervalSeconds": 5,
        "backoffRate": 2.0
      }
    }
    ```

**How it Works:**
-   If the API call fails with a transient error (e.g., a 5xx status code), the orchestrator will pause.
-   It will wait **5 seconds** (`intervalSeconds`) before the first retry.
-   If that fails, it will wait **10 seconds** (5 * 2.0) before the second retry.
-   If that fails, it will wait **20 seconds** (10 * 2.0) before the final retry.
-   If all **3** (`count`) retries fail, the error is considered permanent.

This exponential backoff strategy is the standard way to handle transient failures gracefully without overwhelming the target service.

---

### Scenario 2: Handling Bad LLM Output (Content-Based Retries)

Sometimes, the error isn't with the network but with the *content* of a response. A common example is asking an LLM for a JSON object but receiving malformed JSON or plain text instead.

**Use Case:** An `LLM_INVOCATION` step with `jsonOutputMode: true` that occasionally fails to produce valid JSON.

**Configuration:**

1.  Select your `LLM_INVOCATION` step.
2.  Ensure `customConfig.jsonOutputMode` is set to `true`.
3.  Configure the `onError.retryOnContentError` block:

    ```json
    "onError": {
      "retryOnContentError": {
        "count": 2
      }
    }
    ```

**How it Works:**
-   The step handler executes the LLM call.
-   It receives the response and attempts to parse it as JSON.
-   If parsing fails, it throws a special `ContentBasedRetryableError`.
-   The step executor catches this error, sees that `retryOnContentError` is configured, and immediately re-invokes the step handler up to **2** (`count`) times.
-   These retries are internal to the Allma step processor and happen much faster than the transient retries, providing a rapid feedback loop to the LLM.

---

### Scenario 3: Graceful Failure with Fallbacks

What happens after all retries are exhausted? Instead of letting the entire flow fail, you can define a fallback path.

**Use Case:** Our API call from Scenario 1 has failed all of its transient retries. We want to send a notification and end the flow gracefully instead of marking it as "FAILED".

**Configuration:**

1.  Create a separate branch in your flow for handling failures. This might include an `SNS_SEND` step named `Notify Failure` and an `END_FLOW` step.
2.  Select the original `API_CALL` step.
3.  In the `onError` block, add the `fallbackStepInstanceId`:

    ```json
    "onError": {
      "retries": {
        "count": 3,
        "intervalSeconds": 5,
        "backoffRate": 2.0
      },
      "fallbackStepInstanceId": "Notify Failure",
      "logLevel": "ERROR"
    }
    ```

### Reading the Failure in the Fallback Step

The engine writes the failed step's error to the flow context at `$.lastError`. Map it into the fallback step like any other context value:

```json
"inputMappings": {
  "reason": "$.lastError.errorMessage",
  "failedStep": "$.lastError.errorDetails.failedStepInstanceId"
}
```

`$.lastError` has `errorName`, `errorMessage`, `errorDetails` (`failedStepInstanceId` plus any details the error carries) and `isRetryable`. A later failure that routes to a fallback overwrites it. It also overwrites a context key that you named `lastError`.

### Surfacing Fallback Failures Loudly (`logLevel`)

By default, the engine logs a `WARN` when transitioning to a fallback step. For permanent failures (such as invalid query syntax or schema violations), this can cause the flow to report success while silently taking the fallback path.

Setting `"logLevel": "ERROR"` instructs the engine to emit:
- A structured `ERROR` log containing `flowId`, `flowExecutionId`, `stepInstanceId`, `fallbackStepInstanceId`, `errorClass`, `errorName`, `errorMessage`, and `retriesExhausted`.
- An embedded CloudWatch EMF metric (`FlowFallbackFired` with dimensions `flowId` and `stepInstanceId`), allowing CloudWatch alarms or E2E tests to trigger on fallbacks with zero per-step boilerplate.

If `logLevel` is omitted or set to `"WARN"`, the engine preserves the default quiet warning behavior.

**Execution Path:**

1.  The `API_CALL` step fails.
2.  The orchestrator performs its 3 configured retries.
3.  All retries fail. The error is now considered permanent.
4.  Instead of stopping, the orchestrator checks for a `fallbackStepInstanceId`.
5.  It finds the fallback and immediately transitions the flow's execution to the `Notify Failure` step.
6.  The `Notify Failure` step runs, sending an alert.
7.  The flow then proceeds from there, eventually completing with a **"COMPLETED"** status.

---

### Scenario 4: How a Bounded Loop Ends

A transition can lead back to an earlier step, so a flow can loop. Each transition can be taken 5 times per execution by default. When the limit is reached, the step fails unless you declare what to do.

**Use Case:** A `Check Result` step sends the flow back to `Fetch More` while the result is incomplete. After 3 attempts, the flow must continue with the partial result.

**Configuration:**

1.  Select the `Check Result` step.
2.  Open the conditional transition to `Fetch More`.
3.  Set **Transition limit** to `3`.
4.  Set **At the limit** to the `Report Partial` step.

    ```json
    "transitions": [
      {
        "condition": "$.steps_output.incomplete",
        "nextStepInstanceId": "Fetch More",
        "maxTransitions": 3,
        "onMaxTransitions": {
          "behavior": "GO_TO_STEP",
          "nextStepInstanceId": "Report Partial"
        }
      }
    ]
    ```

**How it Works:**
-   The loop ends early when the condition is false. The flow then takes the next matching transition or the default transition.
-   If the condition is still true after 3 transitions, the flow continues at `Report Partial`. The execution log of `Check Result` shows `MAX_TRANSITIONS_REACHED`.
-   To end the path instead, use `"behavior": "END_PATH"`. To use one outcome for each transition of a step, set `onMaxTransitions` on the step.
-   Point the exit at a step outside the loop. An exit that leads straight back to the exhausted transition fails the step.

See [Transition limits](../reference/flow-definition-reference.md#transition-limits) for all rules.

By combining these strategies, you can build highly resilient and reliable workflows that can gracefully handle the inherent unpredictability of distributed systems and AI models.