import type { IDataObject } from 'n8n-workflow';
export type Kind = 'llm' | 'image' | 'video';
export type TaskAction = 'wait' | 'submit' | 'query';
export type TaskStatus = 'submitted' | 'running' | 'completed' | 'failed' | 'timeout' | 'submission_unknown';
export interface Media { url?: string; base64?: string; mimeType?: string; fileName?: string; binaryProperty?: string }
export interface Result { contractVersion: 2; kind: Kind; success: boolean; status: TaskStatus; taskId: string | null; model: string; data: Record<string, unknown>; meta: Record<string, unknown>; error: Record<string, unknown> | null }
export interface Config { kind: Kind; adapter: string; action: TaskAction; model: string; prompt: string; systemPrompt: string; operation: string; images: unknown; outputMode: string; options: IDataObject; advanced: IDataObject; policy: IDataObject; requestId: string; taskId: string; idempotencyKey: string }
export interface Normalized { status?: string; taskId?: string; media: Media[]; text?: string; usage?: unknown; errorMessage?: string; raw: unknown }
export class TaskFault extends Error {
  constructor(public code: string, message: string, public taskId?: string, public cause?: unknown) { super(message); this.name = 'TaskFault'; }
}
export function redact(value: unknown, secrets: string[]): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const secret of secrets.filter(s => s.length > 3)) text = text.split(secret).join('[redacted]');
    return text.replace(/sk-[A-Za-z0-9_-]{12,}/g, '[redacted]').replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[redacted]');
  }
  if (Array.isArray(value)) return value.map(v => redact(v, secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /api.?key|authorization|secret|^(?:token|access_token|refresh_token)$/i.test(k) ? '[redacted]' : redact(v, secrets)]));
  return value;
}
