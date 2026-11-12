import type { IDataObject, ICredentialDataDecryptedObject, IHttpRequestOptions } from 'n8n-workflow';

import { parseJsonObject, sanitizeRaw } from './utils';

export function credentialHeaders(credentials: ICredentialDataDecryptedObject): IDataObject {
  const apiKey = String(credentials.apiKey ?? '');
  const authType = String(credentials.authType ?? 'bearer');
  const common = parseJsonObject(credentials.commonHeaders ?? '{}', 'Common Headers JSON');
  if (authType === 'customHeader') {
    const name = String(credentials.headerName || 'Authorization');
    const prefix = String(credentials.headerPrefix || '').trim();
    return {
      ...common,
      [name]: prefix ? `${prefix} ${apiKey}` : apiKey,
    };
  }
  return { ...common, Authorization: `Bearer ${apiKey}` };
}

export function joinApiUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${baseUrl.replace(/\/+$/, '')}/${pathOrUrl.replace(/^\/+/, '')}`;
}

export function requestOptions(
  baseUrl: string,
  headers: IDataObject,
  path: string,
  method: IHttpRequestOptions['method'] = 'POST',
  body?: unknown,
  timeout = 180_000,
): IHttpRequestOptions {
  return {
    url: joinApiUrl(baseUrl, path),
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
    json: true,
    timeout,
  };
}

export function errorBody(error: unknown): unknown {
  if (!error || typeof error !== 'object') return undefined;
  const value = error as Record<string, unknown>;
  return value.body ?? (value.response as Record<string, unknown> | undefined)?.body;
}

export function safeErrorBody(error: unknown): unknown {
  const body = errorBody(error);
  return body === undefined ? undefined : sanitizeRaw(body);
}
