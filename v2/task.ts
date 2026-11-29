import type { ICredentialDataDecryptedObject, IDataObject, IHttpRequestOptions } from 'n8n-workflow';
import FormData from 'form-data';
import { credentialHeaders } from '../core/http';
import { getErrorMessage, getHttpStatus, isRetryableError, sleep, withRetry } from '../core/retry';
import { parseJsonObject, splitCsv } from '../core/utils';
import { apiUrl, getAdapter } from './adapters';
import { Config, Normalized, TaskFault } from './contracts';
import { download, Requester, Source, sourceJson } from './media';

export interface TaskOutcome extends Normalized { state: 'submitted' | 'running' | 'completed'; attempts: number; queryAttempts: number }
function limit(value: unknown, fallback: number, max: number) { const n=Number(value ?? fallback); if (!Number.isFinite(n) || n < 0 || n > max) throw new Error('运行设置数值超出范围'); return n; }
const states = (value: unknown, fallback: string) => splitCsv(value || fallback).map(v => v.toLowerCase());
function state(result: Normalized, c: Config, strict = true): TaskOutcome['state'] {
  const s = result.status;
  const failed = states(c.advanced.failureStatuses, 'failed,failure,error,canceled,cancelled,rejected');
  const pending = states(c.advanced.pendingStatuses, 'submitted,not_start,in_progress,pending,running,processing,process,queued');
  const completed = states(c.advanced.successStatuses, 'success,succeeded,completed');
  if (s && failed.includes(s)) throw new TaskFault('UPSTREAM_FAILED', `上游任务失败：${s}${result.errorMessage ? ` · ${result.errorMessage}` : ''}`, result.taskId);
  if (s && pending.includes(s)) return s === 'submitted' || s === 'queued' || s === 'pending' || s === 'not_start' ? 'submitted' : 'running';
  if (s && !completed.includes(s) && strict) throw new TaskFault('UNKNOWN_STATUS', `无法识别的上游任务状态：${s}`, result.taskId);
  if (result.media.length || (c.kind === 'llm' && result.text)) return 'completed';
  if (s && completed.includes(s)) throw new TaskFault('EMPTY_RESULT', '上游任务显示完成，但没有可用的结果', result.taskId);
  return 'submitted';
}
export function ambiguous(error: unknown): boolean {
  const status = getHttpStatus(error);
  return status === undefined ? isRetryableError(error) : status >= 500 || status === 408;
}
export async function executeTask(c: Config, credentials: ICredentialDataDecryptedObject, input: Source[], request: Requester): Promise<TaskOutcome> {
  const adapter = getAdapter(c.adapter, c.kind);
  if (c.action !== 'wait' && !adapter.async) throw new Error('所选协议仅支持同步生成');
  if (c.action === 'query' && !c.taskId.trim()) throw new Error('查询必须填写已有任务 ID，不会创建新任务');
  const base = String(credentials.baseUrl || '');
  const additional = parseJsonObject(c.advanced.additionalHeaders || '{}', '附加请求头');
  const auth = credentialHeaders(credentials);
  const merged: IDataObject = {};
  // Case-insensitive merge: credentials always take precedence.
  for (const [key, value] of Object.entries({ ...additional, ...auth })) {
    for (const old of Object.keys(merged)) if (old.toLowerCase() === key.toLowerCase()) delete merged[old];
    merged[key] = value;
  }
  const timeout = limit(c.policy.requestTimeoutSeconds, 200, 1800) * 1000;
  const queryRetries = limit(c.policy.queryRetries, 2, 10);
  let queryAttempts = 0;
  const query = async (taskId: string, remainingMs = timeout): Promise<Normalized> => {
    const encoded = encodeURIComponent(taskId);
    const template = String(c.advanced.pollPath || adapter.pollPath || `/v1/${c.kind === 'image' ? 'images' : 'videos'}/tasks/{taskId}`);
    const method = String(c.advanced.pollMethod || 'GET');
    const options: IHttpRequestOptions = { url: apiUrl(base, template.replaceAll('{taskId}', encoded)), method: method as 'GET' | 'POST', headers: merged, json: true, disableFollowRedirect: true, timeout: Math.min(timeout, remainingMs) };
    if (method === 'POST') {
      // Replace values structurally, so task IDs cannot inject JSON.
      const replace = (v: unknown): unknown => typeof v === 'string' ? v.replaceAll('{taskId}', taskId) : Array.isArray(v) ? v.map(replace) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k,x]) => [k,replace(x)])) : v;
      options.body = replace(parseJsonObject(c.advanced.pollBody || '{"id":"{taskId}"}', '查询请求 JSON')) as IDataObject;
    }
    const outcome = await withRetry(async () => { queryAttempts++; return request(options); }, queryRetries);
    const result = adapter.normalize(outcome.value, c); result.taskId = taskId; return result;
  };
  if (c.action === 'query') {
    try { const result = await query(c.taskId); return { ...result, state: state(result, c), attempts: 0, queryAttempts }; }
    catch (error) { if (error instanceof TaskFault) throw error; throw new TaskFault('QUERY_FAILED', getErrorMessage(error), c.taskId, error); }
  }
  if (!c.model.trim()) throw new Error('请配置当前节点的模型名称');
  if (!c.prompt.trim() && !c.advanced.messagesJson) throw new Error('请填写提示词或消息数组');
  if (c.kind === 'image' && c.operation === 'edit' && !input.length) throw new Error('图像编辑需要至少一张参考图');
  const retryPolicy = String(c.policy.submitRetry || 'safe');
  const retries = retryPolicy === 'idempotent' ? limit(c.policy.submitRetries, 1, 5) : 0;
  if (retryPolicy === 'idempotent') {
    const name = String(c.advanced.idempotencyHeader || '');
    if (!name || !c.idempotencyKey.trim()) throw new Error('幂等重试需要供应商支持的 Header 名和稳定的幂等键');
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name) || Object.keys(merged).some(k => k.toLowerCase() === name.toLowerCase())) throw new Error('幂等 Header 不能覆盖连接凭证或附加请求头');
    merged[name] = c.idempotencyKey;
  }
  const path = String(c.advanced.submitPath || adapter.path(c));
  const url = apiUrl(base, path);
  // Download reference images before the potentially billable submit.
  const multipart = c.kind === 'image' && c.operation === 'edit' && String(c.advanced.requestFormat || 'multipart') === 'multipart';
  const materials = multipart ? await Promise.all(input.map(s => download(s, request))) : [];
  let submitted: unknown; let attempts = 0;
  try {
    const outcome = await withRetry(async () => {
      attempts++;
      const body = adapter.body(c, input.map(sourceJson));
      const options: IHttpRequestOptions = { url, method: 'POST', headers: { ...merged }, json: true, disableFollowRedirect: true, timeout };
      if (multipart) {
        const form = new FormData();
        delete body[String(c.advanced.imagesField || 'images')];
        for (const [key, val] of Object.entries(body)) if (val !== undefined && val !== null) form.append(key, typeof val === 'object' ? JSON.stringify(val) : String(val));
        for (const image of materials) form.append(String(c.advanced.multipartImageField || 'image'), image.data, { filename: image.fileName, contentType: image.mimeType });
        options.body = form; options.headers = { ...merged, ...form.getHeaders() };
      } else options.body = body;
      return request(options);
    }, retries);
    submitted = outcome.value;
  } catch (error) {
    if (ambiguous(error)) throw new TaskFault('SUBMISSION_UNKNOWN', '生成请求结果未知：上游可能已接单，已停止自动重提；请先对账或按任务 ID 查询', undefined, error);
    throw error;
  }
  let result: Normalized;
  try { result = adapter.normalize(submitted, c); }
  catch (error) { throw new TaskFault('RESPONSE_MAPPING', '请求已发送，但结果解析失败；请核对结果路径，不要直接重新生成', undefined, error); }
  let phase = state(result, c);
  if (phase === 'completed') return { ...result, state: phase, attempts, queryAttempts };
  if (!adapter.async) throw new TaskFault('EMPTY_RESULT', '同步协议没有返回可用结果', result.taskId);
  if (!result.taskId) throw new TaskFault('SUBMISSION_UNKNOWN', '请求已发送，但没有可查询的任务 ID 或生成结果；请先对账', undefined);
  if (c.action === 'submit') return { ...result, state: phase, attempts, queryAttempts };
  const taskId = result.taskId;
  const deadline = Date.now() + limit(c.policy.waitTimeoutSeconds, 600, 7200) * 1000;
  const interval = limit(c.policy.pollIntervalSeconds, 5, 60) * 1000;
  while (Date.now() < deadline) {
    await sleep(Math.min(interval, Math.max(0, deadline - Date.now())));
    if (Date.now() >= deadline) break;
    try { result = await query(taskId, deadline - Date.now()); phase = state(result, c); }
    catch (error) { if (error instanceof TaskFault) throw error; throw new TaskFault('QUERY_FAILED', getErrorMessage(error), taskId, error); }
    if (phase === 'completed') return { ...result, state: phase, attempts, queryAttempts };
  }
  throw new TaskFault('WAIT_TIMEOUT', '等待生成超时，任务可能仍在执行；保留任务 ID 后使用查询操作', taskId);
}
