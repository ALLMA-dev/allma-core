# @allma/core-types

## 2.4.0

### Minor Changes

- 178694a: A flow removed from the config bundle (`initialAllmaConfigPath`) is now unpublished on the next `cdk deploy`. It is never deleted, and adding it back publishes it again. Only flows that the same bundle imported before are unpublished: flows made in the Admin Panel or imported by another bundle stay published, and so do flows whose owner is unknown, which are named in the importer log. An empty or failed import unpublishes nothing. The first import after the upgrade only stamps ownership (`configBundleId` on the flow metadata), so it unpublishes nothing. `allma-flows deploy` and `POST /v1/allma/import` do not prune. The Admin Panel lists of flows, prompts and tags now return every page instead of the first 1 MB.

### Patch Changes

- aa2adf5: Parallel fan-outs keep working when the `@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2` feature flag is on. Both Distributed Maps now set `resultWriterV2` next to `resultWriter`, with the same bucket and prefix, so the ResultWriter is rendered for either flag value. The parallel aggregator now aggregates an inline array of branch results like results fetched from S3, and fails the step with a `PermanentStepError` naming `mapResultsDetails` when no branch results exist, instead of returning an empty `aggregatedData`. `ProcessorInput['parallelAggregateInput']['mapResultsDetails']` is widened to the S3 descriptor or an array of `BranchResult`; TypeScript code that reads `.MapRunArn` or `.ResultWriterDetails` from it without narrowing needs an `Array.isArray` check.

## 2.3.1

### Patch Changes

- 41e9c6f: Update the package author to Nick Kavunenko.

## 2.3.0

### Minor Changes

- a190662: Add two `DATA_TRANSFORMATION` modules. `system/list-append` appends one or more items to an array and creates it when it is unset. `system/counter-increment` adds a step to a number and starts an unset counter from `start`. The flow builder exports them as `listAppend` and `counterIncrement`.
- bbd0696: Add prompt caching to `LLM_INVOCATION`. Put `{{cachePoint}}` in a prompt template at the end of its stable part, and Claude (3.7 and later) and Amazon Nova models on Bedrock cache the text before it. Other models get the same prompt without a marker. Token usage now has `cachedInputTokens` and `cacheWriteInputTokens`, also for the automatic cache of Gemini. The execution log, the step statistics and the admin panel show them. The deployment adds one index, `GSI_StepStats_ByCacheUsage`, to the execution log table. DynamoDB accepts one new index per update, so from `@allma/core-cdk` before 1.3.0, deploy 1.2.0 (if you are below it), then 1.3.0, then this version.
- e502b9d: A flow can declare what happens when a transition limit is reached. Set `onMaxTransitions` on a transition or a step, or `defaultNextOnMaxTransitions` for the default transition, to `GO_TO_STEP`, `END_PATH` or `FAIL`. Without it, the step fails at the limit as before. The flow builder, `eject` and the visual editor support the new fields, and the execution log shows the exit that was taken.

## 2.2.0

### Minor Changes

- 67e0d13: A step's `onError.fallbackStepInstanceId` now applies when a synchronous sub-flow fails, when a `PARALLEL_FORK_MANAGER` with `failOnBranchError` has a failed branch, and when a wait or polling step fails or times out. Before, these failures ended the flow FAILED without a FAILED step record and without the fallback. The FAILED record of a sync sub-flow step carries the child's error name, message and execution ARN. A step without `onError` still fails the flow. `ProcessorInput` has a new optional `asyncTaskFailure` field.
- f0f0ffa: Secure the public flow-trigger (`POST /allma/flows/{flowId}/trigger`) and resume (`POST /allma/resume`) routes. Both routes now enforce AWS IAM (SigV4) at the gateway by default; set `adminApi.webhookApiKeySecretArn` to instead accept an `x-api-key` / `Authorization: Bearer` caller secret that the Lambda verifies against Secrets Manager. The authenticated caller identity is carried as `ownerPrincipal` through the flow run and stamped onto `WAIT_FOR_EXTERNAL_EVENT` continuation records, so a resume now atomically verifies the caller owns the waiting run (403 on mismatch, 404 on missing key) before sending `SendTaskSuccess`. The internal system resume from `finalize-flow` authenticates its own call (SigV4 and/or a body HMAC signature).

### Patch Changes

- cd298fc: Add `outputValidation` path type checks (`array`, `object`, `string`, `number`, `boolean`) to `@allma/core-types`, enforce them in `step-executor` to raise `ContentBasedRetryableError`, and document the configuration in `@allma/admin-shell` and docs.

## 2.1.0

### Minor Changes

