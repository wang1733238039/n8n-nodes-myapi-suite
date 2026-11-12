import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';

import { getErrorMessage, sleep, withRetry } from '../../core/retry';
import { extractImages, extractStatus } from './response';
import type { ExecutionConfig, HttpRequester, ImageResult } from './types';
import { joinUrl } from '../../core/utils';

export class PollingError extends Error {
  constructor(
    message: string,
    public readonly taskId: string,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'PollingError';
  }
}

function replaceTaskId(value: unknown, taskId: string): unknown {
  if (typeof value === 'string') return value.replaceAll('{taskId}', taskId);
  if (Array.isArray(value)) return value.map((item) => replaceTaskId(item, taskId));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([key, item]) => [key, replaceTaskId(item, taskId)]),
    );
  }
  return value;
}

function pollingRequest(taskId: string, config: ExecutionConfig): IHttpRequestOptions {
  const poll = config.polling;
  const url = joinUrl(config.baseUrl, poll.pathTemplate.replaceAll('{taskId}', encodeURIComponent(taskId)));
  const options: IHttpRequestOptions = {
    url,
    method: poll.method,
    headers: { ...config.headers },
    timeout: Math.min(config.timeoutMs, 60_000),
    json: true,
  };
  if (poll.method === 'POST') {
    options.body = replaceTaskId(poll.body, taskId) as IDataObject;
  }
  return options;
}

export async function pollForImages(
  taskId: string,
  config: ExecutionConfig,
  requester: HttpRequester,
  options: {
    wait?: (milliseconds: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<{ images: ImageResult[]; body: unknown; attempts: number }> {
  const wait = options.wait ?? sleep;
  const now = options.now ?? Date.now;
  const started = now();
  let requestAttempts = 0;
  let lastBody: unknown;

  while (now() - started < config.polling.timeoutMs) {
    let response: unknown;
    try {
      const outcome = await withRetry(
        () => requester(pollingRequest(taskId, config)),
        config.retryCount,
      );
      requestAttempts += outcome.attempts;
      response = outcome.value;
      lastBody = response;
    } catch (error) {
      throw new PollingError(`Polling request failed: ${getErrorMessage(error)}`, taskId, true);
    }

    const images = extractImages(response, config.polling.resultPaths);
    const status = extractStatus(response, config.polling.statusPath);
    if (images.length > 0 && (!status || !config.polling.failureStatuses.includes(status))) {
      return { images, body: response, attempts: requestAttempts };
    }
    if (status && config.polling.failureStatuses.includes(status)) {
      throw new PollingError(`Image task failed with status: ${status}`, taskId, false);
    }
    if (status && config.polling.successStatuses.includes(status)) {
      throw new PollingError('Image task completed but returned no image', taskId, false);
    }
    if (status && config.polling.pendingStatuses.length > 0
      && !config.polling.pendingStatuses.includes(status)) {
      throw new PollingError(`Unknown image task status: ${status}`, taskId, false);
    }
    await wait(config.polling.intervalMs);
  }

  const suffix = lastBody ? `; last response: ${JSON.stringify(lastBody).slice(0, 500)}` : '';
  throw new PollingError(`Image task polling timed out after ${config.polling.timeoutMs}ms${suffix}`, taskId, true);
}
