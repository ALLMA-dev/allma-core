import { vi, describe, it, expect, beforeEach } from 'vitest';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { LLMProviderType, LlmMediaKind, LlmBuiltInToolType, type LlmGenerationRequest } from '@allma/core-types';
import { mockClient, resetAwsClientMocks } from '../../_helpers/aws-mock.js';

// @google/genai is a third-party SDK, so it is mocked as a collaborator. The secret fetch
// (Secrets Manager) is stubbed at the AWS client layer. The traces/key env var is set before
// import so the adapter can resolve its (mocked) API key.
const generateContentMock = vi.hoisted(() => vi.fn());

vi.hoisted(() => {
  process.env.AI_API_KEY_SECRET_ARN = 'arn:aws:secretsmanager:us-east-1:123:secret:gemini';
});

vi.mock('@google/genai', () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({ models: { generateContent: generateContentMock } })),
  HarmCategory: {
    HARM_CATEGORY_HARASSMENT: 'HARM_CATEGORY_HARASSMENT',
    HARM_CATEGORY_HATE_SPEECH: 'HARM_CATEGORY_HATE_SPEECH',
    HARM_CATEGORY_SEXUALLY_EXPLICIT: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
    HARM_CATEGORY_DANGEROUS_CONTENT: 'HARM_CATEGORY_DANGEROUS_CONTENT',
  },
  HarmBlockThreshold: { BLOCK_MEDIUM_AND_ABOVE: 'BLOCK_MEDIUM_AND_ABOVE' },
  FunctionCallingConfigMode: {
    MODE_UNSPECIFIED: 'MODE_UNSPECIFIED',
    AUTO: 'AUTO',
    ANY: 'ANY',
    NONE: 'NONE',
    VALIDATED: 'VALIDATED',
  },
}));

import { GeminiAdapter } from '../../../../src/allma-core/llm-adapters/gemini-adapter.js';

const secretsMock = mockClient(SecretsManagerClient);

const makeRequest = (overrides: Partial<LlmGenerationRequest> = {}): LlmGenerationRequest =>
  ({
    provider: LLMProviderType.GEMINI,
    modelId: 'gemini-1.5-flash',
    prompt: 'Hello',
    correlationId: 'corr-1',
    ...overrides,
  }) as LlmGenerationRequest;

