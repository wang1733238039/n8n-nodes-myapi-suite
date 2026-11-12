import type { IDataObject } from 'n8n-workflow';

export function splitCsv(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String).map((item) => item.trim()).filter(Boolean);
  }
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseJsonObject(value: unknown, fieldName: string): IDataObject {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value as IDataObject;
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('must be a JSON object');
    }
    return parsed as IDataObject;
  } catch (error) {
    throw new Error(`${fieldName} must contain a valid JSON object: ${(error as Error).message}`);
  }
}

export function joinUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${baseUrl.replace(/\/+$/, '')}/${pathOrUrl.replace(/^\/+/, '')}`;
}

export function getPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const segment of path.split('.').filter(Boolean)) {
    if (current === null || current === undefined) return undefined;
    const normalized = segment.replace(/\[\]$/, '');
    if (Array.isArray(current)) {
      const index = Number(normalized);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[normalized];
    } else {
      return undefined;
    }
  }
  return current;
}

export function getAllAtPath(value: unknown, path: string): unknown[] {
  const segments = path.split('.').filter(Boolean);

  const visit = (current: unknown, index: number): unknown[] => {
    if (index >= segments.length) return [current];
    if (current === null || current === undefined) return [];

    const segment = segments[index];
    const isArraySegment = segment.endsWith('[]');
    const key = segment.replace(/\[\]$/, '');
    const next = typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)[key]
      : undefined;

    if (isArraySegment) {
      if (!Array.isArray(next)) return [];
      return next.flatMap((item) => visit(item, index + 1));
    }
    return visit(next, index + 1);
  };

  return visit(value, 0);
}

export function statusList(value: unknown): string[] {
  return splitCsv(value).map((item) => item.toLowerCase());
}

const SENSITIVE_KEYS = /api[-_]?key|authorization|access[-_]?key|secret|^(?:token|access_token|refresh_token|id_token)$/i;
const LARGE_DATA_KEYS = /b64_json|base64|data_url/i;

export function sanitizeRaw(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => sanitizeRaw(item, depth + 1));
  if (!value || typeof value !== 'object') return value;

  const sanitized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.test(key)) {
      sanitized[key] = '[redacted]';
    } else if (LARGE_DATA_KEYS.test(key) && typeof item === 'string' && item.length > 256) {
      sanitized[key] = `[omitted ${item.length} chars]`;
    } else {
      sanitized[key] = sanitizeRaw(item, depth + 1);
    }
  }
  return sanitized;
}

export function parseDataUrl(value: string): { data: Buffer; mimeType: string } {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(value);
  if (!match) throw new Error('Invalid data URL');
  const mimeType = match[1] || 'application/octet-stream';
  const data = match[2]
    ? Buffer.from(match[3], 'base64')
    : Buffer.from(decodeURIComponent(match[3]), 'utf8');
  return { data, mimeType };
}

export function bufferToDataUrl(data: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${data.toString('base64')}`;
}

export function fileNameFromUrl(value: string, fallback = 'image.png'): string {
  try {
    const pathname = new URL(value).pathname;
    const name = pathname.split('/').filter(Boolean).pop();
    return name && name.includes('.') ? name : fallback;
  } catch {
    return fallback;
  }
}

export function detectMimeType(data: Buffer, fileName = '', headerMime = ''): string {
  const normalized = headerMime.split(';')[0].trim().toLowerCase();
  if (normalized.startsWith('image/')) return normalized;
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (data.length >= 3 && data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (data.length >= 6 && data.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (data.length >= 6 && data.subarray(0, 6).toString('ascii') === 'GIF87a') return 'image/gif';
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  const extension = fileName.toLowerCase().split('?')[0].split('.').pop();
  return extension === 'jpg' || extension === 'jpeg'
    ? 'image/jpeg'
    : extension === 'webp'
      ? 'image/webp'
      : extension === 'gif'
        ? 'image/gif'
        : 'image/png';
}
