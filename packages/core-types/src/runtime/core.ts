import { z } from 'zod';
import { S3PointerSchema, AllmaErrorSchema } from '../common/core.js';
import { SfnActionTypeSchema, ExecutionKindSchema } from '../common/enums.js';
import { NotificationConfigSchema } from '../notifications/execution-events.js';
import { StepInstanceSchema } from '../steps/definitions.js';
import { AggregationConfigSchema, BranchResultSchema, BranchExecutionPayloadSchema, BranchDefinitionSchema } from '../flow/branching.js';

/**
 * Defines a map of overrides for specific step instances within a flow run.
 */
export const FlowStepOverridesSchema = z.record(z.string(), z.record(z.any()));
export type FlowStepOverrides = z.infer<typeof FlowStepOverridesSchema>;

/**
 * Represents the runtime state of a single execution of an Allma flow.
 */
export const FlowRuntimeStateSchema: z.ZodType<any> = z.object({
  flowDefinitionId: z.string().min(1),
  flowDefinitionVersion: z.number().int().positive(),
  flowExecutionId: z.string().uuid(),
  enableExecutionLogs: z.boolean(),
  branchId: z.string().optional(),
  branchExecutionId: z.string().optional(),
  currentStepInstanceId: z.string().min(1).optional(),
  status: z.enum(['INITIALIZING', 'RUNNING', 'COMPLETED', 'FAILED', 'TIMED_OUT', 'CANCELLED']),
  startTime: z.string().datetime(),
  endTime: z.string().datetime().optional(),
  // --- Progress tracking (Pillar A) carried through the orchestration loop so the metadata
  // record can be stamped at each step boundary. Both monotonic / best-effort.
  completedStepCount: z.number().int().min(0).optional(),
  reachedCheckpoint: z.object({
    id: z.string(),
    label: z.string(),
    order: z.number().int().optional(),
  }).optional(),
  // --- Execution-tree linkage (Pillar B) so a sub-flow knows its root and can bubble up.
  rootFlowExecutionId: z.string().uuid().optional(),
  parentFlowExecutionId: z.string().uuid().optional(),
  parentStepInstanceId: z.string().optional(),
  depth: z.number().int().min(0).optional(),
  executionKind: ExecutionKindSchema.optional(),
  // Authenticated caller identity that triggered this execution. Carried through the run so a
  // WAIT_FOR_EXTERNAL_EVENT continuation can be stamped with its owner and only that owner (or a
  // trusted system principal) may resume it.
  ownerPrincipal: z.string().min(1).optional(),
  // Per-trigger notification callback (Pillar C), carried so the orchestrator can emit
  // STARTED/CHECKPOINT events to the caller's sinks without a DynamoDB read on the hot path.
  notificationConfig: NotificationConfigSchema.optional(),
  currentContextData: z.record(z.any()),
  currentContextDataS3Pointer: S3PointerSchema.optional(),
  errorInfo: AllmaErrorSchema.optional(),
  stepRetryAttempts: z.record(z.string(), z.number().int().min(0)).optional().default({}),
  transitionCounts: z.record(z.string(), z.number().int().min(0)).optional().default({}),
  // Transition keys whose GO_TO_STEP limit exit was taken since the last counted transition. A
  // second exit from the same key in that window is a loop that no limit bounds, so it fails.
  limitExitsTaken: z.array(z.string()).optional(),
  executionOverrides: z.object({
    stepOverrides: FlowStepOverridesSchema.optional(),
  }).optional(),
  _internal: z.object({
    loadedFlowDefinitionS3Pointer: S3PointerSchema.optional(),
    lastHeartbeat: z.string().datetime({ precision: 3, offset: true }).optional(),
    currentStepStartTime: z.string().datetime({ precision: 3, offset: true }).optional(),
    currentStepHandlerResult: z.any().optional(),
    stepInstanceConfig: StepInstanceSchema.optional(),
    originalStartInput: z.lazy(() => StartFlowExecutionInputSchema).optional(),
    loggingBootstrapped: z.boolean().optional(),
    // Flags for sandbox execution mode
    sandboxMode: z.boolean().optional().describe("If true, indicates this execution is running in a transient sandbox environment."),
    sandboxDebugLogS3Pointer: S3PointerSchema.optional().describe("Pointer to the full debug log for a sandbox execution step."),
  }).passthrough().optional(),
});
export type FlowRuntimeState = z.infer<typeof FlowRuntimeStateSchema>;

/**
 * Input payload for starting an Allma flow execution.
 */
