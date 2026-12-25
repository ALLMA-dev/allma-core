import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

// For a list of supported models and their API structures, see:
// https://docs.aws.amazon.com/bedrock/latest/userguide/models-supported.html

import {
    ContentBasedRetryableError,
    LLMProviderType,
    LlmMediaContent,
    LlmMediaKind,
    LlmProviderAdapter,
    LlmGenerationRequest,
    LlmGenerationResponse,
    LlmFunctionTool,
    LlmPromptSegment,
    LlmTokenUsage,
    LlmToolCallRequest,
    PermanentStepError,
    TransientStepError
} from '@allma/core-types';
import { log_info, log_debug, log_error, log_warn } from '@allma/core-sdk';

// https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
const MAX_CACHE_POINTS = 4;
/** Claude 3.7 and later. */
const ANTHROPIC_CACHING_MODELS = /claude-(?!v\d|instant|3-(?!7))/;
const NOVA_CACHING_MODELS = /nova-(micro|lite|pro|2-lite)/;

const cacheUsage = (read?: number, write?: number): Pick<LlmTokenUsage, 'cachedInputTokens' | 'cacheWriteInputTokens'> => ({
    ...(typeof read === 'number' && { cachedInputTokens: read }),
    ...(typeof write === 'number' && { cacheWriteInputTokens: write }),
});

/**
 * Adapter for invoking AI models through AWS Bedrock.
 * This adapter is designed to be extensible to support various model providers
 * available on Bedrock (e.g., Anthropic, Cohere, Amazon) by inspecting the model ID.
 */
export class BedrockAdapter implements LlmProviderAdapter {
    private readonly client: BedrockRuntimeClient;

    constructor() {
        this.client = new BedrockRuntimeClient({});
        log_info('AWS Bedrock Adapter initialized.', {});
    }

    /**
     * Determines the underlying model provider from the Bedrock model ID string.
     * Supports standard model IDs, Inference Profile IDs, and full ARNs.
     * @param modelId - The Bedrock model ID (e.g., 'anthropic.claude-3-sonnet-20240229-v1:0' or 'arn:aws:bedrock:...').
     * @returns The provider name (e.g., 'anthropic').
     */
    private getProviderFromModelId(modelId: string): string {
        let coreId = modelId;

        // If the modelId is a full ARN, extract the resource name (the part after the last '/')
        if (coreId.startsWith('arn:aws:bedrock:')) {
            const parts = coreId.split('/');
            coreId = parts[parts.length - 1];
        }

        // Remove geographic routing prefixes commonly used by Inference Profiles
        const routingPrefixes = ['global.', 'us.', 'eu.', 'apac.'];
        for (const prefix of routingPrefixes) {
            if (coreId.startsWith(prefix)) {
                coreId = coreId.substring(prefix.length);
                break; // Only one prefix will match
            }
        }

        // Return the provider part (e.g., 'anthropic', 'amazon', 'meta', 'cohere')
        return coreId.split('.')[0];
    }

    /**
     * Resolves the conflict between temperature and topP. Bedrock models often strictly forbid
     * sending both parameters simultaneously.
     */
    private resolveSamplingParams(request: LlmGenerationRequest, defaultTemp: number): { temperature?: number, topP?: number } {
        let { temperature, topP, correlationId, modelId } = request;
        
        const hasTemp = temperature !== undefined && temperature !== null;
        const hasTopP = topP !== undefined && topP !== null;

        if (hasTemp && hasTopP) {
            log_warn(`Bedrock configuration conflict: 'temperature' and 'top_p' cannot both be specified for ${modelId}. Prioritizing temperature.`, { dropped: 'topP', temperature }, correlationId);
            topP = undefined;
        }

        // If neither is provided, explicitly apply the default temperature
        if (!hasTemp && !hasTopP) {
            temperature = defaultTemp;
        }

        return {
            ...(temperature !== undefined && temperature !== null ? { temperature } : {}),
            ...(topP !== undefined && topP !== null ? { topP } : {}),
        };
    }

    /**
     * Builds a single Anthropic content block for a resolved media attachment. Images use an
     * `image` block and PDFs use a `document` block; both carry base64 data under `source`.
     */
    private buildAnthropicMediaBlock(media: LlmMediaContent): Record<string, any> {
        const blockType = media.kind === LlmMediaKind.DOCUMENT ? 'document' : 'image';
        return {
            type: blockType,
            source: {
                type: 'base64',
                media_type: media.mimeType,
                data: media.data,
            },
        };
    }

