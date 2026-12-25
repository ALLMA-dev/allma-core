export const SystemModuleIdentifiers = {
    MCP_CALL: 'system/mcp-call',
    API_CALL: 'system/api-call',
    CUSTOM_LAMBDA_INVOKE: 'system/custom-lambda-invoke',
    DDB_QUERY_TO_S3_MANIFEST: 'system/ddb-query-to-s3-manifest',
    DYNAMODB_DATA_LOADER: 'system/dynamodb-data-loader',
    S3_DATA_LOADER: 'system/s3-data-loader',
    S3_LIST_FILES: 'system/s3-list-files',
    SQS_GET_QUEUE_ATTRIBUTES: 'system/sqs-get-queue-attributes',
    SQS_RECEIVE_MESSAGES: 'system/sqs-receive-messages',
    DYNAMODB_QUERY_AND_UPDATE: 'system/dynamodb-query-and-update',
    DYNAMODB_UPDATE_ITEM: 'system/dynamodb-update-item',
    S3_DATA_SAVER: 'system/s3-data-saver',
    SNS_PUBLISH: 'system/sns-publish',
    SQS_SEND: 'system/sqs-send',
    EMAIL_SEND: 'system/email-send',
    START_FLOW_EXECUTION: 'system/start-flow-execution',
    ARRAY_AGGREGATOR: 'system/array-aggregator',
    COMPOSE_OBJECT_FROM_INPUT: 'system/compose-object-from-input',
    DATE_TIME_CALCULATOR: 'system/date-time-calculator',
    FLATTEN_ARRAY: 'system/flatten-array',
    GENERATE_ARRAY: 'system/generate-array',
    LLM_INVOCATION: 'system/llm-invocation',
    NO_OP: 'system/noop',
    PARALLEL_FORK_MANAGER: 'system/parallel-fork-manager',
    POLL_EXTERNAL_API: 'system/poll-external-api',
    START_SUB_FLOW: 'system/start-sub-flow',
    WAIT_FOR_EXTERNAL_EVENT: 'system/wait-for-external-event',
    EMAIL_START_POINT: 'system/email-start-point',
    SCHEDULE_START_POINT: 'system/schedule-start-point',
    FILE_DOWNLOAD: 'system/file-download',
    JOIN_DATA: 'system/join-data',
    GENERATE_UUID: 'system/generate-uuid',
    LIST_APPEND: 'system/list-append',
    COUNTER_INCREMENT: 'system/counter-increment',
} as const;

/**
 * The string-literal union of every built-in system module identifier
 * (e.g. `'system/s3-data-loader'`). Use this instead of a bare `string`
 * when a value is known to be one of the platform's system modules.
 */
export type SystemModuleIdentifier =
  (typeof SystemModuleIdentifiers)[keyof typeof SystemModuleIdentifiers];