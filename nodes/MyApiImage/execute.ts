import type {
  IBinaryKeyData,
  ICredentialDataDecryptedObject,
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { mapWithConcurrency } from '../../core/concurrency';
import { normalizeTasks, type TaskDefaults } from './input';
import { pollForImages, PollingError } from './polling';
import { getErrorMessage, getHttpStatus, isRetryableError, RetryError } from '../../core/retry';
import { resolveOperation, submitTask } from './request';
import { normalizeResultPaths, normalizeTaskIdPaths } from './response';
import type {
  ExecutionConfig,
  FailureMode,
  HttpRequester,
  ImageResult,
  ImageTask,
  NormalizedError,
  Operation,
  OutputMode,
  TaskFailure,
  TaskResult,
  TaskSuccess,
} from './types';
import {
  fileNameFromUrl,
  parseJsonObject,
  sanitizeRaw,
  splitCsv,
  statusList,
} from '../../core/utils';
import { credentialHeaders, safeErrorBody } from '../../core/http';

const PARAMETER_DEFAULTS: Record<string, unknown> = {
  operation: 'auto',
  inputMode: 'items',
  tasksField: 'tasks',
  model: '',
  prompt: '',
  imagesField: 'images',
  binaryProperties: '',
  generationPath: '/v1/images/generations',
  editPath: '/v1/images/edits',
  imageRequestFormat: 'multipart',
  jsonImagesField: 'images',
  responseMode: 'auto',
  resultPaths: 'data[],images[],output[],data.data[],data.images[],data.output[]',
  taskIdPaths: 'task_id,taskId,id,data.task_id,data.taskId,data.id',
  pollPath: '/v1/images/tasks/{taskId}',
  pollMethod: 'GET',
  pollBody: '{}',
  statusPath: 'data.status',
  successStatuses: 'SUCCESS,succeeded,completed',
  pendingStatuses: 'IN_PROGRESS,NOT_START,PENDING,running,processing,queued',
  failureStatuses: 'FAILURE,failed,error,cancelled,canceled',
  pollResultPaths: 'data[],images[],output[],data.data[],data.images[],data.output[]',
  pollIntervalSeconds: 5,
  pollTimeoutSeconds: 300,
  negativePrompt: '',
  size: '',
  aspectRatio: '',
  imageCount: 1,
  seed: -1,
  responseFormat: 'url',
  extraBody: '{}',
  additionalHeaders: '{}',
  concurrency: 3,
  retryCount: 2,
  timeoutSeconds: 200,
  failureMode: 'failAll',
  outputMode: 'url',
  includeRaw: false,
};

function parameter<T>(context: IExecuteFunctions, name: string, index = 0): T {
  return context.getNodeParameter(name, index, PARAMETER_DEFAULTS[name]) as T;
}

function buildTaskDefaults(context: IExecuteFunctions, index: number): TaskDefaults {
  const seed = parameter<number>(context, 'seed', index);
  return {
    prompt: parameter<string>(context, 'prompt', index),
    model: parameter<string>(context, 'model', index),
    imagesField: parameter<string>(context, 'imagesField', index),
    binaryProperties: splitCsv(parameter<string>(context, 'binaryProperties', index)),
    negativePrompt: parameter<string>(context, 'negativePrompt', index) || undefined,
    size: parameter<string>(context, 'size', index) || undefined,
    aspectRatio: parameter<string>(context, 'aspectRatio', index) || undefined,
    n: parameter<number>(context, 'imageCount', index),
    seed: seed >= 0 ? seed : undefined,
    responseFormat: parameter<string>(context, 'responseFormat', index) || undefined,
    extraBody: parseJsonObject(parameter<unknown>(context, 'extraBody', index), 'Extra Body JSON'),
  };
}

function buildExecutionConfig(
  context: IExecuteFunctions,
  credentials: ICredentialDataDecryptedObject,
): ExecutionConfig {
  const additionalHeaders = parseJsonObject(
    parameter<unknown>(context, 'additionalHeaders'),
    'Additional Headers JSON',
  );
  const resultPaths = normalizeResultPaths(parameter<string>(context, 'resultPaths'));
  const taskIdPaths = normalizeTaskIdPaths(parameter<string>(context, 'taskIdPaths'));
  const pollResultPaths = normalizeResultPaths(parameter<string>(context, 'pollResultPaths'));

  return {
    baseUrl: String(credentials.baseUrl).replace(/\/+$/, ''),
    headers: { ...additionalHeaders, ...credentialHeaders(credentials) },
    generationPath: parameter<string>(context, 'generationPath'),
    editPath: parameter<string>(context, 'editPath'),
    imageRequestFormat: parameter<ExecutionConfig['imageRequestFormat']>(context, 'imageRequestFormat'),
    jsonImagesField: parameter<string>(context, 'jsonImagesField'),
    responseMode: parameter<ExecutionConfig['responseMode']>(context, 'responseMode'),
    outputMode: parameter<OutputMode>(context, 'outputMode'),
    failureMode: parameter<FailureMode>(context, 'failureMode'),
    timeoutMs: parameter<number>(context, 'timeoutSeconds') * 1000,
    retryCount: parameter<number>(context, 'retryCount'),
    includeRaw: parameter<boolean>(context, 'includeRaw'),
    resultPaths,
    taskIdPaths,
    polling: {
      pathTemplate: parameter<string>(context, 'pollPath'),
      method: parameter<'GET' | 'POST'>(context, 'pollMethod'),
      body: parseJsonObject(parameter<unknown>(context, 'pollBody'), 'Poll Body JSON'),
      intervalMs: parameter<number>(context, 'pollIntervalSeconds') * 1000,
      timeoutMs: parameter<number>(context, 'pollTimeoutSeconds') * 1000,
      statusPath: parameter<string>(context, 'statusPath'),
      successStatuses: statusList(parameter<string>(context, 'successStatuses')),
      pendingStatuses: statusList(parameter<string>(context, 'pendingStatuses')),
      failureStatuses: statusList(parameter<string>(context, 'failureStatuses')),
      resultPaths: pollResultPaths,
      taskIdPaths,
    },
  };
}

function errorType(error: unknown, status?: number): string {
  if (error instanceof PollingError) return 'POLLING_ERROR';
  if (status === 401 || status === 403) return 'AUTH_ERROR';
  if (status === 429) return 'RATE_LIMIT_ERROR';
  if (status !== undefined) return 'HTTP_ERROR';
  return 'REQUEST_ERROR';
}

function normalizedError(error: unknown, taskId?: string): NormalizedError {
  const retryError = error instanceof RetryError ? error : undefined;
  const status = retryError?.httpStatus ?? getHttpStatus(error);
  return {
    type: errorType(error, status),
    message: getErrorMessage(error),
    ...(status !== undefined ? { httpStatus: status } : {}),
    retryable: error instanceof PollingError
      ? error.retryable
      : retryError?.retryable ?? isRetryableError(error),
    attempts: retryError?.attempts ?? 1,
    ...(taskId ? { taskId } : {}),
    ...(safeErrorBody(error) !== undefined ? { upstreamBody: safeErrorBody(error) } : {}),
  };
}

async function processTask(
  task: ImageTask,
  requestedOperation: Operation,
  config: ExecutionConfig,
  requester: HttpRequester,
): Promise<TaskResult> {
  const started = Date.now();
  let taskId: string | undefined;
  let raw: unknown;
  let attempts = 1;

  try {
    const operation = resolveOperation(task, requestedOperation);
    if (operation === 'imageToImage' && task.images.length === 0) {
      throw new Error('Image to Image requires at least one reference image');
    }
    const submitted = await submitTask(task, operation, config, requester);
    raw = submitted.body;
    attempts = submitted.attempts;
    taskId = submitted.taskId;

    if (submitted.images.length > 0 && config.responseMode !== 'async') {
      const success: TaskSuccess = {
        success: true,
        index: task.index,
        sourceItemIndex: task.sourceItemIndex,
        model: task.model,
        images: submitted.images,
        attempts,
        durationMs: Date.now() - started,
        ...(config.includeRaw ? { raw: sanitizeRaw(raw) } : {}),
      };
      return success;
    }
    if (config.responseMode === 'sync') {
      throw new Error('Synchronous response did not contain an image');
    }
    if (!taskId) {
      throw new Error('Response contained neither an image nor a task ID');
    }

    const polled = await pollForImages(taskId, config, requester);
    raw = polled.body;
    const success: TaskSuccess = {
      success: true,
      index: task.index,
      sourceItemIndex: task.sourceItemIndex,
      taskId,
      model: task.model,
      images: polled.images,
      attempts,
      durationMs: Date.now() - started,
      ...(config.includeRaw ? { raw: sanitizeRaw(raw) } : {}),
    };
    return success;
  } catch (error) {
    const failure: TaskFailure = {
      success: false,
      index: task.index,
      sourceItemIndex: task.sourceItemIndex,
      ...(taskId ? { taskId } : {}),
      model: task.model,
      images: [],
      attempts: error instanceof RetryError ? error.attempts : attempts,
      durationMs: Date.now() - started,
      error: normalizedError(error, taskId),
      ...(config.includeRaw && raw !== undefined ? { raw: sanitizeRaw(raw) } : {}),
    };
    return failure;
  }
}

function bufferFromResponse(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return Buffer.from(value, 'binary');
  throw new Error('Image download did not return binary data');
}

async function imageBinary(
  context: IExecuteFunctions,
  requester: HttpRequester,
  image: ImageResult,
  index: number,
) {
  if (image.b64Json) {
    return context.helpers.prepareBinaryData(
      Buffer.from(image.b64Json, 'base64'),
      `image_${index}.png`,
      'image/png',
    );
  }
  if (!image.url) throw new Error('Image result contains no URL or Base64 data');
  const response = await requester({
    url: image.url,
    method: 'GET',
    encoding: 'arraybuffer',
    timeout: 60_000,
  });
  return context.helpers.prepareBinaryData(
    bufferFromResponse(response),
    fileNameFromUrl(image.url, `image_${index}.png`),
    'image/png',
  );
}

async function outputItem(
  context: IExecuteFunctions,
  requester: HttpRequester,
  result: TaskResult,
  outputMode: OutputMode,
): Promise<INodeExecutionData> {
  if (!result.success) {
    return {
      json: {
        success: false,
        index: result.index,
        taskId: result.taskId ?? null,
        model: result.model,
        images: [],
        attempts: result.attempts,
        durationMs: result.durationMs,
      error: result.error as unknown as IDataObject,
        ...(result.raw !== undefined ? { raw: result.raw as IDataObject } : {}),
      },
      pairedItem: { item: result.sourceItemIndex },
    };
  }

  const binary: IBinaryKeyData = {};
  const images: IDataObject[] = [];
  for (let index = 0; index < result.images.length; index += 1) {
    const image = result.images[index];
    const property = `image_${index}`;
    const shouldMaterialize = outputMode !== 'url' || !image.url;
    if (shouldMaterialize) binary[property] = await imageBinary(context, requester, image, index);
    images.push({
      ...(outputMode !== 'binary' && image.url ? { url: image.url } : {}),
      ...(shouldMaterialize ? { binaryProperty: property } : {}),
      ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : {}),
    });
  }

  return {
    json: {
      success: true,
      index: result.index,
      taskId: result.taskId ?? null,
      model: result.model,
      images,
      attempts: result.attempts,
      durationMs: result.durationMs,
      error: null,
      ...(result.raw !== undefined ? { raw: result.raw as IDataObject } : {}),
    },
    ...(Object.keys(binary).length > 0 ? { binary } : {}),
    pairedItem: { item: result.sourceItemIndex },
  };
}

