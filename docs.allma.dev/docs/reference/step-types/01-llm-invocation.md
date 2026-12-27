---
title: LLM Invocation
sidebar_position: 1
---

# `LLM_INVOCATION`

### Purpose

Invokes a Large Language Model (LLM) to generate text, classify content, or produce structured JSON based on a dynamic prompt. This is the core step for integrating AI into any workflow.

It also supports **multimodal (vision) input**: you can attach images and PDFs to the prompt for vision-capable models (`GEMINI` and `AWS_BEDROCK` Anthropic Claude). See [Media Attachments](#media-attachments-vision) below.

---

### Configuration Parameters

| Parameter                   | Type                               | Required | Description                                                                                                                                                                                          |
| --------------------------- | ---------------------------------- | :------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llmProvider`               | `string`                           |   Yes    | The AI provider to use, such as `AWS_BEDROCK` or `GEMINI`. Supports **Handlebars templating** — see [Templated Model Selection](#templated-model-selection).                                          |
| `modelId`                   | `string`                           |   Yes    | The specific model identifier from the chosen provider (e.g., `anthropic.claude-3-sonnet-20240229-v1:0` for Bedrock, or `gemini-1.5-pro-latest` for Gemini). Supports **Handlebars templating** — see [Templated Model Selection](#templated-model-selection). |
| `fallbacks`                 | `{ llmProvider, modelId, inferenceParameters?, customConfig? }[]` |    No    | An ordered list of fallback models to try if the primary model fails. Each entry's `llmProvider` and `modelId` also support **Handlebars templating** — see [Templated Model Selection](#templated-model-selection). |
| `promptTemplateId`          | `string`                           |   Yes    | The ID of a versioned, reusable Prompt Template to use for this invocation. The flow will automatically load the latest **published** version of this template. Put `{{cachePoint}}` in the template to cache its stable part — see [Prompt Caching](#prompt-caching). |
| `inferenceParameters`       | `object`                           |    No    | Controls the generation behavior of the LLM. Includes `temperature`, `maxOutputTokens`, `topP`, `topK`, and `seed`.                                                                                    |
| `templateContextMappings`   | `object`                           |    No    | Builds dynamic variables for your prompt template by collecting and formatting data from the Flow Context. Each key becomes a variable name (e.g., `chat_history`) available in your prompt.            |
| `mediaAttachments`          | `{ s3Pointer \| url \| base64, mimeType? }[]` |    No    | A **static** list of images/PDFs to send to vision-capable models. Each item has **exactly one** source — `s3Pointer` (`{ bucket, key }`), `url` (public http(s)), or `base64` (inline data) — plus an optional `mimeType`. See [Media Attachments](#media-attachments-vision). |
| `mediaAttachmentsPath`      | `string` (JSONPath)                |    No    | A **dynamic** JSONPath pointing to an array of media attachment objects in the flow context (e.g., `$.steps_output.fetch_images.files`). Mutually exclusive with `mediaAttachments`. |
| `tools`                     | `object[]`                         |    No    | A list of built-in tool configurations (`google_search`, `code_execution`, `web_search`) or custom function declarations. See [Tools, Search Grounding & Function Calling](#tools-grounding-and-function-calling). |
| `toolsPath`                 | `string` (JSONPath)                |    No    | A dynamic JSONPath pointing to an array of tool declarations in the context. |
| `toolChoice`                | `string \| object`                 |    No    | Tool selection strategy (`auto`, `none`, `required`, or `{ type: "function", name: "func_name" }`). |
| `customConfig.jsonOutputMode` | `boolean`                          |    No    | Set to `true` to instruct the LLM to return valid JSON. The step will automatically parse the response. If parsing fails, it can trigger the `retryOnContentError` policy.                            |
| `customConfig.anthropic_version`| `string`                           |    No    | (Bedrock/Anthropic only) Specify a different Anthropic version string, e.g., `bedrock-2023-05-31`.                                                                                                   |
| `securityValidatorConfig`   | `object`                           |    No    | An integrated check to prevent prompt leaking or harmful content. Can check for `forbiddenStrings`.                                                                                                  |
| `outputValidation`          | `object`                           |    No    | Validates the structure and runtime types of the LLM's JSON output. `requiredFields` accepts JSONPath strings or `{ path, type: "array" \| "object" \| "string" \| "number" \| "boolean" }` entries; `typeChecks` accepts `{ path, type }[]`. If a path is missing, null/undefined, or has the wrong type, it triggers `retryOnContentError`. |

#### Fallbacks and Model Health

A model that fails repeatedly with invocation errors (throttling, 5xx responses, timeouts) is skipped for a few minutes by every flow that runs in the same warm Lambda instance, and the step moves straight to its next fallback. Configuration errors (for example a built-in tool declared on `AWS_BEDROCK`, or an unsupported Bedrock model provider), permission errors and safety blocks still fail the attempt and move to the next fallback, but they do not count toward the model's health, so one misconfigured flow cannot take a model out of service for other flows. An unusable model answer (invalid JSON, or a missing required tool call) also does not count. If every model fails, the step fails with the last model's error type, and its message lists every model's failure in order, primary first, with the provider, model ID, HTTP status when known, and error message. Configuration and permission errors are permanent, so `onError.retries` does not retry them.

---

### Templated Model Selection \{#templated-model-selection}

The model-selection fields — `llmProvider`, `modelId`, and every entry inside `fallbacks[]` — are rendered as **Handlebars templates** against the flow context at runtime, just like `inputMappings`, `customConfig`, and the prompt body. This lets a flow centralize and parameterize model choice instead of hardcoding model IDs in every step.

```json
{
  "stepType": "LLM_INVOCATION",
  "llmProvider": "{{config.providers.primary}}",
  "modelId": "{{config.llmModels.bedrockSonnet}}",
  "fallbacks": [
    {
      "llmProvider": "{{config.providers.fallback}}",
      "modelId": "{{config.llmModels.bedrockHaiku}}"
    }
  ]
}
```

The templates are resolved against the same context available to `templateContextMappings`, so `config.*`, `flow_variables.*`, `steps_output.*`, and `initialContextData.*` are all in scope.

**Notes & guarantees:**

- **Backward compatible.** Plain values without `{{ }}` (e.g. `"AWS_BEDROCK"`, `"gemini-1.5-pro-latest"`) pass through unchanged, so existing flows are unaffected.
- **Validated after rendering.** A `modelId` that resolves to an empty/undefined value, or an `llmProvider` that does not resolve to a valid provider (`GEMINI`, `ANTHROPIC`, `OPENAI`, `AWS_BEDROCK`, `CUSTOM_LAMBDA`), fails the step with a clear error instead of silently calling the provider with a bad selection.

---

### Input & Output

#### Input Mappings

The `LLM_INVOCATION` step primarily gets its dynamic data via `templateContextMappings`. However, `inputMappings` can be used to pass simple variables directly to the prompt template.

**Example:**
If your prompt is `Analyze this text: {{user_text}}`, you can map data to it like this:

```json
"inputMappings": {
  "user_text": "$.initialContextData.query"
}
```

#### Output Schema

If `jsonOutputMode` is `false` (default), the output is:
```json
{
  "llm_response": "The generated text from the model.",
  "_meta": { ... }
}
```

If `jsonOutputMode` is `true`, the output is the parsed JSON object from the model, plus the `_meta` block:
```json
{
  "parsed_field_1": "value1",
  "parsed_field_2": true,
  "_meta": {
    "tokenUsage": { "inputTokens": 120, "outputTokens": 45 },
    "llmInvocationParameters": { ... },
    "llmPrompt": "The full, rendered prompt sent to the model.",
    "llmRawResponse": "The raw string response from the model."
  }
}
```

The step removes `_s3_output_pointer` and `_s3_context_pointer` from the model answer and from tool-call arguments, at any depth. Only the platform creates these pointers.

**Output Mapping Example:**

```json
"outputMappings": {
  "$.steps_output.summary_result": "$",
  "$.flow_variables.summary_text": "$.llm_response"
}
```

`tokenUsage` also has `cachedInputTokens` and `cacheWriteInputTokens` when the provider reports them. See [Prompt Caching](#prompt-caching).

---

### Prompt Caching \{#prompt-caching}

Providers charge less for input tokens that they read from a cache. Put `{{cachePoint}}` in the prompt template at the end of the part that stays the same between calls:

```handlebars
You classify support tickets. Use these rules:
{{rules}}
{{cachePoint}}
Ticket: {{ticket_text}}
```

The provider caches everything **before** the cache point, so put stable text first and changing data last. Tool declarations and media attachments come before the prompt text. If they change, the cache does not match. A cache point needs prompt text before it: to cache media, put some stable text before the cache point. A template without `{{cachePoint}}` sends the same request as before.

| Provider and model | What `{{cachePoint}}` does | Minimum tokens before the cache point |
| ------------------ | -------------------------- | ------------------------------------- |
| `AWS_BEDROCK`, Claude 3.7 and later | Sends `cache_control` | 512 to 4,096, by model |
| `AWS_BEDROCK`, Amazon Nova Micro, Lite, Pro and Nova 2 Lite | Sends `cachePoint` | About 1,000 (Nova caches 20,000 tokens at most) |
| `AWS_BEDROCK`, all other models | Nothing. The model gets the full prompt without a marker. | — |
| `GEMINI` | Nothing. Gemini 2.5 and later cache repeated prefixes automatically, so the stable-first order still helps. | 2,048 to 4,096, by model |

See the [Amazon Bedrock prompt caching page](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html) for the current minimum of each model.

- **Short prefixes are not cached.** The call still succeeds, and the cache counts are `0` or absent.
- **Four cache points at most.** Later ones are ignored, and their text is still sent.
- **The cache expires after about 5 minutes without use.** A write to the cache can cost more than normal input, so cache only prompts that repeat within that time.
- **A template variable named `cachePoint` wins.** If the template context has this key, `{{cachePoint}}` prints its value and sets no cache point.
- **`{{cachePoint}}` works only in the prompt template of this step.** In other templates it prints nothing.

#### Token counts

| Field | Meaning |
| ----- | ------- |
| `cachedInputTokens` | Input tokens read from the cache. |
| `cacheWriteInputTokens` | Input tokens written to the cache. Gemini does not report this count. |

:::warning `inputTokens` differs by provider
On `AWS_BEDROCK`, `inputTokens` **excludes** cached tokens. The total input is `inputTokens + cachedInputTokens + cacheWriteInputTokens`. On `GEMINI`, `inputTokens` is the total and already **includes** `cachedInputTokens`.
:::

The execution log and the [step statistics](../admin-api/step-statistics-api.md) show the cache counts apart from the input and output tokens.

---

### Media Attachments (Vision) \{#media-attachments-vision}

Attach images and PDFs so a vision-capable model can "see" them alongside your text prompt. This is supported for **`GEMINI`** models and **`AWS_BEDROCK`** Anthropic Claude models. For any other provider/model the media is ignored and the prompt is sent as text only.

**Supported media types:** `image/jpeg`, `image/png`, `image/gif`, `image/webp`, and `application/pdf`.

Each attachment specifies **exactly one** source:

| Source       | Shape                          | Behavior                                                                                                  |
| ------------ | ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `s3Pointer`  | `{ bucket, key }`              | Fetched from S3 and base64-encoded at runtime. `mimeType` is inferred from the object's `ContentType` (or key extension) when omitted. |
| `url`        | `string` (public http(s) URL)  | Fetched and base64-encoded at runtime. `mimeType` is inferred from the response `Content-Type` when omitted. |
| `base64`     | `string` (inline base64 data)  | Used as-is. **`mimeType` is required** for this source.                                                   |

:::warning Media attachments are mutually exclusive
Set **either** `mediaAttachments` (static list) **or** `mediaAttachmentsPath` (dynamic JSONPath) — not both. When `mediaAttachmentsPath` resolves to `undefined`, the step runs with no media; if it resolves to a non-array or malformed objects, the step fails with a permanent error. An unsupported `mimeType` also fails permanently.
:::

The same resolved media is sent to the primary model **and** every configured fallback. Media is resolved inside the step (never stored in the execution state), and the raw base64 is **excluded** from the `_meta.llmInvocationParameters` trace — only a summary (`{ count, mimeTypes }`) is logged.

**Example (static list with all three source types):**

```json
"mediaAttachments": [
  { "s3Pointer": { "bucket": "my-bucket", "key": "uploads/invoice.pdf" } },
  { "url": "https://example.com/diagram.png" },
  { "base64": "iVBORw0KGgo...", "mimeType": "image/png" }
]
```

**Example (dynamic list from context):**

```json
"mediaAttachmentsPath": "$.steps_output.fetch_images.files"
```

The data at that path must be an array of media attachment objects, e.g. `[{ "s3Pointer": { "bucket": "b", "key": "k.jpg" } }]`.

---

### Tools, Search Grounding & Function Calling \{#tools-grounding-and-function-calling\}

The `LLM_INVOCATION` step supports both provider-native built-in tools (such as live search grounding and code execution) and custom function calling declarations.

#### Built-in Tools & Search Grounding

Built-in tools are executed natively server-side by the provider during generation:

- **`google_search`**: (Gemini) Performs live Google Search grounding.
- **`code_execution`**: (Gemini) Executes generated Python code in a sandboxed environment during generation.
- **`web_search`**: Provider-managed web search. No provider currently wired into Allma supports it.

:::warning Built-in tools on AWS Bedrock
`AWS_BEDROCK` supports only `function` tools. Declaring any built-in tool on a Bedrock model fails the model call with an explicit error naming the tool type. Nothing is sent to the model.
:::

When search grounding is active, search citations, queries, and metadata are returned in `_meta.groundingMetadata`.

:::info Google Search & JSON Output Mode Conflict Guard
The Gemini API does not allow combining `google_search` grounding with structured JSON output mode (`responseMimeType: "application/json"`). When `google_search` is configured alongside `jsonOutputMode: true`, Allma automatically omits the `responseMimeType` parameter during the Gemini API call to prevent runtime API errors.
:::

#### Custom Function Calling

For custom function calling, declare tools using `type: "function"` along with a `name`, `description`, and JSON schema `parameters`:

```json
{
  "type": "function",
  "name": "get_weather",
  "description": "Get current weather for a location",
  "parameters": {
    "type": "object",
    "properties": {
      "location": { "type": "string", "description": "City and state, e.g. San Francisco, CA" }
    },
    "required": ["location"]
  }
}
```

When the model decides to call one or more functions, the requested tool calls are returned in `outputData.tool_calls` as well as `_meta.toolCalls`:

```json
{
  "tool_calls": [
    {
      "id": "call_123",
      "name": "get_weather",
      "args": { "location": "San Francisco, CA" }
    }
  ],
  "_meta": {
    "toolCalls": [
      {
        "id": "call_123",
        "name": "get_weather",
        "args": { "location": "San Francisco, CA" }
      }
    ]
  }
}
```

#### Dynamic Tool Resolution & Tool Choice

- **Static vs Dynamic Tools:** You can pass a static array of tool declarations via `tools` or point to a dynamic array in the flow context using `toolsPath` (e.g. `$.steps_output.get_tools.list`). Note that `tools` and `toolsPath` are mutually exclusive.
- **Tool Choice:** Use `toolChoice` to control selection behavior:
  - `"auto"` (default): Model decides whether to invoke tools.
  - `"none"`: Disables tool calling even if tools are provided.
  - `"required"`: Forces the model to call at least one tool.
  - `{ "type": "function", "name": "func_name" }`: Forces invocation of a specific function.

**Tool choice on AWS Bedrock.** Function tools work on every supported Bedrock family, and `tool_calls` has the same shape for all of them. Two families do not support every `toolChoice` value natively:

| Model family | `auto` | `none` | `required` and a named function |
| ------------ | ------ | ------ | ------------------------------ |
| Anthropic Claude | Native | Native | Native |
| Amazon Nova | Native | The tools are not sent, because Nova has no `none` value | Native |
| OpenAI GPT-OSS | Native | The tools are not sent, because the model can ignore `none` | Bedrock does not enforce the value. Allma also instructs the model to call the tool, and sends only the named tool when you name one. If the model still calls no tool, the model call fails with a content error. |

The step moves to its next fallback after a content error. If the last model also fails with a content error, `onError.retryOnContentError` applies. Invalid JSON in the arguments of a GPT-OSS tool call causes the same error.

At the top level of a tool schema, Amazon Nova supports only `type` (which must be `object`), `properties` and `required`. Allma removes `$schema` and `additionalProperties` there. It sends other keywords, such as `$defs`, unchanged, and Nova can reject them.

A model can return reasoning text next to a tool call. If `jsonOutputMode` is on, the step still parses that text as JSON, and repairs it when possible. If the parse fails, the step returns the text in `llm_response`. The tool calls are kept in both cases, so read `tool_calls` and do not depend on the parsed text.

#### Examples

**Static Tools Example (`google_search`):**

```json
{
  "stepType": "LLM_INVOCATION",
  "llmProvider": "GEMINI",
  "modelId": "gemini-1.5-pro-latest",
  "promptTemplateId": "current-events-summary",
  "tools": [
    { "type": "google_search" }
  ],
  "toolChoice": "auto"
}
```

**Dynamic Tools Example (`toolsPath`):**

```json
{
  "stepType": "LLM_INVOCATION",
  "llmProvider": "AWS_BEDROCK",
  "modelId": "anthropic.claude-3-sonnet-20240229-v1:0",
  "promptTemplateId": "dynamic-agent-step",
  "toolsPath": "$.steps_output.fetch_system_tools.availableTools",
  "toolChoice": "auto"
}
```

---

### Full JSON Example

This example defines a step that uses Bedrock Claude Sonnet to analyze an email and extract structured data as JSON. It includes retries for content errors and validation to ensure the output contains an `urgency` field.

```json
"generate_summary": {
  "stepInstanceId": "generate_summary",
  "displayName": "Generate Email Summary",
  "stepType": "LLM_INVOCATION",
  "llmProvider": "AWS_BEDROCK",
  "modelId": "anthropic.claude-3-sonnet-20240229-v1:0",
  "promptTemplateId": "email-summarizer-v1",
  "customConfig": {
    "jsonOutputMode": true
  },
  "outputValidation": {
    "requiredFields": [
      "$.urgency",
      { "path": "$.items", "type": "array" }
    ]
  },
  "templateContextMappings": {
    "email_body": {
      "sourceJsonPath": "$.steps_output.parse_email.body"
    }
  },
  "outputMappings": {
    "$.steps_output.summary_data": "$"
  },
  "onError": {
    "retryOnContentError": {
      "count": 2
    },
    "fallbackStepInstanceId": "handle_summary_failure"
  },
  "defaultNextStepInstanceId": "save_summary_to_db"
}
```