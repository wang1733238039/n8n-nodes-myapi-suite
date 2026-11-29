import type { Config, Kind, Media, Normalized } from './contracts';
import { getAllAtPath, getPath, parseJsonObject, splitCsv } from '../core/utils';
import { extractImages, extractTaskId } from '../nodes/MyApiImage/response';
import { gatewayVideoBody, normalizeGatewayVideo } from './gatewayVideo';

export interface Adapter { id: string; kind: Kind; label: string; async: boolean; pollPath?: string; path: (c: Config) => string; body: (c: Config, images: string[]) => Record<string, unknown>; normalize: (raw: unknown, c: Config) => Normalized }
const imagePaths = 'data[],images[],output[],data.data[],data.images[],data.output[]';
const videoPaths = 'data.url,url,video_url,videoUrl,data.video_url,data.videoUrl,data[].url,videos[].url';
function first(raw: unknown, paths: string): unknown {
  for (const path of splitCsv(paths)) { const value = getPath(raw, path); if (value !== undefined && value !== null && value !== '') return value; }
  return undefined;
}
function common(raw: unknown, c: Config): Normalized {
  const paths = String(c.advanced.resultPaths || (c.kind === 'video' ? videoPaths : imagePaths));
  const status = first(raw, String(c.advanced.statusPath || 'status,data.status'));
  let media: Media[] = [];
  if (c.kind === 'image') media = extractImages(raw, splitCsv(paths)).map(m => ({ url: m.url, base64: m.b64Json }));
  if (c.kind === 'video') {
    for (const path of splitCsv(paths)) {
      const values = path.includes('[]') ? getAllAtPath(raw, path) : [getPath(raw, path)];
      media = values.flatMap(value => {
        const url = typeof value === 'string' ? value : (value as Record<string, unknown>)?.url;
        return typeof url === 'string' && /^https?:\/\//i.test(url) ? [{ url, mimeType: 'video/mp4' }] : [];
      });
      if (media.length) break;
    }
  }
  return { raw, media, status: status === undefined ? undefined : String(status).toLowerCase(), taskId: extractTaskId(raw, splitCsv(c.advanced.taskIdPaths || 'task_id,taskId,id,data.task_id,data.taskId,data.id')) };
}
function llm(raw: unknown, c: Config): Normalized {
  const override = c.advanced.resultPaths;
  let text = override ? first(raw, String(override)) : first(raw, 'output_text,choices.0.message.content,text,data.text');
  if (Array.isArray(text)) text = text.map(v => typeof v === 'string' ? v : (v as { text?: string }).text || '').join('');
  if (text === undefined) {
    const content = getAllAtPath(raw, 'output[].content[].text');
    if (content.length) text = content.join('');
  }
  if (typeof text !== 'string' || !text.trim()) throw new Error('语言接口没有返回文本，请检查协议和结果路径');
  return { raw, media: [], text, usage: getPath(raw, 'usage') || {} };
}
function extra(c: Config) { return parseJsonObject(c.advanced.extraBody || '{}', '额外请求 JSON'); }
function imageBody(c: Config, images: string[]) {
  return { ...extra(c), model: c.model, prompt: c.prompt, ...(images.length ? { [String(c.advanced.imagesField || 'images')]: images } : {}), ...c.options };
}
const registry: Adapter[] = [
  { id: 'chat', kind: 'llm', label: 'OpenAI Chat Completions', async: false, path: () => '/v1/chat/completions', body: (c, images) => {
    const messages = c.advanced.messagesJson ? JSON.parse(String(c.advanced.messagesJson)) : [ ...(c.systemPrompt ? [{ role: 'system', content: c.systemPrompt }] : []), { role: 'user', content: images.length ? [{ type: 'text', text: c.prompt }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))] : c.prompt } ];
    if (!Array.isArray(messages)) throw new Error('Messages JSON 必须是数组');
    return { ...extra(c), ...c.options, model: c.model, messages };
  }, normalize: llm },
  { id: 'responses', kind: 'llm', label: 'OpenAI Responses', async: false, path: () => '/v1/responses', body: (c, images) => ({ ...extra(c), ...c.options, model: c.model, ...(c.systemPrompt ? { instructions: c.systemPrompt } : {}), input: images.length ? [{ role: 'user', content: [{ type: 'input_text', text: c.prompt }, ...images.map(url => ({ type: 'input_image', image_url: url }))] }] : c.prompt }), normalize: llm },
  ...(['images-compatible', 'images-sync'] as const).map(id => ({ id, kind: 'image' as const, label: id === 'images-sync' ? 'OpenAI Images · 同步' : 'Images · 同步 / 异步兼容', async: id !== 'images-sync', path: (c: Config) => c.operation === 'edit' ? '/v1/images/edits' : '/v1/images/generations', body: imageBody, normalize: common })),
  { id: 'video-task', kind: 'video', label: '视频异步任务 · 可配置协议', async: true, path: () => '/v1/videos/generations', body: (c, images) => ({ ...extra(c), ...c.options, model: c.model, prompt: c.prompt, ...(images.length ? { [String(c.advanced.imagesField || 'image')]: images[0] } : {}) }), normalize: common },
  { id: 'zhifou-video', kind: 'video', label: '知否网关 · 多图参考异步视频', async: true, path: () => '/v1/video/generations', pollPath: '/v1/ai/result/{taskId}', body: gatewayVideoBody, normalize: normalizeGatewayVideo },
  ...(['llm', 'image', 'video'] as Kind[]).map(kind => ({ id: `custom-${kind}`, kind, label: '自定义 HTTP JSON · 高级', async: kind !== 'llm', path: () => '', body: kind === 'llm' ? (c: Config) => ({ ...extra(c), ...c.options, model: c.model, prompt: c.prompt }) : imageBody, normalize: kind === 'llm' ? llm : common })),
];
export function adaptersFor(kind: Kind) { return registry.filter(a => a.kind === kind); }
export function getAdapter(id: string, kind: Kind): Adapter {
  const adapter = registry.find(a => a.id === id && a.kind === kind);
  if (!adapter) throw new Error(`Unsupported ${kind} adapter: ${id}`);
  return adapter;
}
export function apiUrl(base: string, path: string): string {
  const origin = new URL(base);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash) throw new Error('Base URL 必须是无账号和查询参数的 HTTP(S) 地址');
  if (!path.trim()) throw new Error('自定义协议必须填写提交接口路径');
  let url: URL;
  if (/^https?:\/\//i.test(path)) url = new URL(path);
  else {
    let suffix = path.replace(/^\/+/, '');
    let prefix = base.replace(/\/+$/, '');
    if (/\/v1$/i.test(prefix) && /^v1\//i.test(suffix)) suffix = suffix.slice(3);
    url = new URL(`${prefix}/${suffix}`);
  }
  if (url.origin !== origin.origin || url.username || url.password) throw new Error('接口路径必须与连接凭证同源，不能向其他站点发送密钥');
  return url.toString();
}