    /**
     * Returns the prompt split at its cache points, or undefined when the model gets the plain prompt.
     * Text after the last permitted cache point is still sent, without a marker.
     */
    private getCacheableSegments(request: LlmGenerationRequest, cachingModels: RegExp): LlmPromptSegment[] | undefined {
        const { promptSegments, modelId, correlationId } = request;
        if (!promptSegments) return undefined;
        if (!cachingModels.test(modelId)) {
            log_debug('Model has no prompt caching; sending the prompt without cache points.', { modelId }, correlationId);
            return undefined;
        }
        let cachePoints = 0;
        return promptSegments.map(({ text, cachePoint }) => ({
            text,
            cachePoint: cachePoint === true && ++cachePoints <= MAX_CACHE_POINTS,
        }));
    }

    /**
     * Builds the JSON payload for an Anthropic Claude model on Bedrock.
     * @param request - The standardized LlmGenerationRequest.
     * @returns A stringified JSON payload.
     */
    private buildAnthropicPayload(request: LlmGenerationRequest): string {
        const { prompt, media, maxOutputTokens, topK, stopSequences } = request;

        const anthropicVersion = request.customConfig?.anthropic_version || 'bedrock-2023-05-31';

        // With media or cache points, `content` must be an array of typed blocks (media first, then text).
        // Otherwise we keep the simple string form for backward compatibility.
        const segments = this.getCacheableSegments(request, ANTHROPIC_CACHING_MODELS);
        const content = segments || (media && media.length > 0)
            ? [
                ...(media ?? []).map((m) => this.buildAnthropicMediaBlock(m)),
                ...(segments ?? [{ text: prompt }]).map(({ text, cachePoint }: LlmPromptSegment) => ({
                    type: 'text',
                    text,
                    ...(cachePoint && { cache_control: { type: 'ephemeral' } }),
                })),
            ]
            : prompt;

        const payload: any = {
            anthropic_version: anthropicVersion,
            messages: [{ role: 'user', content }],
            max_tokens: maxOutputTokens ?? 4096,
            stop_sequences: stopSequences,
        };

        if (topK !== undefined && topK !== null) {
            payload.top_k = topK;
        } else {
            payload.top_k = 250;
        }

        const sampling = this.resolveSamplingParams(request, 0.7);
        if (sampling.temperature !== undefined) payload.temperature = sampling.temperature;
        if (sampling.topP !== undefined) payload.top_p = sampling.topP;

        if (request.tools && request.tools.length > 0) {
            payload.tools = request.tools.map((tool: any) => ({
                name: tool.name,
                description: tool.description,
                input_schema: tool.parameters,
            }));
        }

        if (request.toolChoice) {
            if (request.toolChoice === 'auto') {
                payload.tool_choice = { type: 'auto' };
            } else if (request.toolChoice === 'none') {
                payload.tool_choice = { type: 'none' };
            } else if (request.toolChoice === 'required') {
                payload.tool_choice = { type: 'any' };
            } else if (typeof request.toolChoice === 'object' && request.toolChoice.type === 'function') {
                payload.tool_choice = { type: 'tool', name: request.toolChoice.name };
            }
        }

        return JSON.stringify(payload);
    }

    /**
     * Parses the response from an Anthropic Claude model on Bedrock.
     * @param responseBody - The parsed JSON object from the Bedrock API response.
     * @returns An object with the extracted responseText, tokenUsage, and optional toolCalls.
     */
    private parseAnthropicResponse(responseBody: any): {
        responseText: string;
        tokenUsage: LlmTokenUsage;
        toolCalls?: LlmToolCallRequest[];
    } {
        const contentBlocks: any[] = responseBody.content ?? [];
        const textParts: string[] = [];
        const toolCalls: LlmToolCallRequest[] = [];

        for (const block of contentBlocks) {
            if (block.type === 'text' && typeof block.text === 'string') {
                textParts.push(block.text);
            } else if (block.type === 'tool_use') {
                toolCalls.push({
                    ...(block.id && { id: block.id }),
                    name: block.name,
                    args: block.input ?? {},
                });
            } else if (!block.type && typeof block.text === 'string') {
                textParts.push(block.text);
            }
        }

        const responseText = textParts.join('');
        const tokenUsage = {
            inputTokens: responseBody.usage?.input_tokens ?? 0,
            outputTokens: responseBody.usage?.output_tokens ?? 0,
            ...cacheUsage(responseBody.usage?.cache_read_input_tokens, responseBody.usage?.cache_creation_input_tokens),
        };
        return {
            responseText,
            tokenUsage,
            ...(toolCalls.length > 0 && { toolCalls }),
        };
    }