- fdaa526: Add a pluggable redactor to the core-sdk logger.

  - `@allma/core-sdk`: new `setLogRedactor(fn)`, `createKeyPatternRedactor({ keys, patterns, replacement? })` and `LogRedactor`. The redactor runs on `details` and `message` at every level. If it throws or returns the wrong type, the line is written with `message` and `details` set to `'[REDACTION_FAILED]'`. The logger also registers a key/pattern redactor from the `LOG_REDACTION_CONFIG` env var when no redactor is registered yet. With no redactor and no env var, output is unchanged. `sendCloudFormationResponse` now logs through the structured logger instead of `console`.
  - `@allma/core-types`: new `LogRedactionConfigSchema` / `LogRedactionConfig` and `ENV_VAR_NAMES.LOG_REDACTION_CONFIG`.
  - `@allma/core-cdk`: new optional `StageConfig.logging.redaction`. The platform Lambdas get it through `LOG_REDACTION_CONFIG`, so platform log lines are redacted too.

  Upgrade note: platform Lambdas no longer write the raw event dumps (iterative step processor `RAW_EVENT`, async-handler context, flow-start SQS body, MCP error body) with `console.log`. They now log at `DEBUG`, so they are hidden at the default `INFO` level. Set `LOG_LEVEL=DEBUG` to see them again.

## 2.0.0

### Major Changes

- 3cecdb5: **Breaking:** remove the `log_info`, `log_warn`, `log_error` and `log_debug` exports. They were plain `console` wrappers that shadowed the structured logger. Use the same-named functions from `@allma/core-sdk`, which take `(message, details?, correlationId?)`.
- dddce9f: **Breaking:** remove the stub helpers `withAdminAuth`, `AuthContext`, `createApiGatewayResponse`, `buildSuccessResponse`, `buildErrorResponse`, `offloadIfLarge` and `getAdminApiDomain`. They did nothing real — `withAdminAuth` passed every request through unchecked. Import `withAdminAuth`, the response builders and `offloadIfLarge` from `@allma/core-sdk`. `AuthContext` is now the core-sdk interface of the same name (a type, not a class), filled by `getAuthContext`. `getAdminApiDomain` has no replacement; it returned a placeholder `example.com` domain.

### Patch Changes

- 62c2f20: Support onError.logLevel to surface fallback failures loudly as structured ERROR logs and CloudWatch EMF metrics

## 1.9.0

### Minor Changes

- 62ea629: Add top-level tool schemas (`LlmBuiltInToolType`, `LlmBuiltInToolSchema`, `LlmFunctionToolSchema`, `LlmToolDeclarationSchema`, `LlmToolChoiceSchema`, `LlmToolCallRequest`) to `LLM_INVOCATION` step payloads and extend `LlmGenerationRequest`/`LlmGenerationResponse`.

## 1.8.0

### Minor Changes

