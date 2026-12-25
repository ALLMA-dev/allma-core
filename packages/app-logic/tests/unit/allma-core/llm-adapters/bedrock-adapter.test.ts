import { describe, it, expect, beforeEach } from 'vitest';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { ContentBasedRetryableError, LLMProviderType, LlmBuiltInToolType, LlmMediaKind, PermanentStepError, TransientStepError, type LlmGenerationRequest } from '@allma/core-types';
import { mockClient, resetAwsClientMocks } from '../../_helpers/aws-mock.js';
import { BedrockAdapter } from '../../../../src/allma-core/llm-adapters/bedrock-adapter.js';

const bedrockMock = mockClient(BedrockRuntimeClient);
const encode = (obj: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(obj));

const makeRequest = (overrides: Partial<LlmGenerationRequest> = {}): LlmGenerationRequest =>
  ({
    provider: LLMProviderType.AWS_BEDROCK,
    modelId: 'anthropic.claude-3-sonnet-20240229-v1:0',
    prompt: 'Hello',
    correlationId: 'corr-1',
    ...overrides,
  }) as LlmGenerationRequest;

const lastSentBody = (): Record<string, unknown> =>
  JSON.parse(bedrockMock.commandCalls(InvokeModelCommand)[0].args[0].input.body as string);

