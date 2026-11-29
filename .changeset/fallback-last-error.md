---
'@allma/core-cdk': patch
---

A fallback step can read the failed step's error at `$.lastError` (`errorName`, `errorMessage`, `errorDetails`, `isRetryable`). A flow that already uses a context key named `lastError` has that key overwritten when a fallback fires.
