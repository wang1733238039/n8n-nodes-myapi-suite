import type { IExecuteFunctions, IHttpRequestOptions, INodeExecutionData } from 'n8n-workflow';
import { bufferToDataUrl, fileNameFromUrl, parseDataUrl } from '../core/utils';
import type { Media } from './contracts';

export type Requester = (o: IHttpRequestOptions) => Promise<unknown>;
export interface Source { url?: string; data?: Buffer; mimeType?: string; fileName?: string }
export function bytes(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return Buffer.from(value, 'binary');
  throw new Error('媒体下载没有返回二进制数据');
}
export function imageMime(data: Buffer): string {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a/.test(data.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (data.subarray(0,4).toString('ascii') === 'RIFF' && data.subarray(8,12).toString('ascii') === 'WEBP') return 'image/webp';
  if (data.subarray(4,8).toString('ascii') === 'ftyp' && /avif|avis/.test(data.subarray(8,32).toString('ascii'))) return 'image/avif';
  throw new Error('参考图不是支持的图片文件，可能返回了网页或错误正文');
}
function fileName(name: string | undefined, mime: string): string {
  const extension = mime.split('/')[1].replace('jpeg', 'jpg');
  return `${(name || 'image').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_')}.${extension}`;
}
export async function sources(context: IExecuteFunctions, item: INodeExecutionData, index: number, raw: unknown): Promise<Source[]> {
  let list = raw;
  if (typeof list === 'string' && list.trim().startsWith('[')) list = JSON.parse(list);
  const values = list === undefined || list === null || list === '' ? [] : Array.isArray(list) ? list : [list];
  return Promise.all(values.map(async value => {
    const m: Record<string, unknown> = typeof value === 'string' ? /^https?:\/\//i.test(value) ? { url: value } : value.startsWith('data:') ? { dataUrl: value } : { binaryProperty: value } : value;
    if (!m || typeof m !== 'object') throw new Error('图片引用应为 URL、Data URL 或 Binary 描述');
    if (typeof m.url === 'string') {
      const u = new URL(m.url); if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('无效图片 URL');
      return { url: m.url, fileName: fileNameFromUrl(m.url) };
    }
    let data: Buffer;
    if (typeof m.dataUrl === 'string' || typeof m.base64 === 'string') {
      const encoded = String(m.dataUrl ?? m.base64);
      data = encoded.startsWith('data:') ? parseDataUrl(encoded).data : Buffer.from(encoded, 'base64');
    } else if (typeof m.binaryProperty === 'string') {
      if (!item.binary?.[m.binaryProperty]) throw new Error(`找不到 Binary: ${m.binaryProperty}`);
      data = await context.helpers.getBinaryDataBuffer(index, m.binaryProperty);
    } else throw new Error('图片描述缺少 url、dataUrl、base64 或 binaryProperty');
    const mimeType = imageMime(data);
    return { data, mimeType, fileName: fileName(typeof m.fileName === 'string' ? m.fileName : undefined, mimeType) };
  }));
}
export function sourceJson(source: Source): string { return source.url || bufferToDataUrl(source.data!, source.mimeType!); }
export async function download(source: Source, request: Requester, timeout = 60_000): Promise<Required<Pick<Source, 'data' | 'mimeType' | 'fileName'>>> {
  const response = source.data ? null : await request({ url: source.url!, method: 'GET', encoding: 'arraybuffer', returnFullResponse: true, timeout });
  const full = response && typeof response === 'object' && 'body' in response ? (response as { body: unknown }).body : response;
  const data = source.data || bytes(full);
  const mimeType = imageMime(data);
  return { data, mimeType, fileName: fileName(source.fileName, mimeType) };
}
export async function outputMedia(context: IExecuteFunctions, request: Requester, media: Media[], outputMode: string): Promise<{ media: Media[]; binary: INodeExecutionData['binary'] }> {
  const binary: NonNullable<INodeExecutionData['binary']> = {};
  const normalized: Media[] = [];
  for (const [i, m] of media.entries()) {
    const entry: Media = { ...(outputMode !== 'binary' && m.url ? { url: m.url } : {}), ...(m.mimeType ? { mimeType: m.mimeType } : {}) };
    if (outputMode !== 'url' || !m.url) {
      const material = await download(m.base64 ? { data: Buffer.from(m.base64, 'base64') } : { url: m.url }, request);
      const property = `image_${i}`;
      binary[property] = await context.helpers.prepareBinaryData(material.data, material.fileName, material.mimeType);
      entry.binaryProperty = property; entry.mimeType = material.mimeType; entry.fileName = material.fileName;
    }
    normalized.push(entry);
  }
  return { media: normalized, binary };
}
