import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../v2/contracts';
import { apiUrl, getAdapter } from '../v2/adapters';
import { executeTask } from '../v2/task';

const credentials = { baseUrl: 'https://gateway.example.com/api/v1', apiKey: 'test-key', authType: 'bearer' };
const config = (changes: Partial<Config> = {}): Config => ({ kind: 'video', adapter: 'zhifou-video', action: 'submit', model: 'video-model', prompt: 'storyboard', systemPrompt: '', operation: 'generate', images: [], outputMode: 'url', options: {}, advanced: {}, policy: {}, requestId: 'r', taskId: '', idempotencyKey: '', ...changes });
const images = Array.from({ length: 6 }, (_, index) => `https://assets.example.com/${index + 1}.jpg`);
const video = 'https://assets.example.com/result.mp4';
afterEach(() => vi.useRealTimers());

describe('Zhifou multi-reference video adapter', () => {
  it('sends every image in its original order and protects explicit options from extra JSON', () => {
    const c = config({ options: { size: '720p', aspect_ratio: '3:4', duration: 10, seed: 14725836, generate_audio: false, video_mode: 'omni_reference' }, advanced: { extraBody: { model: 'wrong', prompt: 'wrong', content: [], resolution: '480p', ratio: '1:1', audio: true, generateAudio: true, duration: 5 } } });
    const adapter = getAdapter(c.adapter, c.kind);
    const body = adapter.body(c, images);
    expect(body).toEqual({ model: 'video-model', prompt: 'storyboard', content: images.map(url => ({ type: 'image_url', image_url: { url }, role: 'reference_image' })), resolution: '720p', ratio: '3:4', duration: 10, seed: 14725836, generate_audio: false, video_mode: 'omni_reference' });
    expect(body).not.toHaveProperty('service_tier');
    expect(apiUrl(credentials.baseUrl, adapter.path(c))).toBe('https://gateway.example.com/api/v1/video/generations');
  });

  it('uses the adapter query default and accepts process as running without resubmitting', async () => {
    const request = vi.fn().mockResolvedValue({ status: 'process', taskId: 'task/123' });
    const out = await executeTask(config({ action: 'query', taskId: 'task/123' }), credentials, [], request);
    expect(out.state).toBe('running');
    expect(request.mock.calls.map(call => [call[0].method, call[0].url])).toEqual([['GET', 'https://gateway.example.com/api/v1/ai/result/task%2F123']]);
    expect(out.attempts).toBe(0);
  });

  it('honors an explicit query-path override', async () => {
    const request = vi.fn().mockResolvedValue({ status: 'process' });
    await executeTask(config({ action: 'query', taskId: 't', advanced: { pollPath: '/v1/custom/{taskId}' } }), credentials, [], request);
    expect(request.mock.calls[0][0].url).toBe('https://gateway.example.com/api/v1/custom/t');
  });

  it.each([
    { data: [{ type: 'video', url: video }] },
    { data: [{ type: 'video', video_url: video }] },
    { output: [video] },
    { output_content: [{ type: 'video', url: video }] },
    { result: { video_url: video } },
  ])('normalizes documented success representations: %j', async data => {
    const request = vi.fn().mockResolvedValue({ status: 'success', ...data });
    const out = await executeTask(config({ action: 'query', taskId: 't' }), credentials, [], request);
    expect(out.state).toBe('completed');
    expect(out.media).toEqual([{ url: video, mimeType: 'video/mp4' }]);
  });

  it('does not treat an image preview as the video result', async () => {
    const request = vi.fn().mockResolvedValue({ status: 'success', data: [{ type: 'image', url: 'https://assets.example.com/poster.jpg' }] });
    await expect(executeTask(config({ action: 'query', taskId: 't' }), credentials, [], request)).rejects.toMatchObject({ code: 'EMPTY_RESULT', taskId: 't' });
  });

  it('keeps failure reason and task ID for diagnosis', async () => {
    const request = vi.fn().mockResolvedValue({ status: 'failed', message: 'Provider validation failed', data: [{ type: 'video', url: video }] });
    await expect(executeTask(config({ action: 'query', taskId: 't' }), credentials, [], request)).rejects.toMatchObject({ code: 'UPSTREAM_FAILED', taskId: 't', message: '上游任务失败：failed · Provider validation failed' });
  });

  it('submits once, polls process, and completes from the compatibility result', async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce({ status: 'submitted', taskId: 't' }).mockResolvedValueOnce({ status: 'process' }).mockResolvedValueOnce({ status: 'success', data: [{ type: 'video', url: video }] });
    const pending = executeTask(config({ action: 'wait', policy: { pollIntervalSeconds: 1 } }), credentials, [], request);
    await vi.runAllTimersAsync();
    expect((await pending).state).toBe('completed');
    expect(request.mock.calls.map(call => call[0].method)).toEqual(['POST', 'GET', 'GET']);
  });

  it('does not retry a generation after an ambiguous submit timeout', async () => {
    const request = vi.fn().mockRejectedValue(new Error('socket timeout'));
    await expect(executeTask(config(), credentials, [], request)).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
