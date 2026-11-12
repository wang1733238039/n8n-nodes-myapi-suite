export interface RetryOutcome<T> {
  value: T;
  attempts: number;
}

const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_PATTERNS = [
  'sslerror',
  'ssl eof',
  'connection reset',
  'connection aborted',
  'max retries exceeded',
  'remote disconnected',
  'broken pipe',
  'connecttimeout',
  'readtimeout',
  'timed out',
  'timeout',
  'temporarily unavailable',
  'service unavailable',
  'bad gateway',
  'gateway timeout',
  'too many requests',
  'fetch failed',
  'socket hang up',
];
const NON_RETRYABLE_PATTERNS = [
  'invalid api key',
  'unauthorized',
  'forbidden',
  'permission denied',
  'insufficient balance',
  '余额不足',
  '内容违规',
  'content policy',
  'invalid parameter',
  '参数错误',
];

export function getHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as Record<string, unknown>;
  const direct = candidate.httpStatus ?? candidate.statusCode ?? candidate.status;
  if (typeof direct === 'number') return direct;
  const response = candidate.response;
  if (response && typeof response === 'object') {
    const status = (response as Record<string, unknown>).status
      ?? (response as Record<string, unknown>).statusCode;
    if (typeof status === 'number') return status;
  }
  return undefined;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    const value = error as Record<string, unknown>;
    const body = value?.body ?? (value?.response as Record<string, unknown> | undefined)?.body;
    if (body !== undefined) return `${JSON.stringify(error)}; upstream body: ${JSON.stringify(body)}`;
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function isRetryableError(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status !== undefined) return RETRYABLE_HTTP_STATUS.has(status);

  const message = getErrorMessage(error).toLowerCase();
  if (NON_RETRYABLE_PATTERNS.some((pattern) => message.includes(pattern))) return false;
  return RETRYABLE_PATTERNS.some((pattern) => message.includes(pattern));
}

export function retryDelayMs(failedAttemptIndex: number, random = Math.random): number {
  const base = Math.min(3000 * (2 ** failedAttemptIndex), 30000);
  return Math.round(base + random() * Math.min(base * 0.25, 3000));
}

export class RetryError extends Error {
  public readonly httpStatus?: number;

  constructor(
    public readonly original: unknown,
    public readonly attempts: number,
    public readonly retryable: boolean,
  ) {
    super(getErrorMessage(original));
    this.name = 'RetryError';
    this.httpStatus = getHttpStatus(original);
  }
}

export const sleep = async (milliseconds: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
};

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  retryCount: number,
  options: {
    shouldRetry?: (error: unknown) => boolean;
    wait?: (milliseconds: number) => Promise<void>;
    random?: () => number;
  } = {},
): Promise<RetryOutcome<T>> {
  const shouldRetry = options.shouldRetry ?? isRetryableError;
  const wait = options.wait ?? sleep;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    try {
      return { value: await operation(attempt + 1), attempts: attempt + 1 };
    } catch (error) {
      lastError = error;
      const retryable = shouldRetry(error);
      if (attempt >= retryCount || !retryable) {
        throw new RetryError(error, attempt + 1, retryable);
      }
      await wait(retryDelayMs(attempt, options.random));
    }
  }

  throw lastError;
}
