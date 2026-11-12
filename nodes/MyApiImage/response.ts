import type { ImageResult } from './types';
import { getAllAtPath, getPath, splitCsv } from '../../core/utils';

const DEFAULT_RESULT_PATHS = [
  'data[]',
  'images[]',
  'output[]',
  'data.data[]',
  'data.images[]',
  'data.output[]',
];

const DEFAULT_TASK_ID_PATHS = [
  'task_id',
  'taskId',
  'id',
  'data.task_id',
  'data.taskId',
  'data.id',
];

export function normalizeResultPaths(paths: unknown): string[] {
  return splitCsv(paths).length > 0 ? splitCsv(paths) : DEFAULT_RESULT_PATHS;
}

export function normalizeTaskIdPaths(paths: unknown): string[] {
  return splitCsv(paths).length > 0 ? splitCsv(paths) : DEFAULT_TASK_ID_PATHS;
}

function imageFromValue(value: unknown): ImageResult | undefined {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) return { url: value };
    if (/^data:image\//i.test(value)) return { b64Json: value.slice(value.indexOf(',') + 1) };
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;

  const record = value as Record<string, unknown>;
  const url = record.url ?? record.image_url ?? record.imageUrl;
  const b64 = record.b64_json ?? record.base64 ?? record.b64Json;
  if (typeof url !== 'string' && typeof b64 !== 'string') return undefined;
  return {
    ...(typeof url === 'string' ? { url } : {}),
    ...(typeof b64 === 'string' ? { b64Json: b64.replace(/^data:[^,]+,/, '') } : {}),
    ...(typeof record.revised_prompt === 'string' ? { revisedPrompt: record.revised_prompt } : {}),
  };
}

export function extractImages(payload: unknown, paths: string[] = DEFAULT_RESULT_PATHS): ImageResult[] {
  const direct = imageFromValue(payload);
  if (direct) return [direct];

  for (const path of paths) {
    const values = path.includes('[]') ? getAllAtPath(payload, path) : [getPath(payload, path)];
    const images = values.flatMap((value) => {
      if (Array.isArray(value)) return value.map(imageFromValue).filter(Boolean) as ImageResult[];
      const image = imageFromValue(value);
      return image ? [image] : [];
    });
    if (images.length > 0) return images;
  }
  return [];
}

export function extractTaskId(payload: unknown, paths: string[] = DEFAULT_TASK_ID_PATHS): string | undefined {
  for (const path of paths) {
    const value = getPath(payload, path);
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return undefined;
}

export function extractStatus(payload: unknown, path: string): string | undefined {
  const value = getPath(payload, path);
  if (typeof value === 'string' || typeof value === 'number') return String(value).toLowerCase();
  return undefined;
}
