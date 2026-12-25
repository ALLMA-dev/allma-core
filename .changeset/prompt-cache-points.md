---
'@allma/core-types': minor
'@allma/core-cdk': minor
'@allma/admin-shell': minor
---

Add prompt caching to `LLM_INVOCATION`. Put `{{cachePoint}}` in a prompt template at the end of its stable part, and Claude (3.7 and later) and Amazon Nova models on Bedrock cache the text before it. Other models get the same prompt without a marker. Token usage now has `cachedInputTokens` and `cacheWriteInputTokens`, also for the automatic cache of Gemini. The execution log, the step statistics and the admin panel show them. The deployment adds one index, `GSI_StepStats_ByCacheUsage`, to the execution log table. DynamoDB accepts one new index per update, so from `@allma/core-cdk` before 1.3.0, deploy 1.2.0 (if you are below it), then 1.3.0, then this version.
