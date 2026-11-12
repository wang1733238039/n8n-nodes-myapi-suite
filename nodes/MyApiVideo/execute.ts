import FormData from 'form-data';
import type { IDataObject, IExecuteFunctions, INodeExecutionData, IHttpRequestOptions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { mapWithConcurrency } from '../../core/concurrency';
import { credentialHeaders, joinApiUrl, safeErrorBody } from '../../core/http';
import { getErrorMessage, getHttpStatus, RetryError, sleep, withRetry } from '../../core/retry';
import { bufferToDataUrl, getAllAtPath, getPath, parseJsonObject, sanitizeRaw, splitCsv, statusList } from '../../core/utils';

const DEFAULTS: Record<string, unknown> = {
  operation: 'auto', model: '', prompt: '', imageField: 'image', binaryProperty: '',
  submitPath: '/v1/videos/generations', requestFormat: 'json', imageBodyField: 'image',
  executionMode: 'wait', taskIdPaths: 'task_id,taskId,id,data.task_id,data.taskId,data.id',
  submitResultPaths: 'data.url,url,video_url,videoUrl,data.video_url,data.videoUrl,data[].url,videos[].url',
  pollPath: '/v1/videos/tasks/{taskId}', pollMethod: 'GET', pollBody: '{}', statusPath: 'data.status',
  successStatuses: 'SUCCESS,succeeded,completed', pendingStatuses: 'IN_PROGRESS,NOT_START,PENDING,running,processing,queued',
  failureStatuses: 'FAILURE,failed,error,cancelled,canceled',
  pollResultPaths: 'data.url,url,video_url,videoUrl,data.video_url,data.videoUrl,data[].url,videos[].url',
  pollIntervalSeconds: 5, pollTimeoutSeconds: 900, durationSeconds: 0, aspectRatio: '', size: '', seed: -1,
  extraBody: '{}', additionalHeaders: '{}', concurrency: 2, retryCount: 2, timeoutSeconds: 180,
  continueOnError: false, includeRaw: false,
};

function parameter<T>(context: IExecuteFunctions, name: string, index: number): T {
  return context.getNodeParameter(name, index, DEFAULTS[name]) as T;
}

function taskId(payload: unknown, paths: string[]): string | undefined {
  for (const path of paths) {
    const value = getPath(payload, path);
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return undefined;
}

function videoUrls(payload: unknown, paths: string[]): string[] {
  const urls: string[] = [];
  for (const path of paths) {
    const values = path.includes('[]') ? getAllAtPath(payload, path) : [getPath(payload, path)];
    for (const value of values) {
      if (typeof value === 'string' && /^https?:\/\//i.test(value)) urls.push(value);
      if (value && typeof value === 'object') {
        const url = (value as IDataObject).url ?? (value as IDataObject).video_url ?? (value as IDataObject).videoUrl;
        if (typeof url === 'string') urls.push(url);
      }
    }
    if (urls.length > 0) break;
  }
  return [...new Set(urls)];
}

function replaceTaskId(value: unknown, id: string): unknown {
  if (typeof value === 'string') return value.replaceAll('{taskId}', id);
  if (Array.isArray(value)) return value.map((item) => replaceTaskId(item, id));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, replaceTaskId(item, id)]));
  return value;
}

async function imageValue(context: IExecuteFunctions, index: number): Promise<{ value?: string; buffer?: Buffer; fileName: string; mimeType: string }> {
  const binaryProperty = parameter<string>(context, 'binaryProperty', index).trim();
  if (binaryProperty) {
    const binary = context.getInputData()[index]?.binary?.[binaryProperty];
    if (!binary) throw new Error(`Binary property "${binaryProperty}" was not found`);
    return {
      buffer: await context.helpers.getBinaryDataBuffer(index, binaryProperty),
      fileName: binary.fileName || 'reference.png',
      mimeType: binary.mimeType || 'image/png',
    };
  }
  const field = parameter<string>(context, 'imageField', index);
  const value = getPath(context.getInputData()[index]?.json, field);
  if (typeof value !== 'string' || !value.trim()) return { fileName: 'reference.png', mimeType: 'image/png' };
  return { value: value.trim(), fileName: 'reference.png', mimeType: value.startsWith('data:') ? value.slice(5, value.indexOf(';')) : 'image/png' };
}

