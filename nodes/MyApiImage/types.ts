import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';

export type Operation = 'auto' | 'textToImage' | 'imageToImage';
export type ResponseMode = 'auto' | 'sync' | 'async';
export type OutputMode = 'url' | 'binary' | 'both';
export type FailureMode = 'failAny' | 'continuePartial' | 'failAll';
export type ImageRequestFormat = 'multipart' | 'json';

export type ImageSource =
  | { kind: 'url'; value: string; fileName?: string; mimeType?: string }
  | { kind: 'dataUrl'; value: string; fileName?: string; mimeType?: string }
  | { kind: 'binary'; data: Buffer; fileName: string; mimeType: string };

export interface ImageTask {
  index: number;
  sourceItemIndex: number;
  prompt: string;
  model: string;
  images: ImageSource[];
  negativePrompt?: string;
  size?: string;
  aspectRatio?: string;
  n?: number;
  seed?: number;
  responseFormat?: string;
  extraBody: IDataObject;
}

export interface ImageResult {
  url?: string;
  b64Json?: string;
  revisedPrompt?: string;
}

export interface NormalizedError {
  type: string;
  message: string;
  httpStatus?: number;
  retryable: boolean;
  attempts: number;
  taskId?: string;
  upstreamBody?: unknown;
}

export interface TaskSuccess {
  success: true;
  index: number;
  sourceItemIndex: number;
  taskId?: string;
  model: string;
  images: ImageResult[];
  attempts: number;
  durationMs: number;
  raw?: unknown;
}

export interface TaskFailure {
  success: false;
  index: number;
  sourceItemIndex: number;
  taskId?: string;
  model: string;
  images: [];
  attempts: number;
  durationMs: number;
  error: NormalizedError;
  raw?: unknown;
}

export type TaskResult = TaskSuccess | TaskFailure;

export interface PollingConfig {
  pathTemplate: string;
  method: 'GET' | 'POST';
  body: IDataObject;
  intervalMs: number;
  timeoutMs: number;
  statusPath: string;
  successStatuses: string[];
  pendingStatuses: string[];
  failureStatuses: string[];
  resultPaths: string[];
  taskIdPaths: string[];
}

export interface ExecutionConfig {
  baseUrl: string;
  headers: IDataObject;
  generationPath: string;
  editPath: string;
  imageRequestFormat: ImageRequestFormat;
  jsonImagesField: string;
  responseMode: ResponseMode;
  outputMode: OutputMode;
  failureMode: FailureMode;
  timeoutMs: number;
  retryCount: number;
  includeRaw: boolean;
  resultPaths: string[];
  taskIdPaths: string[];
  polling: PollingConfig;
}

export type HttpRequester = (options: IHttpRequestOptions) => Promise<unknown>;

export interface SubmittedTask {
  body: unknown;
  images: ImageResult[];
  taskId?: string;
  attempts: number;
}

export interface RetryOutcome<T> {
  value: T;
  attempts: number;
}
