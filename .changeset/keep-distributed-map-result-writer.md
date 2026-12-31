---
'@allma/core-cdk': patch
'@allma/core-types': patch
---

Parallel fan-outs keep working when the `@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2` feature flag is on. Both Distributed Maps now set `resultWriterV2` next to `resultWriter`, with the same bucket and prefix, so the ResultWriter is rendered for either flag value. The parallel aggregator now aggregates an inline array of branch results like results fetched from S3, and fails the step with a `PermanentStepError` naming `mapResultsDetails` when no branch results exist, instead of returning an empty `aggregatedData`. `ProcessorInput['parallelAggregateInput']['mapResultsDetails']` is widened to the S3 descriptor or an array of `BranchResult`; TypeScript code that reads `.MapRunArn` or `.ResultWriterDetails` from it without narrowing needs an `Array.isArray` check.
