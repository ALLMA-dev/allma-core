# @allma/core-cdk

## 1.10.0

### Minor Changes

- 178694a: A flow removed from the config bundle (`initialAllmaConfigPath`) is now unpublished on the next `cdk deploy`. It is never deleted, and adding it back publishes it again. Only flows that the same bundle imported before are unpublished: flows made in the Admin Panel or imported by another bundle stay published, and so do flows whose owner is unknown, which are named in the importer log. An empty or failed import unpublishes nothing. The first import after the upgrade only stamps ownership (`configBundleId` on the flow metadata), so it unpublishes nothing. `allma-flows deploy` and `POST /v1/allma/import` do not prune. The Admin Panel lists of flows, prompts and tags now return every page instead of the first 1 MB.

### Patch Changes

- aa2adf5: Parallel fan-outs keep working when the `@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2` feature flag is on. Both Distributed Maps now set `resultWriterV2` next to `resultWriter`, with the same bucket and prefix, so the ResultWriter is rendered for either flag value. The parallel aggregator now aggregates an inline array of branch results like results fetched from S3, and fails the step with a `PermanentStepError` naming `mapResultsDetails` when no branch results exist, instead of returning an empty `aggregatedData`. `ProcessorInput['parallelAggregateInput']['mapResultsDetails']` is widened to the S3 descriptor or an array of `BranchResult`; TypeScript code that reads `.MapRunArn` or `.ResultWriterDetails` from it without narrowing needs an `Array.isArray` check.
- a54b8df: Preserve failed S3 payload reads through input mapping and template rendering so they cannot be mistaken for unset input or literal text.
- 6b331d0: Declare `fast-xml-parser` as a core-cdk dependency so bundled Lambda code can resolve it.
- Updated dependencies [aa2adf5]
- Updated dependencies [178694a]
- Updated dependencies [732e476]
  - @allma/core-types@2.4.0
  - @allma/core-sdk@1.4.4

## 1.9.1

### Patch Changes

- d53ea8b: Remove the reserved S3 pointer keys from the model output of `LLM_INVOCATION` steps.
- 41e9c6f: Update the package author to Nick Kavunenko.
- Updated dependencies [41e9c6f]
  - @allma/core-types@2.3.1
  - @allma/core-sdk@1.4.3

## 1.9.0

### Minor Changes

- 2ee4baf: `LLM_INVOCATION`: function tools and `toolChoice` now work on Amazon Nova and OpenAI GPT-OSS models on Bedrock. Before, these models ignored the tools and returned plain text. For every provider, a tool call is now kept when `jsonOutputMode` is on and the text next to it is not valid JSON, and a content error from an adapter no longer counts against model health.
- a190662: Add two `DATA_TRANSFORMATION` modules. `system/list-append` appends one or more items to an array and creates it when it is unset. `system/counter-increment` adds a step to a number and starts an unset counter from `start`. The flow builder exports them as `listAppend` and `counterIncrement`.
- bbd0696: Add prompt caching to `LLM_INVOCATION`. Put `{{cachePoint}}` in a prompt template at the end of its stable part, and Claude (3.7 and later) and Amazon Nova models on Bedrock cache the text before it. Other models get the same prompt without a marker. Token usage now has `cachedInputTokens` and `cacheWriteInputTokens`, also for the automatic cache of Gemini. The execution log, the step statistics and the admin panel show them. The deployment adds one index, `GSI_StepStats_ByCacheUsage`, to the execution log table. DynamoDB accepts one new index per update, so from `@allma/core-cdk` before 1.3.0, deploy 1.2.0 (if you are below it), then 1.3.0, then this version.
- e502b9d: A flow can declare what happens when a transition limit is reached. Set `onMaxTransitions` on a transition or a step, or `defaultNextOnMaxTransitions` for the default transition, to `GO_TO_STEP`, `END_PATH` or `FAIL`. Without it, the step fails at the limit as before. The flow builder, `eject` and the visual editor support the new fields, and the execution log shows the exit that was taken.

### Patch Changes

