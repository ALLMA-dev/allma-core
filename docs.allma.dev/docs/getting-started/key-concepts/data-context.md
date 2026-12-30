# Key Concept: The Data Context

The **Data Context** is the central nervous system of every Flow execution. It is a single, evolving JSON object that carries state and data throughout the entire lifecycle of a workflow.

### `currentContextData`

The official name for the Data Context object within a Flow is `currentContextData`.

- **Initialization:** When a Flow is triggered, the initial payload you provide becomes the starting `currentContextData`.
- **Evolution:** As each Step executes, its output is merged back into `currentContextData`. This means the context grows and changes, accumulating results and making them available to all subsequent steps.
- **Inspection:** The Allma Admin Panel allows you to inspect the exact state of `currentContextData` before and after every single step of an execution, providing complete visibility into your data's journey.

### Mappings & JSONPath

Allma doesn't just pass the entire, massive `currentContextData` object to every step. That would be inefficient and create tightly coupled steps. Instead, we use **mappings** to precisely control what data a step receives as input and what data it contributes back to the context.

To select and shape the data, Allma uses **JSONPath**, a standardized query language for JSON.

- **`inputMappings`**: This configuration on a Step defines which parts of `currentContextData` are extracted and shaped into the `input` payload for that specific step.
- **`outputMappings`**: This configuration defines how the `output` from the step is merged back into the `currentContextData`, making its results available for the rest of the flow.

#### Example:

Imagine your `currentContextData` looks like this after a step that loaded a user profile:
```json
{
  "userId": "u-123",
  "profile": {
    "name": "Jane Doe",
    "email": "jane.doe@example.com",
    "rawApiResponse": { "... a large object ..." }
  }
}
```

An `LLM_INVOCATION` step might need to generate a welcome email. Its `inputMappings` could look like this:

```json
{
  "customerName": "$.profile.name",
  "emailAddress": "$.profile.email"
}
```

Allma would use these JSONPath expressions to create a clean `input` object for the LLM step, shielding it from the complexity of the full context:

```json
{
  "customerName": "Jane Doe",
  "emailAddress": "jane.doe@example.com"
}
```

This mapping mechanism is fundamental to building clean, maintainable, and decoupled workflows in Allma.

#### Missing and unreadable data

An ordinary missing JSONPath source remains unset in the prepared step input and records an `INPUT_MAPPING` warning. A path that reaches an S3 payload pointer is different: if Allma cannot read that object, input preparation records the mapping failure and throws `RetryableStepError` before the step handler or output mapping runs. The existing Step Functions retry policy controls those attempts. A successful retry can then use the payload's existing value; no replacement output is written by the failed attempt.

Template rendering also distinguishes a missing path from a failed payload read. A missing path keeps its existing `undefined` result, and an ambiguous non-S3 JSONPath error can still fall back to the original literal text. A failed S3 read propagates as `TransientStepError` through nested literals and `customConfig`; handler configuration retries follow the existing handler retry policy. Reads made after a handler has run, such as conditional transition evaluation, remain transient errors and do not become whole-task retries, so prior business work is not replayed.

#### Reproduce an unreadable input payload in development

Use an isolated development flow and a test object in the configured execution traces bucket. Create a JSON object such as `{"value":"original"}` and record its bucket/key as an `_s3_output_pointer` at `currentContextData.payload`. Configure a step with `inputMappings: {"value":"$.payload.value"}` and an output mapping that writes the step result back to `$.payload.value`. Temporarily deny the Allma execution role `s3:GetObject` for only that test key (or use a nonexistent key to exercise a missing-object response), then start the flow. In the execution history, inspect the input-mapping error and confirm the step's handler output and output mapping did not occur. Restore read access or upload the JSON body at the same key, then start a fresh execution and confirm the mapped value is `original` before the handler runs. Remove the isolated flow and test object and restore any temporary key-scoped policy after inspection. This check uses existing S3 and flow resources; it does not require a new environment variable or table record.
