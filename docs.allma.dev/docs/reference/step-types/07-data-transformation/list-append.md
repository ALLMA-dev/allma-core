---
title: list-append
---

# `system/list-append`

### Purpose

A data transformation module that appends one or more items to an array. It creates the array when the target is not set. Use it to build a list across steps or loop iterations, because an output mapping replaces a value and does not add to it.

---

### Configuration Parameters

Provide the parameters through `customConfig`, `literals` or `inputMappings`. Values from `inputMappings` and `literals` take precedence over `customConfig`.

| Parameter   | Type     | Required | Description |
| ----------- | -------- | :------: | ----------- |
| `list`      | `array`  |    No    | The array to append to. If it is not set or is `null`, the module starts a new array. |
| `item`      | `any`    |   Yes*   | One item to append. An array is appended as one element. `null` is a value and is appended. |
| `items`     | `array`  |   Yes*   | Several items to append, in order. An empty array appends nothing. |
| `maxLength` | `number` |    No    | A positive integer. The result keeps only the newest `maxLength` entries. Without it, the list has no limit. |

*Provide exactly one of `item` or `items`.

---

### Input & Output

| `list` resolves to                    | Result |
| ------------------------------------- | ------ |
| an array                              | A new array: the existing elements, then the appended items. The source array does not change. |
| not set, or `null`                    | An array that contains only the appended items. |
| a string, number, boolean or object   | The step fails with a `PermanentStepError`. |

The step also fails when both `item` and `items` are present, when neither is, or when an entry of `items` does not resolve.

Supply a path for `item` through `inputMappings`. There, a path that does not resolve counts as absent, so the step fails. In `customConfig`, an ambiguous non-S3 path error, such as `$.replies[$.current]` with `$.current` not set, stays as text, and the module appends that text. A failed read of an S3 payload referenced by a path propagates as a transient error; it is never treated as literal text.

The flow builder validates `customConfig` at build time. With `listAppend(...)`, put `item` or `items` in `customConfig`, or the build fails.

#### Output Schema

```json
{
  "result": [ ... ]
}
```

---

### Full JSON Example

This step adds the latest reply to a history and keeps the 20 newest entries. The first run creates the list.

```json
"remember_reply": {
  "stepInstanceId": "remember_reply",
  "displayName": "Remember Reply",
  "stepType": "DATA_TRANSFORMATION",
  "moduleIdentifier": "system/list-append",
  "customConfig": {
    "maxLength": 20
  },
  "inputMappings": {
    "list": "$.flow_variables.history",
    "item": "$.steps_output.get_reply"
  },
  "outputMappings": {
    "$.flow_variables.history": "$.result"
  },
  "defaultNextStepInstanceId": "next_turn"
}
```
