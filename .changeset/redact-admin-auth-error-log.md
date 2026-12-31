---
'@allma/core-sdk': patch
---

Stop withAdminAuth from logging the raw API Gateway event on auth and handler errors; log only userId, route, method and the error reason.
