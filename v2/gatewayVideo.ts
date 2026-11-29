import type { Config, Media, Normalized } from './contracts';
import { getAllAtPath, getPath, parseJsonObject, splitCsv } from '../core/utils';

/** Zhifou's /api/v1/video/generations + /api/v1/ai/result contract. */
export function gatewayVideoBody(c: Config, images: string[]): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...parseJsonObject(c.advanced.extraBody || '{}', '额外请求 JSON'),
    ...c.options,
    model: c.model,
    prompt: c.prompt,
    content: images.map(url => ({ type: 'image_url', image_url: { url }, role: 'reference_image' })),
  };
  // Avoid contradictory aliases when an option was configured explicitly.
  if (c.options.size !== undefined) body.resolution = c.options.size;
  if (c.options.aspect_ratio !== undefined) body.ratio = c.options.aspect_ratio;
  delete body.size;
  delete body.aspect_ratio;
  if (c.options.generate_audio !== undefined) {
    delete body.generateAudio; delete body.audio; delete body.output_audio;
  }
  return body;
}

const resultPaths = 'data[],output[],output_content[],result.videos[],result.video_url,result.url,video_url,url';
export function normalizeGatewayVideo(raw: unknown, c: Config): Normalized {
  const pick = (paths: string): unknown => {
    for (const path of splitCsv(paths)) {
      const value = getPath(raw, path);
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
  };
  let media: Media[] = [];
  for (const path of splitCsv(String(c.advanced.resultPaths || resultPaths))) {
    const values = path.includes('[]') ? getAllAtPath(raw, path) : [getPath(raw, path)];
    media = values.flatMap(value => {
      const item = value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
      if (item?.type && item.type !== 'video') return [];
      const url = typeof value === 'string' ? value : item?.video_url || item?.url;
      return typeof url === 'string' && /^https?:\/\//i.test(url) ? [{ url, mimeType: 'video/mp4' }] : [];
    });
    if (media.length) break;
  }
  const status = pick(String(c.advanced.statusPath || 'status,data.status'));
  const id = pick(String(c.advanced.taskIdPaths || 'taskId,task_id,id,data.taskId,data.task_id,task.id'));
  const message = pick('error.message,error_message,message');
  return {
    raw, media,
    status: status === undefined ? undefined : String(status).toLowerCase(),
    taskId: id === undefined ? undefined : String(id),
    errorMessage: typeof message === 'string' ? message : undefined,
  };
}