async function submitOptions(context: IExecuteFunctions, index: number, baseUrl: string, headers: IDataObject): Promise<IHttpRequestOptions> {
  const image = await imageValue(context, index);
  const operation = parameter<'auto' | 'textToVideo' | 'imageToVideo'>(context, 'operation', index);
  const needsImage = operation === 'imageToVideo' || (operation === 'auto' && (image.value || image.buffer));
  if (operation === 'imageToVideo' && !image.value && !image.buffer) throw new Error('Image to Video requires a reference image');
  const duration = parameter<number>(context, 'durationSeconds', index);
  const seed = parameter<number>(context, 'seed', index);
  const body: IDataObject = {
    ...parseJsonObject(parameter<unknown>(context, 'extraBody', index), 'Extra Body JSON'),
    model: parameter<string>(context, 'model', index),
    prompt: parameter<string>(context, 'prompt', index),
    ...(duration > 0 ? { duration: duration } : {}),
    ...(parameter<string>(context, 'aspectRatio', index) ? { aspect_ratio: parameter<string>(context, 'aspectRatio', index) } : {}),
    ...(parameter<string>(context, 'size', index) ? { size: parameter<string>(context, 'size', index) } : {}),
    ...(seed >= 0 ? { seed } : {}),
  };
  const timeout = parameter<number>(context, 'timeoutSeconds', index) * 1000;
  if (parameter<'json' | 'multipart'>(context, 'requestFormat', index) === 'json') {
    if (needsImage) body[parameter<string>(context, 'imageBodyField', index)] = image.value ?? bufferToDataUrl(image.buffer!, image.mimeType);
    return { url: joinApiUrl(baseUrl, parameter<string>(context, 'submitPath', index)), method: 'POST', headers, body, json: true, timeout };
  }
  const form = new FormData();
  for (const [key, value] of Object.entries(body)) form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  if (needsImage) {
    if (image.buffer) form.append(parameter<string>(context, 'imageBodyField', index), image.buffer, { filename: image.fileName, contentType: image.mimeType });
    else form.append(parameter<string>(context, 'imageBodyField', index), image.value!);
  }
  return { url: joinApiUrl(baseUrl, parameter<string>(context, 'submitPath', index)), method: 'POST', headers: { ...headers, ...form.getHeaders() }, body: form, json: true, timeout };
}

async function poll(context: IExecuteFunctions, index: number, id: string, baseUrl: string, headers: IDataObject, requester: (options: IHttpRequestOptions) => Promise<unknown>): Promise<{ body: unknown; urls: string[]; status: string }> {
  const started = Date.now();
  const timeout = parameter<number>(context, 'pollTimeoutSeconds', index) * 1000;
  const interval = parameter<number>(context, 'pollIntervalSeconds', index) * 1000;
  const success = statusList(parameter<string>(context, 'successStatuses', index));
  const pending = statusList(parameter<string>(context, 'pendingStatuses', index));
  const failure = statusList(parameter<string>(context, 'failureStatuses', index));
  const resultPaths = splitCsv(parameter<string>(context, 'pollResultPaths', index));
  while (Date.now() - started < timeout) {
    const method = parameter<'GET' | 'POST'>(context, 'pollMethod', index);
    const options: IHttpRequestOptions = {
      url: joinApiUrl(baseUrl, parameter<string>(context, 'pollPath', index).replaceAll('{taskId}', encodeURIComponent(id))),
      method, headers, json: true, timeout: Math.min(parameter<number>(context, 'timeoutSeconds', index) * 1000, 60_000),
    };
    if (method === 'POST') options.body = replaceTaskId(parseJsonObject(parameter<unknown>(context, 'pollBody', index), 'Poll Body JSON'), id) as IDataObject;
    const outcome = await withRetry(() => requester(options), parameter<number>(context, 'retryCount', index));
    const body = outcome.value;
    const urls = videoUrls(body, resultPaths);
    const rawStatus = getPath(body, parameter<string>(context, 'statusPath', index));
    const status = rawStatus === undefined ? '' : String(rawStatus).toLowerCase();
    if (urls.length > 0 && !failure.includes(status)) return { body, urls, status: status || 'completed' };
    if (failure.includes(status)) throw new Error(`Video task failed with status ${status}: ${JSON.stringify(body).slice(0, 1000)}`);
    if (success.includes(status)) throw new Error(`Video task completed but returned no video URL: ${JSON.stringify(body).slice(0, 1000)}`);
    if (status && pending.length > 0 && !pending.includes(status)) throw new Error(`Unknown video task status: ${status}`);
    await sleep(interval);
  }
  throw new Error(`Video task polling timed out after ${timeout}ms`);
}