- Updated dependencies [a190662]
- Updated dependencies [bbd0696]
- Updated dependencies [e502b9d]
  - @allma/core-types@2.3.0

## 1.8.2

### Patch Changes

- 5e7414b: Update the AWS SDK and LangChain dependencies to their newest minor versions.
- 2d78354: Update `langsmith` to 0.16, the version that `@langchain/core` already needs.
- b1c44c9: A fallback step can read the failed step's error at `$.lastError` (`errorName`, `errorMessage`, `errorDetails`, `isRetryable`). A flow that already uses a context key named `lastError` has that key overwritten when a fallback fires.
- Updated dependencies [5e7414b]
  - @allma/core-sdk@1.4.2

## 1.8.1

### Patch Changes

- 6316cf2: Fix concurrent fork branches losing state. Branches share one flow execution id, so two branches that offloaded at the same step in the same millisecond wrote the same S3 key, and one overwrote the other. Offloaded payload, field, step-record and manifest keys now include a random UUID. Readers follow the stored pointer, so keys written by older versions stay readable.
- Updated dependencies [6316cf2]
  - @allma/core-sdk@1.4.1

## 1.8.0

### Minor Changes

- cd4c369: Harden AdminAuthentication Cognito User Pool defaults (MFA required with TOTP, threat protection enforced, 12-character minimum password length, and active deletion protection) and expose configuration options on `StageConfig.cognito` and `AdminAuthenticationProps`.
- f0f0ffa: Secure the public flow-trigger (`POST /allma/flows/{flowId}/trigger`) and resume (`POST /allma/resume`) routes. Both routes now enforce AWS IAM (SigV4) at the gateway by default; set `adminApi.webhookApiKeySecretArn` to instead accept an `x-api-key` / `Authorization: Bearer` caller secret that the Lambda verifies against Secrets Manager. The authenticated caller identity is carried as `ownerPrincipal` through the flow run and stamped onto `WAIT_FOR_EXTERNAL_EVENT` continuation records, so a resume now atomically verifies the caller owns the waiting run (403 on mismatch, 404 on missing key) before sending `SendTaskSuccess`. The internal system resume from `finalize-flow` authenticates its own call (SigV4 and/or a body HMAC signature).

### Patch Changes

- 67e0d13: A step's `onError.fallbackStepInstanceId` now applies when a synchronous sub-flow fails, when a `PARALLEL_FORK_MANAGER` with `failOnBranchError` has a failed branch, and when a wait or polling step fails or times out. Before, these failures ended the flow FAILED without a FAILED step record and without the fallback. The FAILED record of a sync sub-flow step carries the child's error name, message and execution ARN. A step without `onError` still fails the flow. `ProcessorInput` has a new optional `asyncTaskFailure` field.
- d218641: The importer's FAILED reply now reaches CloudFormation when an import error message contains non-ASCII text.
- db23aac: The config import now re-runs when the importer Lambda code changes, not only when the flow config changes.
- 9f52a6a: Give every Lambda log group in `AllmaStack` a finite CloudWatch retention from `logging.retentionDays.default`, including CDK custom-resource Lambdas. Before, platform Lambda logs never expired. A `retentionDays` value that is not a valid CloudWatch period now rounds up to the next valid period.
- 9c9c7df: LLM_INVOCATION model health now counts only invocation failures; flow configuration errors, permission errors and safety blocks no longer mark a model unhealthy for other flows.
- 962bd19: LLM_INVOCATION: when every model fails, the error message lists each model's failure, primary first. The Gemini adapter now reports the real HTTP status in errorDetails.status. Because the adapter now reads the top-level ApiError status, it also retries a Gemini ApiError with status 429 or 5xx with its own backoff before it moves to the next fallback.
- cd298fc: Add `outputValidation` path type checks (`array`, `object`, `string`, `number`, `boolean`) to `@allma/core-types`, enforce them in `step-executor` to raise `ContentBasedRetryableError`, and document the configuration in `@allma/admin-shell` and docs.
- 8ef5946: Remove dead cdk.json entrypoint from @allma/core-cdk and non-functional deploy:dev script from root package.json
- 78fec7f: Validate the resume payload byte size against `MAX_CONTEXT_DATA_SIZE_BYTES` before consuming the continuation record in `resume-flow`, so an oversized resume request returns `413 PAYLOAD_TOO_LARGE` without deleting the waiting flow's task token.
- Updated dependencies [67e0d13]
- Updated dependencies [d218641]
- Updated dependencies [ad4b8e3]
- Updated dependencies [cd298fc]
- Updated dependencies [f0f0ffa]
  - @allma/core-types@2.2.0
  - @allma/core-sdk@1.4.0