    /**
     * Builds the JSON payload for an Amazon Titan Text ("Nova") model on Bedrock.
     * This uses the modern conversational `messages` format.
     * @param request - The standardized LlmGenerationRequest.
     * @returns A stringified JSON payload. [1, 2]
     */
    private buildAmazonPayload(request: LlmGenerationRequest): string {
        const { prompt, maxOutputTokens, stopSequences, seed } = request;
        const segments = this.getCacheableSegments(request, NOVA_CACHING_MODELS) ?? [{ text: prompt }];
        const payload: any = {
            // The top-level structure now requires a 'messages' array.
            messages: [{
                role: 'user',
                content: segments.map(({ text, cachePoint }: LlmPromptSegment) => ({
                    text,
                    ...(cachePoint && { cachePoint: { type: 'default' } }),
                })),
            }],
            // Inference parameters are nested under 'inferenceConfiguration'.
            inferenceConfig: {
                maxTokens: maxOutputTokens ?? 8192,
                stopSequences: stopSequences ?? [],
                ...(seed !== undefined && { seed: seed }),
            },
        };

        const sampling = this.resolveSamplingParams(request, 0.5);
        if (sampling.temperature !== undefined) payload.inferenceConfig.temperature = sampling.temperature;
        if (sampling.topP !== undefined) payload.inferenceConfig.topP = sampling.topP;

        const { toolChoice } = request;
        const tools = this.getCallableTools(request);
        if (tools.length > 0) {
            payload.toolConfig = {
                tools: tools.map(({ name, description, parameters }) => {
                    // Nova supports only type, properties and required at the top level. These two carry no argument data.
                    const { $schema: _schema, additionalProperties: _additional, ...json } = parameters;
                    return { toolSpec: { name, description, inputSchema: { json } } };
                }),
            };
            if (toolChoice === 'auto') {
                payload.toolConfig.toolChoice = { auto: {} };
            } else if (toolChoice === 'required') {
                payload.toolConfig.toolChoice = { any: {} };
            } else if (typeof toolChoice === 'object') {
                payload.toolConfig.toolChoice = { tool: { name: toolChoice.name } };
            }
        }

        return JSON.stringify(payload);
    }

    /**
     * Parses the response from an Amazon Titan Text ("Nova") model on Bedrock.
     * This handles the modern conversational response format.
     * @param responseBody - The parsed JSON object from the Bedrock API response.
     * @returns An object with the extracted responseText, tokenUsage, and optional toolCalls. [1, 2]
     */
    private parseAmazonResponse(responseBody: any): {
        responseText: string;
        tokenUsage: LlmTokenUsage;
        toolCalls?: LlmToolCallRequest[];
    } {
        // The content blocks (text, toolUse, reasoningContent) are nested inside the 'output' object, in any order.
        const contentBlocks: any[] = responseBody.output?.message?.content ?? [];
        const responseText = contentBlocks.map((block) => block.text ?? '').join('');
        const toolCalls: LlmToolCallRequest[] = contentBlocks
            .filter((block) => block.toolUse)
            .map(({ toolUse }) => ({
                ...(toolUse.toolUseId && { id: toolUse.toolUseId }),
                name: toolUse.name,
                args: toolUse.input ?? {},
            }));
        // Token metrics are in the top-level 'usage' object.
        const tokenUsage = {
            inputTokens: responseBody.usage?.inputTokens ?? 0,
            outputTokens: responseBody.usage?.outputTokens ?? 0,
            // InvokeModel and Converse use different names for the same counts.
            ...cacheUsage(
                responseBody.usage?.cacheReadInputTokenCount ?? responseBody.usage?.cacheReadInputTokens,
                responseBody.usage?.cacheWriteInputTokenCount ?? responseBody.usage?.cacheWriteInputTokens,
            ),
        };
        return { responseText, tokenUsage, toolCalls };
    }

