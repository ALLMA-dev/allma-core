---
'@allma/flow-builder': minor
---

`definePrompt` accepts an optional `isPublished`. With `isPublished: true` the prompt is published on import, so the LLM_INVOCATION step can load it. Without it the export is unchanged and the prompt is imported as a draft.
