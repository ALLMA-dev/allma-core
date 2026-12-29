---
'@allma/flow-builder': patch
---

`allma-flows eject` now keeps `customConfig` and `moduleIdentifier` on typed steps, so an ejected flow builds back to the same JSON. Eject now stops with an error that names the step and the field when the builder cannot express a field. This includes `fill` (the Visual Editor node colour) and `outputValidation`, which eject dropped silently on module steps before.