- 6c59a8b: Upgrade repository target to Node 24 and TypeScript 5.7. This bumps the \`@types/node\` definitions and compiler target, which may require consumers to update their build environments to Node 24 and TS 5.7+.

## 1.7.0

### Minor Changes

- 062e1ec: Centralize the remaining system-module `customConfig` schemas into
  `@allma/core-types`, completing the module-config registry started in Phase 0.

  - **`@allma/core-types`**: add and export the `customConfig` schemas (and their
    inferred types) for the 13 system modules that previously validated their
    config only inside `allma-app-logic`: `ddb-query-to-s3-manifest`,
    `s3-list-files`, `sqs-get-queue-attributes`, `sqs-receive-messages`,
    `dynamodb-query-and-update`, `dynamodb-update-item`, `array-aggregator`,
    `compose-object-from-input`, `date-time-calculator`, `flatten-array`,
    `generate-array`, `join-data`, and `generate-uuid`. All 16 system modules are
    now registered in `SYSTEM_MODULE_CONFIG_SCHEMAS`, so
    `SYSTEM_MODULES_WITHOUT_CONFIG_SCHEMA` is now empty. A new
    `QueueAttributeNameSchema` re-declares the SQS queue-attribute enum so
    core-types stays free of an `@aws-sdk/client-sqs` dependency. The Phase 0
    completeness test continues to enforce that every module is classified.
  - **`@allma/core-cdk`**: rebuilt to pick up the bundled `allma-app-logic`
    handlers, which now import these schemas from `@allma/core-types` instead of
    re-declaring them locally (single source of truth; no runtime behavior change).

  Additive and backward compatible: the schemas are byte-for-byte equivalent to the
  ones the runtime handlers already enforced, so no flow that validates today stops
  validating.

- ba438df: Add the `authoringSource` flow-ownership marker (Flows-as-Code Phase 2, RFC §6).

  `FlowDefinition`, `FlowAuthoringFormat`, and `FlowDefinitionObjectSchema` gain an optional
  `authoringSource?: 'code' | 'visual'` field that defaults to `'visual'`, so every existing flow is
  unchanged. `@allma/flow-builder`'s `build()` now stamps `'code'` on the flows it emits, marking them
  as managed in code. This is the persisted signal the Visual Editor uses to open code-owned flows
  read-only. The change is additive and backward compatible.

- 062e1ec: Flows-as-Code Phase 0 — foundational, fully backward-compatible platform changes.

  - **`@allma/core-types`**: add the canonical module-config registry
    (`SYSTEM_MODULE_CONFIG_SCHEMAS`, `SYSTEM_MODULES_WITHOUT_CONFIG_SCHEMA`,
    `MODULE_CONFIG_STEP_TYPES`, `getSystemModuleConfigSchema`) mapping system
    `moduleIdentifier`s to their existing `customConfig` schemas, plus a reusable
    warn-mode validator (`collectCustomConfigWarnings`) that never throws on
    unknown/consumer modules. Add `FlowAuthoringSchema`/`FlowAuthoringFormat`
    (a `FlowDefinition` without the server-owned `createdAt`/`updatedAt`/
    `publishedAt`/`isPublished`, `version` defaulting to `1`) and the
    `applyFlowImportDefaults` helper. Add the `SystemModuleIdentifier` type. A
    completeness test fails CI if a new step type or system module is added without
    a registry entry or an explicit gap acknowledgement.
  - **`@allma/core-sdk`**: `validateAllmaConfig` now stamps `createdAt`/`updatedAt`
    (and defaults `version`) for authoring-format flows before validation, so
    flows authored without those server-owned fields import cleanly. Full flows
    already carrying them are unchanged.
  - **`@allma/core-cdk`**: rebuilt to pick up the bundled `allma-app-logic`
    importer change — the import path now stamps flow timestamps and runs a
    non-fatal `customConfig` lint pass (logged via the structured logger). No
    flow that imports today stops importing; enforcement is a later phase.

## 1.6.0

### Minor Changes

- 3209d7e: Add a `NONE` parallel-aggregation strategy — a barrier that does not collect branch results.

  `PARALLEL_FORK_MANAGER` always runs an aggregation step after the branches, and the existing
  strategies (`COLLECT_ARRAY`/`MERGE_OBJECTS`/`SUM`) all resolve every branch's full context from S3
  before combining — which exhausts the aggregator lambda on large fan-outs even when the combined
  result isn't needed.

  `strategy: "NONE"` skips resolving and collecting branch contexts entirely (the memory-heavy work),
  writing a small summary to the step output instead of a large array. It still honors
  `failOnBranchError` by reading only each branch's small inline status (no context is hydrated); with
  `failOnBranchError: false` it is pure fire-and-forget and skips fetching branch results altogether.
  Use it for side-effecting branches whose combined output you don't consume downstream.

  Adds `AggregationStrategy.NONE` to `@allma/core-types` and its handling in the aggregator; documented
  under the parallel-fork-manager reference. Existing strategies are unchanged.

## 1.5.0

### Minor Changes

- f4b1483: Add optional support for calling Gemini through **Vertex AI** instead of the
  key-based Gemini Developer API, to escape the low rate limits of API-key access.

  The `LLM_INVOCATION` Gemini adapter now constructs a Vertex AI client when
  `gemini.useVertex` is set in the stage config (new `gemini` block:
  `useVertex`, `gcpProjectId`, `gcpLocation`, optional `serviceAccountKeySecretArn`).
  Authentication uses a GCP service-account key from Secrets Manager when provided,
  otherwise Application Default Credentials / Workload Identity Federation. The CDK
  construct injects the new env vars (`GEMINI_USE_VERTEX`, `GCP_PROJECT_ID`,
  `GCP_LOCATION`, `GCP_SA_KEY_SECRET_ARN`) onto the iterative step processor and
  grants read access to the service-account key secret when configured.

  Fully backward-compatible and feature-flagged: with `useVertex` unset (the
  default), Gemini keeps using the existing API key from `aiApiKeySecretArn`.

- 009f92a: feat(executions): crash-safe client notifications & execution status events (phase 3)

  Implements Pillar C of the real-time execution status design: the application that triggered a
  flow is reliably told about progress and terminal status — **including hard crashes** — without
  Admin (Cognito) credentials. All additions are optional and backward-compatible.

  - **Per-trigger callback.** A new optional `notificationConfig` on the trigger input
    (`{ webhookUrl?, snsTopicArn?, sqsUrl?, events, correlationKey?, signingSecretArn? }`) is
    persisted on the root execution record. Webhooks are HMAC-SHA256 signed when a signing-secret ARN
    is supplied (the platform reads it at send time and never stores raw secrets).
  - **Status SNS topic.** A new `AllmaExecutionStatusTopic-<stage>` (stack output) broadcasts every
    lifecycle event with filterable message attributes (`flowDefinitionId`, `rootFlowExecutionId`,
    `eventType`, `status`) for server-side subscription filtering, including cross-account.
  - **Shared event schema.** `notifications/execution-events.ts` defines the self-describing JSON
    payload (`schemaVersion`, ids, `status`, `checkpoint`, `progressPercent`, `headline`,
    `correlationKey`, `errorInfo`, `occurredAt`). Delivery is at-least-once and unordered; consumers
    dedupe on `(flowExecutionId, eventType, occurredAt)`.
  - **Crash-safe dispatcher + reconciler.** A new `execution-lifecycle-dispatcher` Lambda, wired to
    the SFN Execution Status Change EventBridge rule (`SUCCEEDED|FAILED|TIMED_OUT|ABORTED`),
    reconciles "zombie RUNNING" records left by hard crashes, delivers the authoritative `TERMINAL`
    event to the caller's sinks, and publishes it to the status topic (retry + DLQ). `TERMINAL` is
    emitted only here, so a normal completion delivers exactly one and the crash path is always
    covered.
  - **STARTED / CHECKPOINT** events are emitted from the orchestrator on the checkpoint cadence.
  - Consumer-facing docs added under `docs.allma.dev/docs/reference/`.

  `@allma/core-cdk` is a patch: it provisions the new topic / dispatcher / DLQ / EventBridge rule and
  bundles the updated `allma-app-logic`, with no change to its published construct API.

- be5a333: feat(executions): live execution progress (current step, checkpoints, % complete)

  Phase 1 of real-time execution status. Adds a read-time progress view for a single flow
  execution and an optional per-step **checkpoint** so flows can report meaningful milestones
  instead of every micro-step.

  - `core-types`: optional `checkpoint` (`{ id, label, order? }`) on `StepInstance`; new
    `FLOW_EXECUTION_PROGRESS` admin route; new `ExecutionProgressResponse` / `ExecutionProgressNode`
    schemas.
  - `core-cdk` (bundles `allma-app-logic`): new `GET /flow-executions/{id}/progress` endpoint that
    computes current step, stage (checkpoint), completed/total steps, a percentage, and a
    waiting-state flag from the execution's step records + flow definition. No new IAM/env — the
    existing execution-monitoring Lambda already reads the config table.
  - `admin-shell`: `useGetExecutionProgress` hook (polls while running, stops on terminal status)
    and an `ExecutionProgressBar` on the execution detail page.

  Backward-compatible: all additions are optional; flows that declare no checkpoints get a
  step-count progress bar. Progress is derived from step records, so it requires execution logging
  to be enabled for the flow. Orchestrator stamping, the sub-flow/branch tree, and client
  notifications follow in later phases.

- ce1e482: feat(executions): execution tree across sub-flows & lag-free progress stamping (phase 2)

  Builds on the Phase 1 single-execution progress view (Pillars B and the authoritative half of A
  from the real-time execution status design).

  - **Orchestrator stamping (Pillar A).** The iterative step processor now stamps the execution's
    `METADATA` record at each step boundary with the current step, completed/total step counts, the
    reached checkpoint, and a percentage — giving the UI/clients a single, lag-free item to poll. A
    new `UPDATE_PROGRESS` logger action performs a guarded, monotonic `UpdateItem`. The Phase 1
    read-time derivation remains as a fallback for executions stamped before this change.
  - **Structured execution-tree linkage (Pillar B).** Sub-flows now record `parentFlowExecutionId`,
    `parentStepInstanceId`, `rootFlowExecutionId`, `depth`, and `executionKind` on their own metadata
    record (sync and async sub-flows; a top-level execution is `ROOT`/depth 0). A new
    `GSI_ByRoot` index returns a whole tree in one query.
  - **Bubble-up roll-up.** On a checkpoint change a sync sub-flow writes a one-line `liveStatus` onto
    the root record so a single GET of the root reflects the deepest active work even while the parent
    is suspended. Async sub-flows are linked but not bubbled into the root headline.
  - **Tree read API.** `GET /flow-executions/{id}/progress?mode=tree|single` — `single` (stamped
    preferred) returns one node; `tree` assembles the nested sub-flow tree with a headline pointing
    at the deepest active leaf.
  - **Admin UI.** The execution progress bar renders the nested sub-flow tree, each node with its own
    bar, current-step line, and waiting state.

  All new fields are optional and backward-compatible: flows adopting nothing keep working, and
  pre-existing executions return a single-node tree. In-memory parallel branches share the parent's
  `flowExecutionId` and remain surfaced via the existing branch-steps view rather than as tree nodes.

## 1.4.0

### Minor Changes

- a7b39cd: `LLM_INVOCATION` model selection now supports Handlebars templating. The `llmProvider`, `modelId`,
  and every `fallbacks[]` entry are rendered against the flow context at runtime (the same context as
  `templateContextMappings`), so flows can centralize/parameterize model choice, e.g.
  `"modelId": "{{config.llmModels.bedrockSonnet}}"`. Plain values without `{{ }}` are unchanged, so
  existing flows are unaffected. Resolved values are validated after rendering: an empty `modelId` or
  an `llmProvider` that does not resolve to a valid provider fails the step with a clear error.

## 1.3.0

### Minor Changes

- 9f5cdad: Add per-step execution statistics. A new Admin Panel **Statistics** view and
  `GET /allma/dashboard/step-stats` admin API report step counts, failures, average duration, and
  LLM token usage broken down by step type, by flow, and over time (per-hour / per-day) for the last
  24 hours and 7 days. Step-execution log records now carry `flowDefinitionId`, `flowDefinitionVersion`
  and (for LLM steps) `inputTokens` / `outputTokens`, and a new `GSI_StepStats_ByTime` index backs the
  on-read aggregation.

## 1.2.0

### Minor Changes

- ac065ee: feat(llm): support image & PDF attachments on `LLM_INVOCATION` steps. Add the resolved media contract (`LlmMediaKind`, `LlmMediaContent`, `media` on `LlmGenerationRequest`) plus supported-MIME constants, and extend the step schema with `mediaAttachments` (static list of S3-pointer / URL / inline-base64 sources) and `mediaAttachmentsPath` (dynamic JSONPath). Media is resolved to base64 at runtime and wired through to the multimodal Gemini and Bedrock Anthropic adapters.

## 1.1.3

### Patch Changes

- 0ce23e0: Integration tests fixes, build fixes

## 1.1.2

### Patch Changes

- 1951c6d: Concurency and logging improvements
- cd2218e: fix: parallel step logging and display improvements
- 9e3d6ee: Context hydration fixes, S3 preview tool
- 6ee1569: Parallel batch processing and input/output of step improvements
- 6ee1569: Sub-Flow execution fixes

## 1.1.1

### Patch Changes

- 4d6f2f4: Email send attachments improvements and cc, bcc added
- 4706c67: Email send has CC and fromName parameters now

## 1.1.0

### Minor Changes

- 96b1d0c: Agents feature is added

### Patch Changes

- af39aab: Small changes across the system to improve stability

## 1.0.17

### Patch Changes

- 131aa94: Small fixes here and there

## 1.0.16

### Patch Changes

- e4301e0: Flow variables functionality has been added
- 7b7f11e: Join data step added to Allma

## 1.0.15

### Patch Changes

- 2e86990: Step creation on UI fixed (no StepDefinition for system steps)

## 1.0.14

### Patch Changes

- 97ea67a: Send email with attachments implemented
- 6f103d7: CDK deployment imports improvements
- 23b6fb6: List files on S3 step added

## 1.0.13

### Patch Changes

- e233841: LLM retry fix, currentItem in PARALLEL fork clean fix

## 1.0.12

### Patch Changes

- 67664df: ExpressionAttributeNames added to DDB steps

## 1.0.11

### Patch Changes

- d643b0c: Orchestrator concurrency added

## 1.0.10

### Patch Changes

- 198a0ee: File download step has been added

## 1.0.9

### Patch Changes

- 664bf52: Email ingress attachment support is added

## 1.0.8

### Patch Changes

- bba0e3e: UI and data templation fixes

## 1.0.7

### Patch Changes

- e0891b0: Dependencies fix. Minor UI and types fixes

## 1.0.6

### Patch Changes

- af014ee: Packages configurations fix for NPM

## 1.0.5

### Patch Changes

- 389235b: Core error reporting improve. Admin UI MCP paths fix

## 1.0.4

### Patch Changes

- 33b6f11: Dependencies and paths updated to fix deployment issues

## 1.0.3

### Patch Changes

- 921cdc7: packages configuration fixed for public use

## 1.0.2

### Patch Changes

- ca55090: Schedule and MCP steps are added. Minor fixes of other parts of the system.

## 1.0.1

### Patch Changes

- 4659536: Initial change