describe('BedrockAdapter.generateContent', () => {
  const adapter = new BedrockAdapter();
  beforeEach(() => resetAwsClientMocks(bedrockMock));

  it('builds an Anthropic payload and parses the Anthropic response shape', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({ content: [{ text: 'hi there' }], usage: { input_tokens: 11, output_tokens: 4 } }),
    });

    const result = await adapter.generateContent(makeRequest());

    expect(result).toMatchObject({
      success: true,
      provider: LLMProviderType.AWS_BEDROCK,
      responseText: 'hi there',
      tokenUsage: { inputTokens: 11, outputTokens: 4 },
    });
    const body = lastSentBody();
    expect(body.anthropic_version).toBeDefined();
    expect(body.messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  it('keeps content as a plain string when no media is attached', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: encode({ content: [{ text: 'x' }], usage: {} }) });

    await adapter.generateContent(makeRequest());

    expect(lastSentBody().messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  it('builds an Anthropic content-block array (image + document) when media is attached', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: encode({ content: [{ text: 'x' }], usage: {} }) });

    await adapter.generateContent(
      makeRequest({
        media: [
          { kind: LlmMediaKind.IMAGE, mimeType: 'image/png', data: 'imgdata' },
          { kind: LlmMediaKind.DOCUMENT, mimeType: 'application/pdf', data: 'pdfdata' },
        ],
      })
    );

    const content = (lastSentBody().messages as Array<{ content: unknown }>)[0].content;
    expect(content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'imgdata' } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'pdfdata' } },
      { type: 'text', text: 'Hello' },
    ]);
  });

  it('ignores media for a non-Anthropic Bedrock provider (text only)', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({ output: { message: { content: [{ text: 'nova' }] } }, usage: {} }),
    });

    const result = await adapter.generateContent(
      makeRequest({
        modelId: 'amazon.nova-pro-v1:0',
        media: [{ kind: LlmMediaKind.IMAGE, mimeType: 'image/png', data: 'imgdata' }],
      })
    );

    expect(result.success).toBe(true);
    const content = (lastSentBody().messages as Array<{ content: unknown }>)[0].content;
    expect(content).toEqual([{ text: 'Hello' }]);
  });

  describe('prompt cache points', () => {
    const cachedRequest = (overrides: Partial<LlmGenerationRequest> = {}) =>
      makeRequest({ prompt: 'rulesdata', promptSegments: [{ text: 'rules', cachePoint: true }, { text: 'data' }], ...overrides });
    const sentContent = () => (lastSentBody().messages as Array<{ content: unknown }>)[0].content;

    it('marks Claude text blocks, keeps media first, and reports cache tokens apart from inputTokens', async () => {
      bedrockMock.on(InvokeModelCommand).resolves({
        body: encode({
          content: [{ text: 'x' }],
          usage: { input_tokens: 7, output_tokens: 2, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 },
        }),
      });

      const result = await adapter.generateContent(
        cachedRequest({
          modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
          media: [{ kind: LlmMediaKind.IMAGE, mimeType: 'image/png', data: 'imgdata' }],
        })
      );

      expect(sentContent()).toEqual([
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'imgdata' } },
        { type: 'text', text: 'rules', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'data' },
      ]);
      expect(result.tokenUsage).toEqual({ inputTokens: 7, outputTokens: 2, cachedInputTokens: 3000, cacheWriteInputTokens: 0 });
    });

    it('sends at most four markers, and still sends all the text', async () => {
      bedrockMock.on(InvokeModelCommand).resolves({ body: encode({ content: [{ text: 'x' }], usage: {} }) });

      await adapter.generateContent(
        cachedRequest({
          modelId: 'anthropic.claude-3-7-sonnet-20250219-v1:0',
          prompt: 'abcde',
          promptSegments: [...'abcde'].map((text) => ({ text, cachePoint: true })),
        })
      );

      const content = sentContent() as Array<{ text: string; cache_control?: unknown }>;
      expect(content.map((block) => block.text).join('')).toBe('abcde');
      expect(content.map((block) => 'cache_control' in block)).toEqual([true, true, true, true, false]);
    });

    it('puts the Nova cachePoint on the text block and reads its cache tokens', async () => {
      bedrockMock.on(InvokeModelCommand).resolves({
        body: encode({
          output: { message: { content: [{ text: 'nova' }] } },
          usage: { inputTokens: 7, outputTokens: 2, cacheReadInputTokenCount: 0, cacheWriteInputTokenCount: 1500 },
        }),
      });

      const result = await adapter.generateContent(cachedRequest({ modelId: 'us.amazon.nova-2-lite-v1:0' }));

      expect(sentContent()).toEqual([{ text: 'rules', cachePoint: { type: 'default' } }, { text: 'data' }]);
      expect(result.tokenUsage).toEqual({ inputTokens: 7, outputTokens: 2, cachedInputTokens: 0, cacheWriteInputTokens: 1500 });
    });

    it.each([
      ['anthropic.claude-3-5-sonnet-20240620-v1:0', 'rulesdata'],
      ['anthropic.claude-v2:1', 'rulesdata'],
      ['amazon.nova-premier-v1:0', [{ text: 'rulesdata' }]],
      ['openai.gpt-oss-120b-1:0', 'rulesdata'],
    ])('sends the plain prompt to %s, which has no caching', async (modelId, expected) => {
      bedrockMock.on(InvokeModelCommand).resolves({ body: encode({}) });

      await adapter.generateContent(cachedRequest({ modelId })).catch(() => undefined);

      expect(sentContent()).toEqual(expected);
    });
  });

  it('resolves the provider from an inference-profile prefixed model id', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({ content: [{ text: 'ok' }], usage: {} }),
    });

    const result = await adapter.generateContent(makeRequest({ modelId: 'us.anthropic.claude-3-haiku-v1:0' }));

    expect(result.success).toBe(true);
    expect(result.responseText).toBe('ok');
  });

  it('builds and parses an Amazon (Nova) payload', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({ output: { message: { content: [{ text: 'nova reply' }] } }, usage: { inputTokens: 3, outputTokens: 2 } }),
    });

    const result = await adapter.generateContent(makeRequest({ modelId: 'amazon.nova-pro-v1:0' }));

    expect(result.responseText).toBe('nova reply');
    expect(lastSentBody().inferenceConfig).toBeDefined();
  });

  it('builds and parses an OpenAI payload', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({ choices: [{ message: { content: 'gpt reply' } }], usage: { prompt_tokens: 5, completion_tokens: 6 } }),
    });

    const result = await adapter.generateContent(makeRequest({ modelId: 'openai.gpt-4o' }));

    expect(result.responseText).toBe('gpt reply');
    expect(result.tokenUsage).toEqual({ inputTokens: 5, outputTokens: 6 });
  });

  it('rejects an unsupported model provider with a payload-construction PermanentStepError', async () => {
    const result = adapter.generateContent(makeRequest({ modelId: 'cohere.command-r' }));

    await expect(result).rejects.toBeInstanceOf(PermanentStepError);
    await expect(result).rejects.toThrow('Payload construction error');
    expect(bedrockMock).toHaveReceivedCommandTimes(InvokeModelCommand, 0);
  });

  it('classifies an AccessDeniedException as a PermanentStepError', async () => {
    bedrockMock.on(InvokeModelCommand).rejects(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }));

    await expect(adapter.generateContent(makeRequest())).rejects.toBeInstanceOf(PermanentStepError);
  });

  it('classifies a ThrottlingException as a TransientStepError', async () => {
    bedrockMock.on(InvokeModelCommand).rejects(Object.assign(new Error('slow'), { name: 'ThrottlingException' }));

    await expect(adapter.generateContent(makeRequest())).rejects.toBeInstanceOf(TransientStepError);
  });

  it('classifies an unknown invocation error as a TransientStepError', async () => {
    bedrockMock.on(InvokeModelCommand).rejects(Object.assign(new Error('weird'), { name: 'SomethingElse' }));

    await expect(adapter.generateContent(makeRequest())).rejects.toBeInstanceOf(TransientStepError);
  });

  it('drops topP when both temperature and topP are supplied (Anthropic forbids both)', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: encode({ content: [{ text: 'x' }], usage: {} }) });

    await adapter.generateContent(makeRequest({ temperature: 0.3, topP: 0.9 }));

    const body = lastSentBody();
    expect(body.temperature).toBe(0.3);
    expect(body.top_p).toBeUndefined();
  });

  it('builds Anthropic tool payload and tool_choice', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({ content: [{ text: 'ok' }], usage: {} }),
    });

    await adapter.generateContent(
      makeRequest({
        tools: [
          {
            type: 'function',
            name: 'calculator',
            description: 'Calculate expression',
            parameters: { type: 'object', properties: { expr: { type: 'string' } } },
          },
        ],
        toolChoice: 'required',
      })
    );

    const body = lastSentBody();
    expect(body.tools).toEqual([
      {
        name: 'calculator',
        description: 'Calculate expression',
        input_schema: { type: 'object', properties: { expr: { type: 'string' } } },
      },
    ]);
    expect(body.tool_choice).toEqual({ type: 'any' });
  });

  it('parses tool_use blocks into toolCalls in Anthropic response', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({
      body: encode({
        content: [
          { type: 'text', text: 'Let me calculate that.' },
          {
            type: 'tool_use',
            id: 'toolu_01A',
            name: 'calculator',
            input: { expr: '2+2' },
          },
        ],
        usage: { input_tokens: 20, output_tokens: 15 },
      }),
    });

    const result = await adapter.generateContent(makeRequest());

    expect(result.success).toBe(true);
    expect(result.responseText).toBe('Let me calculate that.');
    expect(result.toolCalls).toEqual([
      {
        id: 'toolu_01A',
        name: 'calculator',
        args: { expr: '2+2' },
      },
    ]);
  });

  const functionTool = {
    type: 'function' as const,
    name: 'calculator',
    description: 'Calculate expression',
    parameters: { type: 'object', properties: {} },
  };

  const expectRejected = async (result: ReturnType<BedrockAdapter['generateContent']>, type: string) => {
    const error = await result.then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(PermanentStepError);
    expect((error as Error).message).toContain('Payload construction error');
    expect((error as Error).message).toContain(`'${type}'`);
    expect((error as Error).message).toContain('AWS_BEDROCK');
    expect(bedrockMock.commandCalls(InvokeModelCommand)).toHaveLength(0);
  };

  it.each(Object.values(LlmBuiltInToolType))(
    'rejects built-in tool %s on an Anthropic model without calling Bedrock',
    async (type) => {
      bedrockMock.on(InvokeModelCommand).resolves({ body: encode({ content: [{ text: 'ok' }], usage: {} }) });

      await expectRejected(adapter.generateContent(makeRequest({ tools: [{ type }] })), type);
    }
  );

  it.each(['amazon.nova-pro-v1:0', 'openai.gpt-oss-120b-1:0'])(
    'rejects a built-in tool on %s instead of dropping it',
    async (modelId) => {
      bedrockMock.on(InvokeModelCommand).resolves({ body: encode({}) });

      await expectRejected(
        adapter.generateContent(makeRequest({ modelId, tools: [{ type: LlmBuiltInToolType.WEB_SEARCH }] })),
        LlmBuiltInToolType.WEB_SEARCH
      );
    }
  );

  it('rejects a built-in tool mixed with function tools', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: encode({ content: [{ text: 'ok' }], usage: {} }) });

    await expectRejected(
      adapter.generateContent(makeRequest({ tools: [functionTool, { type: LlmBuiltInToolType.CODE_EXECUTION }] })),
      LlmBuiltInToolType.CODE_EXECUTION
    );
  });

  const NOVA = 'us.amazon.nova-pro-v1:0';
  const GPT_OSS = 'openai.gpt-oss-120b-1:0';
  const otherTool = { ...functionTool, name: 'search' };
  const tools = [functionTool, otherTool];
  const named = { type: 'function' as const, name: 'calculator' };
  const novaSpec = (tool: typeof functionTool) => ({
    toolSpec: { name: tool.name, description: tool.description, inputSchema: { json: tool.parameters } },
  });
  const openaiSpec = (tool: typeof functionTool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  });
  const novaBody = (content: unknown[]) => encode({ output: { message: { content } }, usage: {} });
  const openaiBody = (message: unknown) => encode({ choices: [{ message }], usage: {} });
  const openaiCall = (args: string) => ({ id: 'call_1', type: 'function', function: { name: 'calculator', arguments: args } });

  it.each([
    [undefined, { tools: tools.map(novaSpec) }],
    ['auto' as const, { tools: tools.map(novaSpec), toolChoice: { auto: {} } }],
    ['required' as const, { tools: tools.map(novaSpec), toolChoice: { any: {} } }],
    [named, { tools: tools.map(novaSpec), toolChoice: { tool: { name: 'calculator' } } }],
    ['none' as const, undefined],
  ])('sends Nova the native toolConfig for toolChoice %j', async (toolChoice, toolConfig) => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: novaBody([{ text: 'ok' }]) });

    await adapter.generateContent(makeRequest({ modelId: NOVA, tools, toolChoice }));

    expect(lastSentBody().toolConfig).toEqual(toolConfig);
  });

  it('sends Nova a tool schema without the top-level keywords it does not support', async () => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: novaBody([{ text: 'ok' }]) });
    const parameters = { ...functionTool.parameters, $schema: 'http://json-schema.org/draft-07/schema#', additionalProperties: false };

    await adapter.generateContent(makeRequest({ modelId: NOVA, tools: [{ ...functionTool, parameters }] }));

    expect(lastSentBody().toolConfig).toEqual({ tools: [novaSpec(functionTool)] });
  });

  it.each([
    [undefined, tools.map(openaiSpec), undefined, ['user']],
    ['auto' as const, tools.map(openaiSpec), 'auto', ['user']],
    ['required' as const, tools.map(openaiSpec), 'required', ['developer', 'user']],
    [named, [openaiSpec(functionTool)], { type: 'function', function: { name: 'calculator' } }, ['developer', 'user']],
    ['none' as const, undefined, undefined, ['user']],
  ])('sends GPT-OSS the native tools for toolChoice %j', async (toolChoice, sentTools, sentChoice, roles) => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: openaiBody({ content: null, tool_calls: [openaiCall('{}')] }) });

    await adapter.generateContent(makeRequest({ modelId: GPT_OSS, tools, toolChoice }));

    const body = lastSentBody();
    expect(body.tools).toEqual(sentTools);
    expect(body.tool_choice).toEqual(sentChoice);
    expect((body.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(roles);
  });

  it.each([NOVA, GPT_OSS])('keeps a %s call without tools unchanged when toolChoice is set', async (modelId) => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: encode({}) });

    await adapter.generateContent(makeRequest({ modelId }));
    await adapter.generateContent(makeRequest({ modelId, toolChoice: 'required' }));

    const [before, after] = bedrockMock.commandCalls(InvokeModelCommand).map((call) => call.args[0].input.body);
    expect(after).toBe(before);
  });

  it.each([
    [
      NOVA,
      novaBody([
        { reasoningContent: { reasoningText: { text: '[REDACTED]' } } },
        { text: 'Let me calculate that.' },
        { toolUse: { toolUseId: 'call_1', name: 'calculator', input: { expr: '2+2' } } },
      ]),
    ],
    [GPT_OSS, openaiBody({ content: 'Let me calculate that.', tool_calls: [openaiCall('{"expr":"2+2"}')] })],
  ])('parses a %s tool call into toolCalls with structured arguments', async (modelId, body) => {
    bedrockMock.on(InvokeModelCommand).resolves({ body });

    const result = await adapter.generateContent(makeRequest({ modelId, tools }));

    expect(result.responseText).toBe('Let me calculate that.');
    expect(result.toolCalls).toEqual([{ id: 'call_1', name: 'calculator', args: { expr: '2+2' } }]);
  });

  it.each([
    ['answers a required tool call with text', 'required' as const, { content: 'Hello!' }],
    ['calls a tool other than the named one', { type: 'function' as const, name: 'search' }, { content: null, tool_calls: [openaiCall('{}')] }],
    ['returns malformed tool arguments', 'auto' as const, { content: null, tool_calls: [openaiCall('{"expr":')] }],
  ])('fails with a content error when GPT-OSS %s', async (_case, toolChoice, message) => {
    bedrockMock.on(InvokeModelCommand).resolves({ body: openaiBody(message) });

    await expect(
      adapter.generateContent(makeRequest({ modelId: GPT_OSS, tools, toolChoice }))
    ).rejects.toBeInstanceOf(ContentBasedRetryableError);
  });
});
