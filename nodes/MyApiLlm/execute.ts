import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { mapWithConcurrency } from '../../core/concurrency';
import { credentialHeaders, requestOptions, safeErrorBody } from '../../core/http';
import { getErrorMessage, getHttpStatus, RetryError, withRetry } from '../../core/retry';
import { getPath, parseJsonObject, sanitizeRaw } from '../../core/utils';

type ApiMode = 'chat' | 'responses' | 'custom';

const DEFAULTS: Record<string, unknown> = {
  apiMode: 'chat', apiPath: '/v1/chat/completions', model: '', systemPrompt: '', userPrompt: '',
  messagesJson: '', temperature: 0.7, topP: 1, maxTokens: 0, outputFormat: 'text',
  extraBody: '{}', additionalHeaders: '{}', concurrency: 3, retryCount: 2,
  timeoutSeconds: 180, continueOnError: false, includeRaw: false,
};

function parameter<T>(context: IExecuteFunctions, name: string, index: number): T {
  return context.getNodeParameter(name, index, DEFAULTS[name]) as T;
}

function parseMessages(value: unknown): IDataObject[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  if (!Array.isArray(parsed)) throw new Error('Messages JSON must be an array');
  return parsed as IDataObject[];
}

function buildBody(context: IExecuteFunctions, index: number, mode: ApiMode): IDataObject {
  const model = parameter<string>(context, 'model', index);
  const system = parameter<string>(context, 'systemPrompt', index);
  const user = parameter<string>(context, 'userPrompt', index);
  const temperature = parameter<number>(context, 'temperature', index);
  const topP = parameter<number>(context, 'topP', index);
  const maxTokens = parameter<number>(context, 'maxTokens', index);
  const extra = parseJsonObject(parameter<unknown>(context, 'extraBody', index), 'Extra Body JSON');
  const outputFormat = parameter<'text' | 'json'>(context, 'outputFormat', index);

  if (mode === 'custom') return { ...extra, model };
  if (mode === 'responses') {
    return {
      ...extra,
      model,
      input: user,
      ...(system ? { instructions: system } : {}),
      temperature,
      top_p: topP,
      ...(maxTokens > 0 ? { max_output_tokens: maxTokens } : {}),
      ...(outputFormat === 'json' ? { text: { format: { type: 'json_object' } } } : {}),
    };
  }

  const messages = parseMessages(parameter<unknown>(context, 'messagesJson', index)) ?? [
    ...(system ? [{ role: 'system', content: system }] : []),
    { role: 'user', content: user },
  ];
  return {
    ...extra,
    model,
    messages,
    temperature,
    top_p: topP,
    ...(maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    ...(outputFormat === 'json' ? { response_format: { type: 'json_object' } } : {}),
  };
}

function responseText(payload: unknown): string {
  const direct = getPath(payload, 'output_text');
  if (typeof direct === 'string') return direct;
  const chat = getPath(payload, 'choices.0.message.content');
  if (typeof chat === 'string') return chat;
  if (Array.isArray(chat)) {
    return chat.map((part) => typeof part === 'string' ? part : String((part as IDataObject)?.text ?? '')).join('');
  }
  const output = getPath(payload, 'output');
  if (Array.isArray(output)) {
    const parts: string[] = [];
    for (const item of output) {
      const content = (item as IDataObject)?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        const text = (part as IDataObject)?.text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    if (parts.length > 0) return parts.join('');
  }
  const custom = getPath(payload, 'text') ?? getPath(payload, 'content') ?? getPath(payload, 'data.text');
  return typeof custom === 'string' ? custom : '';
}

function parseOutputJson(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    const match = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (match) return JSON.parse(match[1]);
    throw new Error('LLM response is not valid JSON');
  }
}

export async function executeMyApiLlm(context: IExecuteFunctions): Promise<INodeExecutionData[][]> {
  const items = context.getInputData();
  if (items.length === 0) return [[]];
  const credentials = await context.getCredentials('myApi');
  const baseUrl = String(credentials.baseUrl).replace(/\/+$/, '');
  const headers = {
    ...parseJsonObject(parameter<unknown>(context, 'additionalHeaders', 0), 'Additional Headers JSON'),
    ...credentialHeaders(credentials),
  };
  const retryCount = parameter<number>(context, 'retryCount', 0);
  const timeout = parameter<number>(context, 'timeoutSeconds', 0) * 1000;
  const includeRaw = parameter<boolean>(context, 'includeRaw', 0);
  const continueOnError = parameter<boolean>(context, 'continueOnError', 0);
  const requester = (options: Parameters<IExecuteFunctions['helpers']['httpRequest']>[0]) => context.helpers.httpRequest(options);

  const output = await mapWithConcurrency(items, parameter<number>(context, 'concurrency', 0), async (_item, index) => {
    const started = Date.now();
    const mode = parameter<ApiMode>(context, 'apiMode', index);
    try {
      const outcome = await withRetry(
        () => requester(requestOptions(baseUrl, headers, parameter<string>(context, 'apiPath', index), 'POST', buildBody(context, index, mode), timeout)),
        retryCount,
      );
      const text = responseText(outcome.value);
      const format = parameter<'text' | 'json'>(context, 'outputFormat', index);
      const result: IDataObject = {
        success: true,
        text,
        json: format === 'json' ? parseOutputJson(text) as IDataObject : null,
        model: String(getPath(outcome.value, 'model') ?? parameter<string>(context, 'model', index)),
        usage: (getPath(outcome.value, 'usage') ?? {}) as IDataObject,
        attempts: outcome.attempts,
        durationMs: Date.now() - started,
        ...(includeRaw ? { raw: sanitizeRaw(outcome.value) as IDataObject } : {}),
      };
      return { json: result, pairedItem: { item: index } };
    } catch (error) {
      if (!continueOnError) throw new NodeOperationError(context.getNode(), getErrorMessage(error), { itemIndex: index });
      const retryError = error instanceof RetryError ? error : undefined;
      return {
        json: {
          success: false,
          text: '',
          json: null,
          model: parameter<string>(context, 'model', index),
          usage: {},
          attempts: retryError?.attempts ?? 1,
          durationMs: Date.now() - started,
          error: {
            message: getErrorMessage(error),
            httpStatus: retryError?.httpStatus ?? getHttpStatus(error) ?? null,
            upstreamBody: safeErrorBody(error) ?? null,
          },
        },
        pairedItem: { item: index },
      };
    }
  });
  return [output];
}
