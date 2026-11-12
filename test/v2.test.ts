import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { executeV2 } from '../v2/execute';
import { apiUrl, getAdapter } from '../v2/adapters';
import { Config, redact, TaskFault } from '../v2/contracts';
import { executeTask } from '../v2/task';
import { imageMime } from '../v2/media';
import { MyApiImage } from '../nodes/MyApiImage/MyApiImage.node';
import { MyApiLlm } from '../nodes/MyApiLlm/MyApiLlm.node';
import { MyApiVideo } from '../nodes/MyApiVideo/MyApiVideo.node';

const credentials = { baseUrl: 'https://api.example.com', apiKey: 'test-only-never-real', authType: 'bearer' };
const cfg = (changes: Partial<Config> = {}): Config => ({ kind: 'image', adapter: 'images-compatible', action: 'wait', model: 'fixed-model', prompt: 'fixed-prompt', systemPrompt: '', operation: 'generate', images: [], outputMode: 'url', options: {}, advanced: {}, policy: {}, requestId: 'business-1', taskId: '', idempotencyKey: '', ...changes });
function context(params: Record<string, unknown>, request: ReturnType<typeof vi.fn>, items: INodeExecutionData[] = [{ json: {} }]): IExecuteFunctions {
  return {
    getInputData: () => items, getCredentials: async () => credentials, getExecutionId: () => 'execution-1',
    getNodeParameter: (name: string, index: number, fallback: unknown) => { const value = params[name]; return typeof value === 'function' ? value(index) : value ?? fallback; },
    getNode: () => ({ id: 'node', name: 'Test', type: 'test', typeVersion: 2, position: [0,0], parameters: {} }), continueOnFail: () => false,
    helpers: { httpRequest: request, prepareBinaryData: async (data: Buffer, fileName: string, mimeType: string) => ({ data: data.toString('base64'), fileName, mimeType }), getBinaryDataBuffer: async (_index: number, property: string) => Buffer.from(items[0].binary![property].data, 'base64') },
  } as unknown as IExecuteFunctions;
}
const image = { data: [{ url: 'https://assets.example.com/output.png' }] };
afterEach(() => vi.useRealTimers());

describe('v2 adapters and compatibility', () => {
  it('preserves legacy versions and defaults new nodes to version 2', () => {
    for (const node of [new MyApiLlm(), new MyApiImage(), new MyApiVideo()]) {
      expect(node.currentVersion).toBe(2); expect(node.getNodeType(1).description.version).toBe(1); expect(node.getNodeType(2).description.version).toBe(2);
      expect(node.getNodeType(2).description.credentials![0].name).toBe('myApi');
    }
  });
  it('handles base URLs ending in /v1 without doubling the prefix', () => {
    expect(apiUrl('https://api.example.com/v1/', '/v1/images/edits')).toBe('https://api.example.com/v1/images/edits');
    expect(apiUrl('https://api.example.com/proxy', '/v1/responses')).toBe('https://api.example.com/proxy/v1/responses');
  });
  it('never forwards credentials to a different endpoint origin', () => {
    expect(() => apiUrl(credentials.baseUrl, 'https://evil.example/collect')).toThrow('同源');
    expect(() => apiUrl('https://user:password@api.example.com', '/x')).toThrow();
  });
  it('rejects unknown adapters instead of falling back silently', () => expect(() => getAdapter('missing', 'image')).toThrow());
  it('uses the Responses endpoint and normalizes content blocks', async () => {
    const request = vi.fn(async () => ({ output: [{ content: [{ type: 'output_text', text: 'Hello' }] }] }));
    const result = await executeTask(cfg({ kind: 'llm', adapter: 'responses' }), credentials, [], request);
    expect(request.mock.calls[0][0].url).toBe('https://api.example.com/v1/responses'); expect(result.text).toBe('Hello');
  });
});

