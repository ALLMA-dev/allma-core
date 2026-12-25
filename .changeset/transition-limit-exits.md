---
"@allma/core-types": minor
"@allma/core-cdk": minor
"@allma/flow-builder": minor
"@allma/admin-shell": minor
---

A flow can declare what happens when a transition limit is reached. Set `onMaxTransitions` on a transition or a step, or `defaultNextOnMaxTransitions` for the default transition, to `GO_TO_STEP`, `END_PATH` or `FAIL`. Without it, the step fails at the limit as before. The flow builder, `eject` and the visual editor support the new fields, and the execution log shows the exit that was taken.