function failureSummary(results: TaskResult[]): string {
  return results
    .filter((result): result is TaskFailure => !result.success)
    .map((result) => `#${result.index}: ${result.error.message}`)
    .join('; ')
    .slice(0, 1500);
}

export async function executeMyApiImage(
  context: IExecuteFunctions,
): Promise<INodeExecutionData[][]> {
  const items = context.getInputData();
  if (items.length === 0) return [[]];

  const credentials = await context.getCredentials('myApi');
  const config = buildExecutionConfig(context, credentials);
  const inputMode = parameter<'items' | 'taskArray'>(context, 'inputMode');
  const tasks = await normalizeTasks(
    context,
    items,
    inputMode,
    parameter<string>(context, 'tasksField'),
    (index) => buildTaskDefaults(context, index),
  );
  const requestedOperation = parameter<Operation>(context, 'operation');
  const concurrency = parameter<number>(context, 'concurrency');
  const requester: HttpRequester = (options) => context.helpers.httpRequest(options);

  const results = await mapWithConcurrency(
    tasks,
    concurrency,
    (task) => processTask(task, requestedOperation, config, requester),
  );
  const failures = results.filter((result) => !result.success).length;
  if (
    (config.failureMode === 'failAny' && failures > 0)
    || (config.failureMode === 'failAll' && failures === results.length && results.length > 0)
  ) {
    throw new NodeOperationError(
      context.getNode(),
      `Image generation failed: ${failureSummary(results)}`,
    );
  }

  return [await Promise.all(
    results.map((result) => outputItem(context, requester, result, config.outputMode)),
  )];
}