export const StartFlowExecutionInputSchema = z.object({
  flowDefinitionId: z.string().min(1),
  flowVersion: z.union([z.string(), z.literal('LATEST_PUBLISHED')]).optional().default('LATEST_PUBLISHED'),
  initialContextData: z.record(z.any()).optional().default({}),
  flowExecutionId: z.string().uuid().optional(),
  triggerSource: z.string().optional(),
  enableExecutionLogs: z.boolean().optional(),
  // --- Execution-tree linkage (Pillar B, §6.1) — set when a step launches a sub-flow so the
  // child's metadata record can be stamped with its position in the tree. Omitted for top-level
  // triggers, where initialize-flow defaults to a ROOT node (root === self, depth 0).
  parentFlowExecutionId: z.string().uuid().optional(),
  parentStepInstanceId: z.string().optional(),
  rootFlowExecutionId: z.string().uuid().optional(),
  depth: z.number().int().min(0).optional(),
  executionKind: ExecutionKindSchema.optional(),
  // Authenticated caller identity, set from the trigger auth context and copied onto the runtime
  // state so it can gate resume ownership for any WAIT_FOR_EXTERNAL_EVENT the flow reaches.
  ownerPrincipal: z.string().min(1).optional(),
  // Where to notify the caller about this execution's progress/terminal status (Pillar C, §7.2a).
  notificationConfig: NotificationConfigSchema.optional(),
  executionOverrides: z.object({
    stepOverrides: FlowStepOverridesSchema.optional(),
    startFromState: z.lazy((): typeof FlowRuntimeStateSchema => FlowRuntimeStateSchema).optional(),
    startStepInstanceId: z.string().optional(),
  }).optional(),
});
export type StartFlowExecutionInput = z.infer<typeof StartFlowExecutionInputSchema>;


/**
 * Input to the IterativeStepProcessorLambda.
 */
export const ProcessorInputSchema = z.object({
  runtimeState: FlowRuntimeStateSchema,
  sfnAction: SfnActionTypeSchema.optional(),
  taskToken: z.string().optional(),
  resumePayload: z.any().optional(),
  pollingResult: z.object({ Output: z.any() }).passthrough().optional(),
  syncFlowResult: z.any().optional(),
  /** Set by the orchestrator when a wait, polling or sync sub-flow task fails: the Step Functions catch output. */
  asyncTaskFailure: z.object({ Error: z.string().optional(), Cause: z.string().optional() }).passthrough().optional(),
  parallelAggregateInput: z.object({
      branchOutputs: z.array(BranchResultSchema).optional(),
      /** S3 descriptor when the Distributed Map has a ResultWriter; the inline branch results when it has none. */
      mapResultsDetails: z.union([
          z.object({
              MapRunArn: z.string().optional(),
              ResultWriterDetails: z.object({
                  Bucket: z.string().optional(),
                  Key: z.string().optional(),
              }).passthrough().optional(),
          }).passthrough(),
          z.array(BranchResultSchema),
      ]).optional(),
      aggregationConfig: AggregationConfigSchema.optional(),
      originalStepInstanceId: z.string(),
  }).optional(),
});
export type ProcessorInput = z.infer<typeof ProcessorInputSchema>;

/**
 * Output from the IterativeStepProcessorLambda.
 */
export const ProcessorOutputSchema = z.object({
  runtimeState: FlowRuntimeStateSchema,
  sfnAction: SfnActionTypeSchema,
  pollingTaskInput: z.any().optional(),
  syncFlowExecutionInput: z.any().optional(),
  parallelForkInput: z.object({
      branchesToExecute: z.array(BranchExecutionPayloadSchema),
      aggregationConfig: AggregationConfigSchema.optional(),
      originalStepInstanceId: z.string(),
  }).optional(),
  s3ItemReader: z.object({
    bucket: z.string(),
    key: z.string(),
    parallelBranches: z.array(BranchDefinitionSchema),
    aggregationConfig: AggregationConfigSchema.optional(),
    originalStepInstanceId: z.string(),
  }).optional(),
});
export type ProcessorOutput = z.infer<typeof ProcessorOutputSchema>;

// Interface for Email Attachments (triggered by EMAIL_START_POINT)
export const EmailAttachmentSchema = z.object({
    filename: z.string(),
    contentType: z.string(),
    size: z.number().int(),
    s3Location: z.object({
        bucket: z.string(),
        key: z.string(),
    }),
    contentId: z.string().optional(),
    disposition: z.string().optional(),
});
export type EmailAttachment = z.infer<typeof EmailAttachmentSchema>;