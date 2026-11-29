import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { mapWithConcurrency } from '../core/concurrency';
import { getErrorMessage, getHttpStatus } from '../core/retry';
import { parseJsonObject, sanitizeRaw } from '../core/utils';
import { Config, Kind, redact, Result, TaskFault } from './contracts';
import { outputMedia, sources } from './media';
import { executeTask } from './task';

function config(context: IExecuteFunctions, kind: Kind, index: number): Config {
  const get = (name: string, fallback: unknown = '') => context.getNodeParameter(name, index, fallback);
  const options = parseJsonObject(get('options', {}), '生成选项');
  const body: IDataObject = {};
  const names = kind === 'llm' ? ['temperature', 'top_p', 'max_tokens'] : kind === 'image' ? ['size', 'aspect_ratio', 'n', 'seed', 'negative_prompt', 'response_format'] : ['duration', 'aspect_ratio', 'size', 'seed', 'generate_audio', 'video_mode'];
  for (const key of names) { const val = options[key]; if (val !== undefined && val !== '' && val !== null && !(key === 'seed' && Number(val) < 0)) body[key] = val; }
  const adapter = String(get('adapter', kind === 'llm' ? 'chat' : kind === 'image' ? 'images-compatible' : 'video-task'));
  if (kind === 'llm' && adapter === 'responses' && body.max_tokens !== undefined) { body.max_output_tokens = body.max_tokens; delete body.max_tokens; }
  if (kind === 'llm' && options.outputFormat === 'json') {
    if (adapter === 'responses') body.text = { format: { type: 'json_object' } };
    else body.response_format = { type: 'json_object' };
  }
  return {
    kind, adapter, action: String(get('taskAction', 'wait')) as Config['action'],
    model: String(get('model', '')), prompt: String(get('prompt', '')), systemPrompt: String(get('systemPrompt', '')),
    operation: String(get('operation', kind === 'image' ? 'edit' : 'generate')), images: get('references', []),
    outputMode: String(get('outputMode', 'url')), options: body, advanced: parseJsonObject(get('advanced', {}), '协议设置'),
    policy: parseJsonObject(get('execution', {}), '运行设置'), requestId: String(get('requestId', `${context.getExecutionId()}:${index}`)),
    taskId: String(get('existingTaskId', '')), idempotencyKey: String(get('idempotencyKey', '')),
  };
}

export async function executeV2(context: IExecuteFunctions, kind: Kind): Promise<INodeExecutionData[][]> {
  const items = context.getInputData();
  if (!items.length) return [[]];
  const credentials = await context.getCredentials('myApi');
  const secrets = [String(credentials.apiKey || ''), ...Object.values(parseJsonObject(credentials.commonHeaders || '{}', '公共请求头')).filter(v => typeof v === 'string').map(String)];
  const firstPolicy = parseJsonObject(context.getNodeParameter('execution', 0, {}), '运行设置');
  const concurrency = Number(firstPolicy.concurrency ?? (kind === 'video' ? 2 : 3));
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20) throw new NodeOperationError(context.getNode(), '并发必须为 1–20 的整数');
  const request = (options: Parameters<IExecuteFunctions['helpers']['httpRequest']>[0]) => context.helpers.httpRequest(options);
  const output = await mapWithConcurrency(items, concurrency, async (item, index): Promise<INodeExecutionData> => {
    const started = Date.now(); let c: Config | undefined;
    try {
      c = config(context, kind, index);
      if (!['wait', 'submit', 'query'].includes(c.action)) throw new Error('不支持的任务操作');
      const references = c.action === 'query' || (kind === 'image' && c.operation === 'generate') ? [] : await sources(context, item, index, c.images);
      const outcome = await executeTask(c, credentials, references, request);
      let binary: INodeExecutionData['binary'];
      let data: Record<string, unknown>;
      if (kind === 'llm') {
        let parsed: unknown = null;
        const opts = parseJsonObject(context.getNodeParameter('options', index, {}), '生成选项');
        if (opts.outputFormat === 'json') {
          const text = String(outcome.text || '').replace(/^```(?:json)?\s*|\s*```$/g, '');
          try { parsed = JSON.parse(text); } catch { throw new TaskFault('INVALID_JSON', '模型返回的文本不是有效 JSON'); }
        }
        data = { text: outcome.text || '', json: parsed, usage: outcome.usage || {} };
      } else if (kind === 'image') {
        try { const output = await outputMedia(context, request, outcome.media, c.outputMode); data = { images: output.media }; binary = output.binary; }
        catch (error) { throw new TaskFault('MEDIA_OUTPUT_FAILED', getErrorMessage(error), outcome.taskId, error); }
      } else data = { videos: outcome.media };
      const result: Result = { contractVersion: 2, kind, success: true, status: outcome.state, taskId: outcome.taskId || null, model: c.model, data, meta: { requestId: c.requestId, adapter: c.adapter, attempts: outcome.attempts, queryAttempts: outcome.queryAttempts, durationMs: Date.now() - started, ...(c.policy.includeRaw ? { raw: sanitizeRaw(outcome.raw) } : {}) }, error: null };
      return { json: redact(result, secrets) as IDataObject, ...(binary && Object.keys(binary).length ? { binary } : {}), pairedItem: { item: index } };
    } catch (error) {
      const fault = error instanceof TaskFault ? error : undefined;
      const result: Result = { contractVersion: 2, kind, success: false, status: fault?.code === 'SUBMISSION_UNKNOWN' ? 'submission_unknown' : fault?.code === 'WAIT_TIMEOUT' ? 'timeout' : 'failed', taskId: fault?.taskId || (c?.action === 'query' ? c.taskId : null) || null, model: c?.model || '', data: kind === 'llm' ? { text: '', json: null, usage: {} } : { [kind === 'image' ? 'images' : 'videos']: [] }, meta: { requestId: c?.requestId || `${index}`, durationMs: Date.now() - started }, error: { code: fault?.code || 'REQUEST_FAILED', message: getErrorMessage(error), httpStatus: getHttpStatus(fault?.cause || error) || null, retryable: fault?.code === 'QUERY_FAILED', ...(fault?.cause ? { detail: getErrorMessage(fault.cause) } : {}) } };
      const safe = redact(result, secrets) as unknown as Result;
      if (c?.policy.failureMode !== 'continue' && !context.continueOnFail()) throw new NodeOperationError(context.getNode(), `${safe.error?.message}${safe.taskId ? ` · taskId=${safe.taskId}` : ''}`, { itemIndex: index, description: JSON.stringify(safe) });
      return { json: safe as unknown as IDataObject, pairedItem: { item: index } };
    }
  });
  return [output];
}