    /**
     * Builds the JSON payload for an OpenAI model on Bedrock.
     * @param request - The standardized LlmGenerationRequest.
     * @returns A stringified JSON payload.
     */
    private buildOpenaiPayload(request: LlmGenerationRequest): string {
        const { prompt, maxOutputTokens, stopSequences } = request;

        const payload: any = {
            messages: [{ role: 'user', content: prompt }],
            max_tokens: maxOutputTokens ?? 4096,
            stop: stopSequences,
        };

        const sampling = this.resolveSamplingParams(request, 0.7);
        if (sampling.temperature !== undefined) payload.temperature = sampling.temperature;
        if (sampling.topP !== undefined) payload.top_p = sampling.topP;

        const { toolChoice } = request;
        const tools = this.getCallableTools(request);
        if (tools.length > 0) {
            const namedTool = typeof toolChoice === 'object' ? toolChoice.name : undefined;
            payload.tools = tools
                .filter((tool) => namedTool === undefined || tool.name === namedTool)
                .map(({ name, description, parameters }) => ({
                    type: 'function',
                    function: { name, description, parameters },
                }));
            if (toolChoice) {
                payload.tool_choice = namedTool === undefined ? toolChoice : { type: 'function', function: { name: namedTool } };
            }
            // Bedrock validates tool_choice for GPT-OSS but does not enforce it, on InvokeModel or Converse
            // (observed 2026-12-25). The instruction, and the single declared tool for a named choice, do the work.
            if (this.isToolCallForced(request)) {
                const target = namedTool === undefined ? 'at least one of the provided functions' : `the function "${namedTool}"`;
                payload.messages.unshift({
                    role: 'developer',
                    content: `You must respond by calling ${target}. Do not answer with text only.`,
                });
            }
        }

        return JSON.stringify(payload);
    }

    /**
     * Parses the response from an OpenAI model on Bedrock.
     * @param responseBody - The parsed JSON object from the Bedrock API response.
     * @returns An object with the extracted responseText, tokenUsage, and optional toolCalls.
     */
    private parseOpenaiResponse(responseBody: any): {
        responseText: string;
        tokenUsage: LlmTokenUsage;
        toolCalls?: LlmToolCallRequest[];
    } {
        const message = responseBody.choices?.[0]?.message;
        const responseText = message?.content ?? '';
        const tokenUsage = {
            inputTokens: responseBody.usage?.prompt_tokens ?? 0,
            outputTokens: responseBody.usage?.completion_tokens ?? 0,
        };
        const toolCalls: LlmToolCallRequest[] = (message?.tool_calls ?? []).map((call: any) => {
            try {
                return {
                    ...(call.id && { id: call.id }),
                    name: call.function.name,
                    args: JSON.parse(call.function.arguments || '{}'),
                };
            } catch (error: any) {
                throw new ContentBasedRetryableError(
                    `Bedrock model returned a call to tool '${call.function?.name}' whose arguments are not valid JSON: ${error.message}`,
                    { logDetails: { tokenUsage, llmRawResponse: `${responseText}${call.function?.arguments ?? ''}` } },
                    error
                );
            }
        });
        return { responseText, tokenUsage, toolCalls };
    }

    /**
     * The function tools the model may call. Nova has no 'none' tool choice and GPT-OSS does not enforce it,
     * so for these families 'none' means that no tool is declared.
     */
    private getCallableTools(request: LlmGenerationRequest): LlmFunctionTool[] {
        if (request.toolChoice === 'none') return [];
        return (request.tools ?? []).filter((tool): tool is LlmFunctionTool => tool.type === 'function');
    }

    private isToolCallForced(request: LlmGenerationRequest): boolean {
        return this.getCallableTools(request).length > 0
            && (request.toolChoice === 'required' || typeof request.toolChoice === 'object');
    }

    // No Bedrock model family is wired for provider-side tools, so a built-in tool must fail here
    // or it silently does nothing.
    private assertNoBuiltInTools(request: LlmGenerationRequest): void {
        const builtInTypes = (request.tools ?? []).filter((tool) => tool.type !== 'function').map((tool) => `'${tool.type}'`);
        if (builtInTypes.length > 0) {
            throw new PermanentStepError(
                `Built-in tool type(s) ${builtInTypes.join(', ')} are not supported by the ${LLMProviderType.AWS_BEDROCK} provider (model '${request.modelId}'); only 'function' tools are supported.`
            );
        }
    }

