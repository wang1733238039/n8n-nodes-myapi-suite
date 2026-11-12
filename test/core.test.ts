import { describe, expect, it } from 'vitest';

import { mapWithConcurrency } from '../core/concurrency';
import { retryDelayMs, withRetry } from '../core/retry';
import { detectMimeType, getAllAtPath, sanitizeRaw } from '../core/utils';
import { extractImages, extractTaskId } from '../nodes/MyApiImage/response';

describe('MyAPI suite shared core', () => {
  it('preserves order while limiting concurrency', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapWithConcurrency([1, 2, 3, 4], 2, async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return value * 2;
    });
    expect(result).toEqual([2, 4, 6, 8]);
    expect(peak).toBe(2);
  });

  it('retries transient failures', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls += 1;
      if (calls < 3) throw new Error('timeout');
      return 'ok';
    }, 2, { wait: async () => undefined, random: () => 0 });
    expect(result).toEqual({ value: 'ok', attempts: 3 });
    expect(retryDelayMs(0, () => 0)).toBe(3000);
  });

  it('detects image MIME from file signatures', () => {
    expect(detectMimeType(Buffer.from([255, 216, 255, 1]), 'x.png')).toBe('image/jpeg');
    expect(detectMimeType(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'x.jpg')).toBe('image/png');
  });

  it('extracts synchronous images and asynchronous task ids', () => {
    expect(extractImages({ data: [{ url: 'https://example.com/a.png' }] })[0].url).toBe('https://example.com/a.png');
    expect(extractTaskId({ data: { task_id: 'task-1' } })).toBe('task-1');
  });

  it('reads array paths and redacts secrets', () => {
    expect(getAllAtPath({ data: [{ url: 'a' }, { url: 'b' }] }, 'data[].url')).toEqual(['a', 'b']);
    expect(sanitizeRaw({ apiKey: 'secret', nested: { token: 'abc' } })).toEqual({ apiKey: '[redacted]', nested: { token: '[redacted]' } });
    expect(sanitizeRaw({ usage: { prompt_tokens: 4 } })).toEqual({ usage: { prompt_tokens: 4 } });
  });
});