describe('v2 task lifecycle and no duplicate submissions', () => {
  it('accepts immediate image output without polling', async () => {
    const request = vi.fn(async () => image); const out = await executeTask(cfg(), credentials, [], request);
    expect(out.state).toBe('completed'); expect(request).toHaveBeenCalledTimes(1);
  });
  it('submit-only returns the accepted task without polling', async () => {
    const request = vi.fn(async () => ({ status: 'queued', task_id: 'provider-1' }));
    const out = await executeTask(cfg({ action: 'submit' }), credentials, [], request);
    expect(out.state).toBe('submitted'); expect(out.taskId).toBe('provider-1'); expect(request).toHaveBeenCalledTimes(1);
  });
  it('query-only sends GET and preserves the original task ID', async () => {
    const request = vi.fn(async () => ({ status: 'completed', ...image }));
    const out = await executeTask(cfg({ action: 'query', taskId: 'provider/1' }), credentials, [], request);
    expect(request.mock.calls[0][0].method).toBe('GET'); expect(request.mock.calls[0][0].url).toContain('provider%2F1'); expect(out.taskId).toBe('provider/1'); expect(out.attempts).toBe(0);
  });
  it('query-only retains pending state without treating preview media as completion', async () => {
    const request = vi.fn(async () => ({ status: 'running', ...image }));
    expect((await executeTask(cfg({ action: 'query', taskId: 't' }), credentials, [], request)).state).toBe('running');
  });
  it('query with missing ID performs no requests', async () => {
    const request = vi.fn(); await expect(executeTask(cfg({ action: 'query' }), credentials, [], request)).rejects.toThrow('任务 ID'); expect(request).not.toHaveBeenCalled();
  });
  it('sync-only protocols reject async actions before sending', async () => {
    const request = vi.fn(); await expect(executeTask(cfg({ adapter: 'images-sync', action: 'submit' }), credentials, [], request)).rejects.toThrow('同步'); expect(request).not.toHaveBeenCalled();
  });
  it('waits on an accepted image task without submitting again', async () => {
    vi.useFakeTimers(); const request = vi.fn().mockResolvedValueOnce({ task_id: 't' }).mockResolvedValueOnce({ status: 'running' }).mockResolvedValueOnce({ status: 'completed', ...image });
    const pending = executeTask(cfg({ policy: { pollIntervalSeconds: 1 } }), credentials, [], request);
    await vi.runAllTimersAsync(); const out = await pending;
    expect(out.state).toBe('completed'); expect(request.mock.calls.map(c => c[0].method)).toEqual(['POST', 'GET', 'GET']);
  });
  it('supports video submit and querying through the same contract', async () => {
    const request = vi.fn().mockResolvedValueOnce({ task_id: 'video-1' }).mockResolvedValueOnce({ status: 'completed', data: { url: 'https://assets.example.com/video.mp4' } });
    const video = cfg({ kind: 'video', adapter: 'video-task', action: 'submit' });
    expect((await executeTask(video, credentials, [], request)).taskId).toBe('video-1');
    const out = await executeTask({ ...video, action: 'query', taskId: 'video-1' }, credentials, [], request);
    expect(out.media[0].mimeType).toBe('video/mp4'); expect(request.mock.calls.map(c => c[0].method)).toEqual(['POST', 'GET']);
  });
  it('reports ambiguous timeout without retrying a billable request', async () => {
    const request = vi.fn().mockRejectedValue(new Error('socket timeout'));
    await expect(executeTask(cfg(), credentials, [], request)).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' }); expect(request).toHaveBeenCalledTimes(1);
  });
  it('retains task ID on polling deadline', async () => {
    vi.useFakeTimers(); const request = vi.fn().mockResolvedValue({ task_id: 't', status: 'running' });
    const observed = executeTask(cfg({ policy: { waitTimeoutSeconds: 2, pollIntervalSeconds: 1 } }), credentials, [], request).catch(e => e);
    await vi.runAllTimersAsync(); expect(await observed).toMatchObject({ code: 'WAIT_TIMEOUT', taskId: 't' });
    expect(request.mock.calls.filter(c => c[0].method === 'POST')).toHaveLength(1);
  });
  it('preserves failed task IDs and does not return failed media as success', async () => {
    const request = vi.fn(async () => ({ status: 'failed', ...image }));
    await expect(executeTask(cfg({ action: 'query', taskId: 'failed-1' }), credentials, [], request)).rejects.toMatchObject({ code: 'UPSTREAM_FAILED', taskId: 'failed-1' });
  });
  it('requires explicit idempotency support and key before retries', async () => {
    const request = vi.fn(); await expect(executeTask(cfg({ policy: { submitRetry: 'idempotent' } }), credentials, [], request)).rejects.toThrow('幂等'); expect(request).not.toHaveBeenCalled();
  });
  it('uses the same idempotency key for every explicitly enabled retry', async () => {
    vi.useFakeTimers(); const request = vi.fn().mockRejectedValueOnce(Object.assign(new Error('unavailable'), { statusCode: 503 })).mockResolvedValueOnce(image);
    const pending = executeTask(cfg({ idempotencyKey: 'business-1', advanced: { idempotencyHeader: 'Idempotency-Key' }, policy: { submitRetry: 'idempotent', submitRetries: 1 } }), credentials, [], request);
    await vi.runAllTimersAsync(); expect((await pending).attempts).toBe(2);
    expect(request.mock.calls.map(c => c[0].headers['Idempotency-Key'])).toEqual(['business-1','business-1']);
  });
  it('keeps query POST task identifiers from injecting JSON', async () => {
    const id = 'x"},"evil":true'; const request = vi.fn(async () => image);
    await executeTask(cfg({ action: 'query', taskId: id, advanced: { pollMethod: 'POST', pollBody: '{"id":"{taskId}"}' } }), credentials, [], request);
    expect(request.mock.calls[0][0].body).toEqual({ id });
  });
});