## 1.7.1

### Patch Changes

- 6913539: adm-zip upgraded to 0.6.1, clearing its high-severity advisories.

## 1.7.0

### Minor Changes

- fdaa526: Add a pluggable redactor to the core-sdk logger.

  - `@allma/core-sdk`: new `setLogRedactor(fn)`, `createKeyPatternRedactor({ keys, patterns, replacement? })` and `LogRedactor`. The redactor runs on `details` and `message` at every level. If it throws or returns the wrong type, the line is written with `message` and `details` set to `'[REDACTION_FAILED]'`. The logger also registers a key/pattern redactor from the `LOG_REDACTION_CONFIG` env var when no redactor is registered yet. With no redactor and no env var, output is unchanged. `sendCloudFormationResponse` now logs through the structured logger instead of `console`.
  - `@allma/core-types`: new `LogRedactionConfigSchema` / `LogRedactionConfig` and `ENV_VAR_NAMES.LOG_REDACTION_CONFIG`.
  - `@allma/core-cdk`: new optional `StageConfig.logging.redaction`. The platform Lambdas get it through `LOG_REDACTION_CONFIG`, so platform log lines are redacted too.

  Upgrade note: platform Lambdas no longer write the raw event dumps (iterative step processor `RAW_EVENT`, async-handler context, flow-start SQS body, MCP error body) with `console.log`. They now log at `DEBUG`, so they are hidden at the default `INFO` level. Set `LOG_LEVEL=DEBUG` to see them again.

### Patch Changes

- Updated dependencies [fdaa526]
  - @allma/core-types@2.1.0
  - @allma/core-sdk@1.3.0

## 1.6.0

### Minor Changes

- ed70564: Import (CDK deploy and `POST /v1/allma/import`) now creates a new version of an existing flow or prompt when the imported version number does not exist yet, and publishes it when `isPublished` is true. Previously this failed the import.
- 0c72c5e: **Upgrade note:** webhook signing secrets must now be in the same AWS account and region as the Allma stack and carry the tag `allma-mcp-secret=true`. Tag existing signing secrets before you deploy this version; otherwise webhook signing fails with access denied at runtime.

  The orchestration and lifecycle-dispatcher roles no longer get Secrets Manager access to `arn:aws:secretsmanager:*:*:secret:*`. They get an account/region-scoped ARN with a `secretsmanager:ResourceTag/allma-mcp-secret == 'true'` condition, the same least-privilege pattern the rest of the stack uses.

### Patch Changes

- b6f1ef3: Bedrock adapter now rejects built-in tools (`google_search`, `code_execution`, `web_search`) with an explicit error on every Bedrock model family. Before, Anthropic models got them as broken custom tools, and Amazon and OpenAI models dropped them silently.
- 171e615: Enable stage-conditional pointInTimeRecovery (`isProd`) on `AllmaFlowContinuationStateTable`, matching the other DynamoDB tables in `AllmaDataStores`.
- d953ccf: Import CustomLambdaInvokeStepSchema from @allma/core-types in custom Lambda invoke handler
- 8675c78: Classify DynamoDB ValidationException and non-retryable client errors as PermanentStepError to prevent spurious retries
- 85a6bcd: Make IncomingEmailsBucket removalPolicy stage-conditional (RETAIN in prod, DESTROY elsewhere) and keep autoDeleteObjects non-prod only, aligning with the platform's stateful resource lifecycle pattern.
- eed6cc1: Resolve runtime layer inversion by loading MCP connections in config-loader instead of importing admin service
- d8bbd02: Honour per-step onError.retries in step-executor with configurable count, intervalSeconds, backoffRate, and errorEquals.
- c9c0d0a: Route DynamoDB access in six admin and flow Lambda handlers (dashboard stats, flow control, step management, email ingress, execution-lifecycle dispatcher, resume flow) through service classes instead of per-handler `ddbDocClient` calls. No behaviour change.
- 62c2f20: Support onError.logLevel to surface fallback failures loudly as structured ERROR logs and CloudWatch EMF metrics
- c40490a: Update config injector custom-resource Lambda runtime to Node.js 22 (`NODEJS_22_X`), aligning with all other platform Lambdas.
- Updated dependencies [4b1a147]
- Updated dependencies [3cecdb5]
- Updated dependencies [dddce9f]
- Updated dependencies [5737d49]
- Updated dependencies [62c2f20]
  - @allma/core-sdk@1.2.1
  - @allma/core-types@2.0.0