    /**
     * Generates content using a Bedrock model, adhering to the standardized LlmProviderAdapter interface.
     * @param request - The standardized LlmGenerationRequest object.
     * @returns A promise that resolves to a standardized LlmGenerationResponse object.
     */
    async generateContent(request: LlmGenerationRequest): Promise<LlmGenerationResponse> {
        const { modelId, correlationId } = request;
        const provider = this.getProviderFromModelId(modelId);
        log_info(`BedrockAdapter: Requesting content from model`, { modelId, provider }, correlationId);

        if (request.media?.length && provider !== 'anthropic') {
            log_warn(`Media attachments are not supported for Bedrock provider '${provider}'; sending text only.`, { modelId, mediaCount: request.media.length }, correlationId);
        }

        let body: string;
        let responseParser: (body: any) => {
            responseText: string;
            tokenUsage: LlmTokenUsage;
            toolCalls?: LlmToolCallRequest[];
        };

        try {
            this.assertNoBuiltInTools(request);
            switch (provider) {
                case 'anthropic':
                    body = this.buildAnthropicPayload(request);
                    responseParser = this.parseAnthropicResponse;
                    break;
                
                case 'amazon':
                    body = this.buildAmazonPayload(request);
                    responseParser = this.parseAmazonResponse;
                    break;

                case 'openai':
                    body = this.buildOpenaiPayload(request);
                    responseParser = this.parseOpenaiResponse;
                    break;

                // To add a new provider (e.g., Cohere):
                // case 'cohere':
                //   body = this.buildCoherePayload(request);
                //   responseParser = this.parseCohereResponse;
                //   break;
                default:
                    throw new PermanentStepError(`Bedrock model provider '${provider}' derived from modelId '${modelId}' is not supported by the adapter.`);
            }
        } catch (error: any) {
            log_error('Failed to build payload for Bedrock model.', { error: error.message }, correlationId);
            throw new PermanentStepError(`Payload construction error: ${error.message}`, undefined, error);
        }

        const command = new InvokeModelCommand({
            modelId, body,
            contentType: 'application/json',
            accept: 'application/json',
        });
        
        try {
            const apiResponse = await this.client.send(command);
            const responseBody = JSON.parse(new TextDecoder().decode(apiResponse.body));

            log_debug('Received raw response from Bedrock', { responseBody }, correlationId);

            const { responseText, tokenUsage, toolCalls } = responseParser(responseBody);

            if (provider === 'openai' && this.isToolCallForced(request)) {
                const namedTool = typeof request.toolChoice === 'object' ? request.toolChoice.name : undefined;
                if (!toolCalls?.some((call) => namedTool === undefined || call.name === namedTool)) {
                    throw new ContentBasedRetryableError(
                        `Bedrock model '${modelId}' did not return the tool call that toolChoice requires.`,
                        { logDetails: { tokenUsage, llmRawResponse: responseText } }
                    );
                }
            }

            return {
                success: true,
                provider: LLMProviderType.AWS_BEDROCK,
                modelUsed: modelId,
                responseText,
                tokenUsage,
                ...(toolCalls && toolCalls.length > 0 && { toolCalls }),
            };
        } catch (error: any) {
            log_error('Error invoking Bedrock model', { modelId, errorName: error.name, errorMessage: error.message }, correlationId);

            if (error instanceof ContentBasedRetryableError) throw error;

            let finalError: Error;
            switch (error.name) {
                case 'AccessDeniedException':
                case 'ValidationException':
                case 'ResourceNotFoundException':
                    finalError = new PermanentStepError(`Bedrock configuration or permission error: ${error.message}`, { errorDetails: { name: error.name } }, error);
                    break;
                case 'ThrottlingException':
                case 'ServiceQuotaExceededException':
                case 'InternalServerException':
                case 'ModelTimeoutException':
                    finalError = new TransientStepError(`Bedrock service error: ${error.message}`, { errorDetails: { name: error.name } }, error);
                    break;
                default:
                    finalError = new TransientStepError(`Unknown Bedrock error: ${error.message}`, { errorDetails: { name: error.name } }, error);
            }
            
            // The handler will catch this and pass it up to the step processor for retry/failure logic.
            throw finalError;
        }
    }
}