describe('v2 runtime and media contract', () => {
  it('does not let upstream model/prompt or extra JSON override explicit parameters', async () => {
    const request = vi.fn(async () => image);
    const ctx = context({ model: 'chosen', prompt: 'chosen-prompt', operation: 'generate', advanced: { extraBody: { model: 'wrong-extra', prompt: 'wrong-extra' } } }, request, [{ json: { model: 'wrong-input', prompt: 'wrong-input' } }]);
    const [[out]] = await executeV2(ctx, 'image');
    expect(request.mock.calls[0][0].body).toMatchObject({ model: 'chosen', prompt: 'chosen-prompt' });
    expect(out.json).toMatchObject({ contractVersion: 2, kind: 'image', status: 'completed', success: true, model: 'chosen', data: { images: [{ url: 'https://assets.example.com/output.png' }] } });
  });
  it('keeps per-item configured model and output order with bounded concurrency', async () => {
    let active = 0, peak = 0; const request = vi.fn(async () => { active++; peak = Math.max(active, peak); await new Promise(r => setTimeout(r,5)); active--; return image; });
    const ctx = context({ model: (i: number) => `model-${i}`, prompt: 'p', operation: 'generate', execution: { concurrency: 2 } }, request, [0,1,2].map(i => ({ json: { i } })));
    const [out] = await executeV2(ctx, 'image'); expect(out.map(i => i.json.model)).toEqual(['model-0','model-1','model-2']); expect(peak).toBe(2);
  });
  it('uses v2 llm envelope and structured JSON output', async () => {
    const request = vi.fn(async () => ({ choices: [{ message: { content: '{"color":"white"}' } }], usage: { total_tokens: 5 } }));
    const [[out]] = await executeV2(context({ model: 'llm', prompt: 'p', options: { outputFormat: 'json' } }, request), 'llm');
    expect(out.json).toMatchObject({ contractVersion: 2, kind: 'llm', data: { json: { color: 'white' }, usage: { total_tokens: 5 } } });
  });
  it('redacts secret values embedded inside error messages', async () => {
    const request = vi.fn().mockRejectedValue(new Error(`invalid api key ${credentials.apiKey}`));
    const [[out]] = await executeV2(context({ model: 'm', prompt: 'p', operation: 'generate', execution: { failureMode: 'continue' } }, request), 'image');
    expect(JSON.stringify(out)).not.toContain(credentials.apiKey); expect(out.json.success).toBe(false);
    expect(redact({ authorization: 'x', message: credentials.apiKey }, [credentials.apiKey])).toEqual({ authorization: '[redacted]', message: '[redacted]' });
  });
  it('distinguishes submission unknown from ordinary failure', async () => {
    const request = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const [[out]] = await executeV2(context({ model: 'm', prompt: 'p', operation: 'generate', execution: { failureMode: 'continue' } }, request), 'image');
    expect(out.json.status).toBe('submission_unknown'); expect(out.json.success).toBe(false); expect(request).toHaveBeenCalledTimes(1);
  });
  it('does not leak credentials to an image download and detects JPEG correctly', async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: [{ url: 'https://assets.example.com/wrong.png' }] }).mockResolvedValueOnce({ body: Buffer.from([255,216,255,1]), headers: { 'content-type': 'image/png' } });
    const [[out]] = await executeV2(context({ model: 'm', prompt: 'p', operation: 'generate', outputMode: 'both' }, request), 'image');
    expect(request.mock.calls[1][0].headers).toBeUndefined(); expect(out.binary!.image_0.mimeType).toBe('image/jpeg'); expect((out.json.data as any).images[0].mimeType).toBe('image/jpeg');
  });
  it('rejects HTML downloads masquerading as image references', () => expect(() => imageMime(Buffer.from('<html>Error</html>'))).toThrow('图片文件'));
  it('uses credential authentication even if an extra header changes case', async () => {
    const request = vi.fn(async () => image);
    await executeTask(cfg({ advanced: { additionalHeaders: { authorization: 'bad' } } }), credentials, [], request);
    expect(request.mock.calls[0][0].headers).toEqual({ Authorization: `Bearer ${credentials.apiKey}` });
    expect(request.mock.calls[0][0].disableFollowRedirect).toBe(true);
  });
  it('query runtime never resolves reference images or requires a model', async () => {
    const request = vi.fn(async () => image);
    const [[out]] = await executeV2(context({ taskAction: 'query', existingTaskId: 't', references: 'missing-binary-property' }, request), 'image');
    expect(out.json.status).toBe('completed'); expect(request.mock.calls[0][0].method).toBe('GET');
  });
});
