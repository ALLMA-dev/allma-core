---
title: counter-increment
---

# `system/counter-increment`

### Purpose

A data transformation module that adds a step to a number. Use it to advance a cursor, an attempt count or a running total.

---

### Configuration Parameters

Provide the parameters through `customConfig`, `literals` or `inputMappings`. Values from `inputMappings` and `literals` take precedence over `customConfig`.

| Parameter | Type     | Required | Default | Description |
| --------- | -------- | :------: | :-----: | ----------- |
| `value`   | `number` |    No    |    -    | The current value of the counter. A numeric string is converted to a number. |
| `by`      | `number` |    No    |   `1`   | The amount to add. Use a negative number to count down. A numeric string is not accepted. |
| `start`   | `number` |    No    |   `0`   | The value that an unset counter is assumed to hold. A numeric string is not accepted. |

A `{{...}}` template always gives a string. Use a JSONPath such as `$.flow_variables.step_size` to supply `by` or `start` from the context.

---

### Input & Output

| `value` resolves to                                  | Result |
| ---------------------------------------------------- | ------ |
| a number                                             | `value + by` |
| not set, `null`, or a blank string                   | `start + by`. With the defaults, the first result is `1`. |
| a numeric string, such as `"3"`                      | The number `+ by` |
| anything else, such as `"abc"`, `true`, `[]` or `{}` | The step fails with a `PermanentStepError`. |

#### Output Schema

```json
{
  "result": 6
}
```

---

### Full JSON Example

This step advances a page number. The first run gives `1`.

```json
"advance_page": {
  "stepInstanceId": "advance_page",
  "displayName": "Advance Page",
  "stepType": "DATA_TRANSFORMATION",
  "moduleIdentifier": "system/counter-increment",
  "inputMappings": {
    "value": "$.flow_variables.page"
  },
  "outputMappings": {
    "$.flow_variables.page": "$.result"
  },
  "defaultNextStepInstanceId": "get_page"
}
```
