import FormData from 'form-data';
import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';

import { withRetry } from '../../core/retry';
import { extractImages, extractTaskId } from './response';
import type {
  ExecutionConfig,
  HttpRequester,
  ImageSource,
  ImageTask,
  Operation,
  SubmittedTask,
} from './types';
import { bufferToDataUrl, fileNameFromUrl, joinUrl, parseDataUrl, detectMimeType } from '../../core/utils';

export function resolveOperation(task: ImageTask, requested: Operation): Exclude<Operation, 'auto'> {
  if (requested !== 'auto') return requested;
  return task.images.length > 0 ? 'imageToImage' : 'textToImage';
}

function taskBody(task: ImageTask): IDataObject {
  return {
    ...task.extraBody,
    model: task.model,
    prompt: task.prompt,
    ...(task.negativePrompt ? { negative_prompt: task.negativePrompt } : {}),
    ...(task.size ? { size: task.size } : {}),
    ...(task.aspectRatio ? { aspect_ratio: task.aspectRatio } : {}),
    ...(task.n !== undefined ? { n: task.n } : {}),
    ...(task.seed !== undefined ? { seed: task.seed } : {}),
    ...(task.responseFormat ? { response_format: task.responseFormat } : {}),
  };
}

function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return Buffer.from(value, 'binary');
  throw new Error('Image download did not return binary data');
}

async function sourceAsBuffer(source: ImageSource, requester: HttpRequester): Promise<{
  data: Buffer;
  fileName: string;
  mimeType: string;
}> {
  if (source.kind === 'binary') return source;
  if (source.kind === 'dataUrl') {
    const parsed = parseDataUrl(source.value);
    return {
      data: parsed.data,
      mimeType: source.mimeType || parsed.mimeType,
      fileName: source.fileName || 'image.png',
    };
  }

  const downloaded = await requester({
    url: source.value,
    method: 'GET',
    encoding: 'arraybuffer',
    returnFullResponse: true,
    timeout: 60_000,
  });
  const full = downloaded && typeof downloaded === 'object' && 'body' in downloaded
    ? downloaded as { body: unknown; headers?: Record<string, unknown> }
    : { body: downloaded, headers: {} };
  const data = toBuffer(full.body);
  const headerMime = String(full.headers?.['content-type'] ?? full.headers?.['Content-Type'] ?? '');
  const fileName = source.fileName || fileNameFromUrl(source.value);
  return {
    data,
    mimeType: source.mimeType || detectMimeType(data, fileName, headerMime),
    fileName,
  };
}

function sourceAsJson(source: ImageSource): string {
  if (source.kind === 'url' || source.kind === 'dataUrl') return source.value;
  return bufferToDataUrl(source.data, source.mimeType);
}

export async function buildRequestOptions(
  task: ImageTask,
  operation: Exclude<Operation, 'auto'>,
  config: ExecutionConfig,
  requester: HttpRequester,
): Promise<IHttpRequestOptions> {
  const url = joinUrl(
    config.baseUrl,
    operation === 'textToImage' ? config.generationPath : config.editPath,
  );
  const common: IHttpRequestOptions = {
    url,
    method: 'POST',
    headers: { ...config.headers },
    timeout: config.timeoutMs,
    json: true,
  };

  if (operation === 'textToImage') {
    return { ...common, body: taskBody(task) };
  }

  if (config.imageRequestFormat === 'json') {
    return {
      ...common,
      body: {
        ...taskBody(task),
        [config.jsonImagesField]: task.images.map(sourceAsJson),
      },
    };
  }

  const form = new FormData();
  for (const [key, value] of Object.entries(taskBody(task))) {
    if (value === undefined || value === null) continue;
    form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  for (const source of task.images) {
    const image = await sourceAsBuffer(source, requester);
    form.append('image', image.data, {
      filename: image.fileName,
      contentType: image.mimeType,
    });
  }
  return {
    ...common,
    headers: { ...config.headers, ...form.getHeaders() },
    body: form,
  };
}

export async function submitTask(
  task: ImageTask,
  operation: Exclude<Operation, 'auto'>,
  config: ExecutionConfig,
  requester: HttpRequester,
): Promise<SubmittedTask> {
  const outcome = await withRetry(async () => {
    // Rebuild the request on each attempt because multipart streams cannot be reused.
    const options = await buildRequestOptions(task, operation, config, requester);
    return requester(options);
  }, config.retryCount);

  return {
    body: outcome.value,
    images: extractImages(outcome.value, config.resultPaths),
    taskId: extractTaskId(outcome.value, config.taskIdPaths),
    attempts: outcome.attempts,
  };
}