export async function executeMyApiVideo(context: IExecuteFunctions): Promise<INodeExecutionData[][]> {
  const items = context.getInputData();
  if (items.length === 0) return [[]];
  const credentials = await context.getCredentials('myApi');
  const baseUrl = String(credentials.baseUrl).replace(/\/+$/, '');
  const headers = { ...parseJsonObject(parameter<unknown>(context, 'additionalHeaders', 0), 'Additional Headers JSON'), ...credentialHeaders(credentials) };
  const requester = (options: IHttpRequestOptions) => context.helpers.httpRequest(options);
  const continueOnError = parameter<boolean>(context, 'continueOnError', 0);
  const includeRaw = parameter<boolean>(context, 'includeRaw', 0);

  const results = await mapWithConcurrency(items, parameter<number>(context, 'concurrency', 0), async (_item, index) => {
    const started = Date.now();
    let id: string | undefined;
    try {
      const submitted = await withRetry(() => submitOptions(context, index, baseUrl, headers).then(requester), parameter<number>(context, 'retryCount', index));
      const idPaths = splitCsv(parameter<string>(context, 'taskIdPaths', index));
      const directUrls = videoUrls(submitted.value, splitCsv(parameter<string>(context, 'submitResultPaths', index)));
      id = taskId(submitted.value, idPaths);
      if (directUrls.length > 0) return { json: { success: true, taskId: id ?? null, status: 'completed', videoUrl: directUrls[0], videos: directUrls.map((url) => ({ url })), attempts: submitted.attempts, durationMs: Date.now() - started, ...(includeRaw ? { raw: sanitizeRaw(submitted.value) } : {}) } as IDataObject, pairedItem: { item: index } };
      if (!id) throw new Error('Video API returned neither a video URL nor a task ID');
      if (parameter<'wait' | 'submitOnly'>(context, 'executionMode', index) === 'submitOnly') return { json: { success: true, taskId: id, status: 'submitted', videoUrl: null, videos: [], attempts: submitted.attempts, durationMs: Date.now() - started, ...(includeRaw ? { raw: sanitizeRaw(submitted.value) } : {}) } as IDataObject, pairedItem: { item: index } };
      const completed = await poll(context, index, id, baseUrl, headers, requester);
      return { json: { success: true, taskId: id, status: completed.status, videoUrl: completed.urls[0], videos: completed.urls.map((url) => ({ url })), attempts: submitted.attempts, durationMs: Date.now() - started, ...(includeRaw ? { raw: sanitizeRaw(completed.body) } : {}) } as IDataObject, pairedItem: { item: index } };
    } catch (error) {
      if (!continueOnError) throw new NodeOperationError(context.getNode(), getErrorMessage(error), { itemIndex: index });
      const retryError = error instanceof RetryError ? error : undefined;
      return { json: { success: false, taskId: id ?? null, status: 'failed', videoUrl: null, videos: [], durationMs: Date.now() - started, error: { message: getErrorMessage(error), httpStatus: retryError?.httpStatus ?? getHttpStatus(error) ?? null, upstreamBody: safeErrorBody(error) ?? null } } as IDataObject, pairedItem: { item: index } };
    }
  });
  return [results];
}
