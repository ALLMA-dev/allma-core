---
"@allma/core-cdk": minor
---

`LLM_INVOCATION`: function tools and `toolChoice` now work on Amazon Nova and OpenAI GPT-OSS models on Bedrock. Before, these models ignored the tools and returned plain text. For every provider, a tool call is now kept when `jsonOutputMode` is on and the text next to it is not valid JSON, and a content error from an adapter no longer counts against model health.