## 1.5.4

### Patch Changes

- 6e58437: Lower default Gemini safety thresholds to BLOCK_ONLY_HIGH to reduce false-positive blocks on search grounding

## 1.5.3

### Patch Changes

- bd7bfcf: Ensure google_search tool payload is strictly googleSearch: {} for Gemini/Vertex AI

## 1.5.2

### Patch Changes

- 7e8da4b: Fix Gemini search grounding tool payload mapping in app-logic

## 1.5.1

### Patch Changes

- b1b0df5: Fix Gemini google_search tool execution in app-logic and display search grounding metadata in admin UI

## 1.5.0

### Minor Changes

- 6c59a8b: Upgrade repository target to Node 24 and TypeScript 5.7. This bumps the \`@types/node\` definitions and compiler target, which may require consumers to update their build environments to Node 24 and TS 5.7+.

### Patch Changes

- Updated dependencies [6c59a8b]
  - @allma/core-sdk@1.2.0
  - @allma/core-types@1.8.0

## 1.4.2

### Patch Changes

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

- Updated dependencies [062e1ec]
- Updated dependencies [ba438df]
- Updated dependencies [062e1ec]
  - @allma/core-types@1.7.0
  - @allma/core-sdk@1.1.1

## 1.4.1

### Patch Changes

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

- 011c520: Bound the memory of Distributed-Map / parallel aggregation to prevent `Runtime.OutOfMemory` in the
  IterativeStepProcessor during `PARALLEL_AGGREGATE`.

  The aggregator resolved every branch's output with an unbounded `Promise.all`, hydrating all N
  branches' full contexts into memory simultaneously, and only applied the configured
  `aggregationConfig.dataPath` afterwards — so even a `dataPath` couldn't reduce peak memory, because
  the full contexts were already all retained. For a large fan-out (e.g. classifying many items) this
  exhausted the lambda.

  Branch resolution is now concurrency-bounded (`min(maxConcurrency, 20)`, default 10), and the
  `dataPath` extraction is applied _during_ resolution so each branch's full context is released as
  soon as its (small) result is extracted — only the extracted values are retained. Setting a
  `dataPath` on the aggregation now genuinely bounds aggregator memory. Aggregation semantics
  (COLLECT_ARRAY/MERGE_OBJECTS/SUM, `failOnBranchError`, branch-error preservation, S3-pointer
  resolution, output order) are unchanged.

  Note: `COLLECT_ARRAY` with no `dataPath` still collects each branch's whole output — set a `dataPath`
  to collect only the field you need when branch contexts are large.

- Updated dependencies [3209d7e]
  - @allma/core-types@1.6.0

## 1.4.0

### Minor Changes

- 6fcf025: Give the InitializeFlow and FinalizeFlow lambdas dedicated, larger memory allocations to prevent
  `Runtime.OutOfMemory`.

  Both lambdas materialize the entire flow context in memory — Finalize hydrates the (often
  S3-offloaded) context, `JSON.stringify`s it, and re-offloads it; Initialize resolves the initial
  context pointer — yet they ran at the 256 MB `default`, while the `IterativeStepProcessor` that
  builds the very same context runs at 2048 MB. For flows with large contexts (e.g. sub-flows that
  accumulate sizeable `steps_output`), Finalize would OOM at 256 MB when returning.

  Adds `lambdaMemorySizes.initializeFlow` (default 1024 MB) and `lambdaMemorySizes.finalizeFlow`
  (default 2048 MB, matching the step processor) to the stage config, and wires them into the two
  lambdas. Both are overridable per stage. Existing stage configs are unaffected — the new keys are
  deep-merged from the defaults.

### Patch Changes

- 45caad0: Stop FinalizeFlow from materializing the whole flow context in memory when it isn't needed —
  removing the root cause of `Runtime.OutOfMemory` on large (e.g. sub-flow) returns rather than only
  raising the lambda's memory ceiling.

  Previously FinalizeFlow always hydrated the (often S3-offloaded) context, `JSON.stringify`d it, and
  re-offloaded it — even when it only needed to hand back a pointer. It now inspects the incoming
  context without hydrating and takes a fast path: when the context is already offloaded and neither a
  system-level resume nor `onCompletionActions` require it in memory, the existing S3 pointer is passed
  straight through — no download, no re-serialize, no re-offload — so peak memory is independent of
  context size. When resume or completion actions do need the data, it hydrates exactly as before.

  To make that decision cheaply (the resume key lives inside the offloaded blob), context offloading is
  centralized in a new `offloadFlowContextIfLarge` helper that preserves a small set of "sticky"
  top-level markers (currently `_flow_resume_key`) alongside the pointer. This also de-duplicates the
  offload-and-wrap pattern that was copy-pasted across the initializer, step processor, and parallel
  handler. No public API or wire-contract changes.

- 0606e82: Fix `Runtime.OutOfMemory` when returning from a sub-flow whose output mixes inline fields with
  S3-offloaded (`_s3_output_pointer`) values.

  The template renderer used to hydrate the **entire** context on every `render()` call
  (`hydrateInputFromS3Pointers`), so rendering even a one-token template (an ARN, a URL, a flow id)
  pulled every offloaded blob in the context back into Lambda memory at once — undoing the offloading
  the sub-flow performed to stay small. `renderNestedTemplates` amplified this by rendering each field
  of a step's config in parallel, each re-hydrating the whole context concurrently, which is what
  exhausted memory even when the returned `steps_output` looked small.

  `TemplateService.render()` now statically inspects the Handlebars template and hydrates only the S3
  pointers the template actually references, leaving unreferenced offloaded branches as pointers. It
  falls back to full hydration only for constructs whose data dependencies can't be resolved
  statically (block helpers, `../`, `@root`, bare `this`) — so behavior is unchanged for those.

  `@allma/core-sdk` adds an optional `S3HydrationCache` (and `resolveS3PointerCached`) that
  `hydrateInputFromS3Pointers` accepts; a single cache is now shared across all fields of a config so a
  pointer referenced by many fields is downloaded once instead of once per field.

- Updated dependencies [0606e82]
  - @allma/core-sdk@1.1.0

## 1.3.1

### Patch Changes

- da00407: fix(executions): restore the flow-executions list for busy flows.

  `listExecutions` queries `GSI_ByFlow_StartTime` (keyed on `flowDefinitionId` + `startTime`) with a
  `Limit` and a `FilterExpression` on `itemType`. The step-statistics work denormalized
  `flowDefinitionId` onto step-execution records, which — combined with their existing `startTime` —
  pulled every step record into that index. Because DynamoDB applies `Limit` before the filter, busy
  flows returned pages made entirely of (filtered-out) step records, so the API responded with
  `items: []` and those flows' executions disappeared from the admin UI. The service now pages through
  the index, accumulating matching flow-execution records until the requested page is filled or the
  partition is exhausted, and derives the `nextToken` from the last record actually returned.

  The fix lives in `allma-app-logic`, which is private/unpublished but is compiled into
  `@allma/core-cdk`'s shipped `dist-logic/` at build time — so the bump is recorded against
  `@allma/core-cdk`.

## 1.3.0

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

### Patch Changes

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

- Updated dependencies [f4b1483]
- Updated dependencies [009f92a]
- Updated dependencies [be5a333]
- Updated dependencies [ce1e482]
  - @allma/core-types@1.5.0

## 1.2.0

### Minor Changes

- 9f5cdad: Add per-step execution statistics. A new Admin Panel **Statistics** view and
  `GET /allma/dashboard/step-stats` admin API report step counts, failures, average duration, and
  LLM token usage broken down by step type, by flow, and over time (per-hour / per-day) for the last
  24 hours and 7 days. Step-execution log records now carry `flowDefinitionId`, `flowDefinitionVersion`
  and (for LLM steps) `inputTokens` / `outputTokens`, and a new `GSI_StepStats_ByTime` index backs the
  on-read aggregation.

### Patch Changes

- Updated dependencies [9f5cdad]
  - @allma/core-types@1.3.0

## 1.1.8

### Patch Changes

- 0ce23e0: Integration tests fixes, build fixes
- Updated dependencies [0ce23e0]
  - @allma/core-sdk@1.0.11
  - @allma/core-types@1.1.3

## 1.1.7

### Patch Changes

- bc48608: Steps Output and aggregation of branches fixes
- f93581f: Monitoring is added

## 1.1.6

### Patch Changes

- 1951c6d: Concurency and logging improvements
- cd2218e: fix: parallel step logging and display improvements
- 9e3d6ee: Context hydration fixes, S3 preview tool
- 6ee1569: Parallel batch processing and input/output of step improvements
- 4c8ae3f: fix: S3 extraction fix for system calls
- 6ee1569: Sub-Flow execution fixes
- 11a6b2a: Email functionality impromenets, flow validation fixes
- Updated dependencies [1951c6d]
- Updated dependencies [cd2218e]
- Updated dependencies [9e3d6ee]
- Updated dependencies [6ee1569]
- Updated dependencies [4c8ae3f]
- Updated dependencies [6ee1569]
  - @allma/core-types@1.1.2
  - @allma/core-sdk@1.0.10

## 1.1.5

### Patch Changes

- 4d6f2f4: Email send attachments improvements and cc, bcc added
- 4706c67: Email send has CC and fromName parameters now
- Updated dependencies [4d6f2f4]
- Updated dependencies [4706c67]
  - @allma/core-types@1.1.1
  - @allma/core-sdk@1.0.9

## 1.1.4

### Patch Changes

- f12a105: Context of branch execution fixed

## 1.1.3

### Patch Changes

- 16bfcf9: Parallel branch execution fixed (S3)

## 1.1.2

### Patch Changes

- 9e6b2ad: Branches execution from S3 fix

## 1.1.1

### Patch Changes

- ff8e0f2: Minor fixes

## 1.1.0

### Minor Changes

- 96b1d0c: Agents feature is added

### Patch Changes

- af39aab: Small changes across the system to improve stability
- Updated dependencies [96b1d0c]
- Updated dependencies [af39aab]
  - @allma/core-types@1.1.0

## 1.0.33

### Patch Changes

- 62f37d3: Email trigger manager improved to notify on conflicting email

## 1.0.32

### Patch Changes

- 70e7b0c: Flow cloning fixed (flowVariables copied now)

## 1.0.31

### Patch Changes

- 86b36ab: binary files processing fix

## 1.0.30

### Patch Changes

- 690adc2: Templating fixes
- Updated dependencies [690adc2]
  - @allma/core-sdk@1.0.7

## 1.0.29

### Patch Changes

- e9b272a: Fix CDK deployment for prod
- 131aa94: Small fixes here and there
- 7e155b6: fix: update execution logic to offload big payloads to S3
- Updated dependencies [131aa94]
- Updated dependencies [7e155b6]
  - @allma/core-types@1.0.17
  - @allma/core-sdk@1.0.6

## 1.0.28

### Patch Changes

- 7dd4f00: Fixes in Importer, UI, schedule service

## 1.0.27

### Patch Changes

- e4301e0: Flow variables functionality has been added
- 7b7f11e: Join data step added to Allma
- Updated dependencies [e4301e0]
- Updated dependencies [7b7f11e]
  - @allma/core-types@1.0.16

## 1.0.26

### Patch Changes

- 2e86990: Step creation on UI fixed (no StepDefinition for system steps)
- Updated dependencies [2e86990]
  - @allma/core-types@1.0.15

## 1.0.25

### Patch Changes

- f8c4d05: Send email output contains rendered values now
- 97ea67a: Send email with attachments implemented
- 6f103d7: CDK deployment imports improvements
- 23b6fb6: List files on S3 step added
- Updated dependencies [97ea67a]
- Updated dependencies [6f103d7]
- Updated dependencies [23b6fb6]
  - @allma/core-types@1.0.14

## 1.0.24

### Patch Changes

- a2f6fed: Import via CDK permissions fix

## 1.0.23

### Patch Changes

- a0f0d9b: Conditions util improvement. Step execution error handling updated

## 1.0.22

### Patch Changes

- e233841: LLM retry fix, currentItem in PARALLEL fork clean fix
- Updated dependencies [e233841]
  - @allma/core-types@1.0.13

## 1.0.21

### Patch Changes

- 67664df: ExpressionAttributeNames added to DDB steps
- Updated dependencies [67664df]
  - @allma/core-types@1.0.12

## 1.0.20

### Patch Changes

- e2bb9b1: Email ingress more sender fields
- d643b0c: Orchestrator concurrency added
- Updated dependencies [d643b0c]
  - @allma/core-types@1.0.11

## 1.0.19

### Patch Changes

- 77d9180: S3 resolver improvements
- Updated dependencies [77d9180]
  - @allma/core-sdk@1.0.5

## 1.0.18

### Patch Changes

- 198a0ee: File download step has been added
- Updated dependencies [198a0ee]
  - @allma/core-types@1.0.10

## 1.0.17

### Patch Changes

- 664bf52: Email ingress attachment support is added
- Updated dependencies [664bf52]
  - @allma/core-types@1.0.9
  - @allma/core-sdk@1.0.4

## 1.0.16

### Patch Changes

- 60e46cc: Admin UI start step fix. Admin API custom domain setup fix

## 1.0.15

### Patch Changes

- 65b1d0e: Email parsing fixed

## 1.0.14

### Patch Changes

- bba0e3e: UI and data templation fixes
- Updated dependencies [bba0e3e]
  - @allma/core-types@1.0.8

## 1.0.13

### Patch Changes

- e0891b0: Dependencies fix. Minor UI and types fixes
- dab7d32: CDK updated to expose Orchestrator ARN
- Updated dependencies [e0891b0]
  - @allma/core-types@1.0.7

## 1.0.12

### Patch Changes

- 950a3ba: Dependencies fix

## 1.0.11

### Patch Changes

- 5ebad0f: Dependencies fixes

## 1.0.10

### Patch Changes

- acc7a27: Remote build fix. Minor fixes

## 1.0.9

### Patch Changes

- af014ee: Packages configurations fix for NPM
- Updated dependencies [af014ee]
  - @allma/core-types@1.0.6

## 1.0.8

### Patch Changes

- e753c0e: Lambdas deploy fix. Flows import with CDK update

## 1.0.7

### Patch Changes

- 63fc2b8: paths fix in CDK

## 1.0.6

### Patch Changes

- 10aeb8e: tsconfig fixes

## 1.0.5

### Patch Changes

- 33b6f11: Dependencies and paths updated to fix deployment issues
- Updated dependencies [33b6f11]
  - @allma/core-types@1.0.4

## 1.0.4

### Patch Changes

- 52ae1c2: code-logic build fix for CDK

## 1.0.3

### Patch Changes

- 921cdc7: packages configuration fixed for public use
- Updated dependencies [921cdc7]
  - @allma/core-types@1.0.3

## 1.0.2

### Patch Changes

- ca55090: Schedule and MCP steps are added. Minor fixes of other parts of the system.
- Updated dependencies [ca55090]
  - @allma/core-types@1.0.2

## 1.0.1

### Patch Changes

- 4659536: Initial change
- Updated dependencies [4659536]
  - @allma/core-types@1.0.1
