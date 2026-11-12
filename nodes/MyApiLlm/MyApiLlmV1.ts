import type { IExecuteFunctions, INodeExecutionData, INodeType, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { executeMyApiLlm } from './execute';

export class MyApiLlmV1 implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'MyAPI LLM',
    name: 'myApiLlm',
    icon: 'fa:comment-dots',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["model"]}}',
    description: '调用 OpenAI 兼容语言模型接口，支持批量并发、重试和 JSON 输出',
    defaults: { name: 'MyAPI LLM' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'myApi', required: true }],
    properties: [
      {
        displayName: 'API Mode',
        name: 'apiMode',
        type: 'options',
        options: [
          { name: 'Chat Completions', value: 'chat' },
          { name: 'Responses', value: 'responses' },
          { name: 'Custom JSON', value: 'custom' },
        ],
        default: 'chat',
      },
      {
        displayName: 'API Path',
        name: 'apiPath',
        type: 'string',
        default: '/v1/chat/completions',
        required: true,
      },
      {
        displayName: 'Model',
        name: 'model',
        type: 'string',
        default: '',
        required: true,
        placeholder: 'gpt-4.1-mini',
      },
      {
        displayName: 'System Prompt',
        name: 'systemPrompt',
        type: 'string',
        typeOptions: { rows: 4 },
        default: '',
        displayOptions: { show: { apiMode: ['chat', 'responses'] } },
      },
      {
        displayName: 'User Prompt',
        name: 'userPrompt',
        type: 'string',
        typeOptions: { rows: 6 },
        default: '={{$json.prompt}}',
        displayOptions: { show: { apiMode: ['chat', 'responses'] } },
      },
      {
        displayName: 'Messages JSON',
        name: 'messagesJson',
        type: 'json',
        default: '',
        description: 'Optional messages array; when provided it replaces System/User Prompt',
        displayOptions: { show: { apiMode: ['chat'] } },
      },
      {
        displayName: 'Temperature',
        name: 'temperature',
        type: 'number',
        default: 0.7,
        typeOptions: { minValue: 0, maxValue: 2, numberPrecision: 2 },
        displayOptions: { show: { apiMode: ['chat', 'responses'] } },
      },
      {
        displayName: 'Top P',
        name: 'topP',
        type: 'number',
        default: 1,
        typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
        displayOptions: { show: { apiMode: ['chat', 'responses'] } },
      },
      {
        displayName: 'Max Tokens',
        name: 'maxTokens',
        type: 'number',
        default: 0,
        description: '0 means omit',
        typeOptions: { minValue: 0 },
        displayOptions: { show: { apiMode: ['chat', 'responses'] } },
      },
      {
        displayName: 'Output Format',
        name: 'outputFormat',
        type: 'options',
        options: [
          { name: 'Text', value: 'text' },
          { name: 'JSON Object', value: 'json' },
        ],
        default: 'text',
      },
      {
        displayName: 'Extra Body JSON',
        name: 'extraBody',
        type: 'json',
        default: '{}',
      },
      {
        displayName: 'Additional Headers JSON',
        name: 'additionalHeaders',
        type: 'json',
        default: '{}',
      },
      {
        displayName: 'Concurrency',
        name: 'concurrency',
        type: 'number',
        default: 3,
        typeOptions: { minValue: 1, maxValue: 20 },
      },
      {
        displayName: 'Retry Count',
        name: 'retryCount',
        type: 'number',
        default: 2,
        typeOptions: { minValue: 0, maxValue: 10 },
      },
      {
        displayName: 'Request Timeout (Seconds)',
        name: 'timeoutSeconds',
        type: 'number',
        default: 180,
        typeOptions: { minValue: 5, maxValue: 1800 },
      },
      {
        displayName: 'Continue on Error',
        name: 'continueOnError',
        type: 'boolean',
        default: false,
      },
      {
        displayName: 'Include Sanitized Raw Response',
        name: 'includeRaw',
        type: 'boolean',
        default: false,
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    return executeMyApiLlm(this);
  }
}