describe('GeminiAdapter.generateContent', () => {
  const adapter = new GeminiAdapter();

  beforeEach(() => {
    resetAwsClientMocks(secretsMock);
    secretsMock
      .on(GetSecretValueCommand)
      .resolves({ SecretString: JSON.stringify({ GeminiApiKey: 'test-key' }) });
    generateContentMock.mockReset();
  });

  it('returns the generated text and token usage on success', async () => {
    generateContentMock.mockResolvedValue({
      text: 'hello world',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3 },
    });

    const result = await adapter.generateContent(makeRequest());

    expect(result).toMatchObject({
      success: true,
      provider: LLMProviderType.GEMINI,
      responseText: 'hello world',
      tokenUsage: { inputTokens: 8, outputTokens: 3 },
    });
  });

  it('reports implicitly cached tokens and keeps the full prompt count as inputTokens', async () => {
    generateContentMock.mockResolvedValue({
      text: 'ok',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 3, cachedContentTokenCount: 4096 },
    });

    const result = await adapter.generateContent(makeRequest());

    expect(result.tokenUsage).toEqual({ inputTokens: 5000, outputTokens: 3, cachedInputTokens: 4096 });
  });

  it('sends a single text part when no media is attached', async () => {
    generateContentMock.mockResolvedValue({
      text: 'ok',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {},
    });

    await adapter.generateContent(makeRequest());

    expect(generateContentMock.mock.calls[0][0].contents).toEqual([
      { role: 'user', parts: [{ text: 'Hello' }] },
    ]);
  });

  it('prepends inlineData media parts before the text part', async () => {
    generateContentMock.mockResolvedValue({
      text: 'ok',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {},
    });

    await adapter.generateContent(
      makeRequest({
        media: [
          { kind: LlmMediaKind.IMAGE, mimeType: 'image/png', data: 'imgdata' },
          { kind: LlmMediaKind.DOCUMENT, mimeType: 'application/pdf', data: 'pdfdata' },
        ],
      })
    );

    expect(generateContentMock.mock.calls[0][0].contents).toEqual([
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'image/png', data: 'imgdata' } },
          { inlineData: { mimeType: 'application/pdf', data: 'pdfdata' } },
          { text: 'Hello' },
        ],
      },
    ]);
  });

  it('requests JSON output mode when jsonOutputMode is set', async () => {
    generateContentMock.mockResolvedValue({
      text: '{"a":1}',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {},
    });

    await adapter.generateContent(makeRequest({ jsonOutputMode: true }));

    const passedConfig = generateContentMock.mock.calls[0][0].config;
    expect(passedConfig.responseMimeType).toBe('application/json');
  });

  it('passes google_search tool in config and extracts groundingMetadata from candidate', async () => {
    generateContentMock.mockResolvedValue({
      text: 'search result text',
      candidates: [
        {
          finishReason: 'STOP',
          groundingMetadata: { webSearchQueries: ['test query'] },
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
    });

    const result = await adapter.generateContent(
      makeRequest({
        tools: [{ type: 'google_search', config: {} }],
      })
    );

    expect(result.success).toBe(true);
    expect(result.responseText).toBe('search result text');
    expect(result.groundingMetadata).toEqual({ webSearchQueries: ['test query'] });

    const passedConfig = generateContentMock.mock.calls[0][0].config;
    expect(passedConfig.tools).toEqual([{ googleSearch: {} }]);
  });

  it('omits responseMimeType when jsonOutputMode is true and google_search tool is present', async () => {
    generateContentMock.mockResolvedValue({
      text: '{"result": "ok"}',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {},
    });

    const result = await adapter.generateContent(
      makeRequest({
        jsonOutputMode: true,
        tools: [{ type: 'google_search' }],
      })
    );

    expect(result.success).toBe(true);
    const passedConfig = generateContentMock.mock.calls[0][0].config;
    expect(passedConfig.responseMimeType).toBeUndefined();
    expect(passedConfig.tools).toEqual([{ googleSearch: {} }]);
  });

  it('omits toolConfig when toolChoice is set but no custom function declarations exist', async () => {
    generateContentMock.mockResolvedValue({
      text: 'search result text',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {},
    });

    const result = await adapter.generateContent(
      makeRequest({
        tools: [{ type: 'google_search' }],
        toolChoice: 'auto',
      })
    );

    expect(result.success).toBe(true);
    const passedConfig = generateContentMock.mock.calls[0][0].config;
    expect(passedConfig.toolConfig).toBeUndefined();
  });

  it('passes code_execution tool in config sent to generateContent', async () => {
    generateContentMock.mockResolvedValue({
      text: 'code execution result',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {},
    });

    const result = await adapter.generateContent(
      makeRequest({
        tools: [{ type: LlmBuiltInToolType.CODE_EXECUTION }],
      })
    );

    expect(result.success).toBe(true);
    const passedConfig = generateContentMock.mock.calls[0][0].config;
    expect(passedConfig.tools).toEqual([{ codeExecution: {} }]);
  });

  it('handles custom function tool declarations, toolChoice, and extracts functionCalls from response', async () => {
    generateContentMock.mockResolvedValue({
      text: '',
      functionCalls: [
        { id: 'call-1', name: 'get_weather', args: { location: 'San Francisco' } },
      ],
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 10 },
    });

    const result = await adapter.generateContent(
      makeRequest({
        tools: [
          {
            type: 'function',
            name: 'get_weather',
            description: 'Get weather for location',
            parameters: { type: 'object', properties: { location: { type: 'string' } } },
          },
        ],
        toolChoice: { type: 'function', name: 'get_weather' },
      })
    );

    expect(result.success).toBe(true);
    expect(result.responseText).toBeNull();
    expect(result.toolCalls).toEqual([
      { id: 'call-1', name: 'get_weather', args: { location: 'San Francisco' } },
    ]);

    const passedConfig = generateContentMock.mock.calls[0][0].config;
    expect(passedConfig.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'get_weather',
            description: 'Get weather for location',
            parameters: { type: 'object', properties: { location: { type: 'string' } } },
          },
        ],
      },
    ]);
    expect(passedConfig.toolConfig).toEqual({
      functionCallingConfig: {
        mode: 'ANY',
        allowedFunctionNames: ['get_weather'],
      },
    });
  });

  it('reports a safety-blocked prompt as an unsuccessful, safety-flagged result', async () => {
    generateContentMock.mockResolvedValue({ promptFeedback: { blockReason: 'SAFETY' } });

    const result = await adapter.generateContent(makeRequest());

    expect(result).toMatchObject({ success: false, safetyFlagged: true });
    expect(result.errorMessage).toContain('Prompt blocked by provider');
  });

  it('reports when no candidates are returned', async () => {
    generateContentMock.mockResolvedValue({ candidates: [] });

    const result = await adapter.generateContent(makeRequest());

    expect(result).toMatchObject({ success: false });
    expect(result.errorMessage).toContain('No candidates returned');
  });

  it('reports a safety-blocked response candidate', async () => {
    generateContentMock.mockResolvedValue({ candidates: [{ finishReason: 'SAFETY', safetyRatings: [] }] });

    const result = await adapter.generateContent(makeRequest());

    expect(result).toMatchObject({ success: false, safetyFlagged: true });
  });

  it('fails (without retrying) on a non-retryable API error', async () => {
    generateContentMock.mockRejectedValue(Object.assign(new Error('bad request'), { name: 'ApiError', status: 400 }));

    const result = await adapter.generateContent(makeRequest());

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('bad request');
    expect(result.errorDetails.status).toBe(400);
    // 400 is not retryable, so only one attempt is made.
    expect(generateContentMock).toHaveBeenCalledTimes(1);
  });
});
