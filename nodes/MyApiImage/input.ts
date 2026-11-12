import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';

import type { ImageSource, ImageTask } from './types';
import { getPath, parseJsonObject, splitCsv } from '../../core/utils';

export interface TaskDefaults {
  prompt: string;
  model: string;
  imagesField: string;
  binaryProperties: string[];
  negativePrompt?: string;
  size?: string;
  aspectRatio?: string;
  n?: number;
  seed?: number;
  responseFormat?: string;
  extraBody: IDataObject;
}

function asOptionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const normalized = String(value).trim();
  return normalized || undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : undefined;
}

function rawImageReferences(value: unknown): unknown[] {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) throw new Error('Images JSON must be an array');
    return parsed;
  }
  return [value];
}

async function binarySource(
  context: IExecuteFunctions,
  items: INodeExecutionData[],
  propertyName: string,
  itemIndex: number,
  fileName?: string,
  mimeType?: string,
): Promise<ImageSource> {
  const binary = items[itemIndex]?.binary?.[propertyName];
  if (!binary) throw new Error(`Binary property "${propertyName}" was not found on item ${itemIndex}`);
  const data = await context.helpers.getBinaryDataBuffer(itemIndex, binary);
  return {
    kind: 'binary',
    data,
    fileName: fileName || binary.fileName || `${propertyName}.png`,
    mimeType: mimeType || binary.mimeType || 'image/png',
  };
}

async function normalizeImageReference(
  context: IExecuteFunctions,
  items: INodeExecutionData[],
  value: unknown,
  sourceItemIndex: number,
): Promise<ImageSource> {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) return { kind: 'url', value };
    if (/^data:/i.test(value)) return { kind: 'dataUrl', value };
    return binarySource(context, items, value, sourceItemIndex);
  }
  if (!value || typeof value !== 'object') throw new Error('Unsupported image reference');

  const image = value as Record<string, unknown>;
  const fileName = asOptionalString(image.fileName);
  const mimeType = asOptionalString(image.mimeType);
  if (typeof image.url === 'string') {
    return { kind: 'url', value: image.url, fileName, mimeType };
  }
  if (typeof image.dataUrl === 'string') {
    return { kind: 'dataUrl', value: image.dataUrl, fileName, mimeType };
  }
  if (typeof image.base64 === 'string') {
    return {
      kind: 'dataUrl',
      value: image.base64.startsWith('data:')
        ? image.base64
        : `data:${mimeType || 'image/png'};base64,${image.base64}`,
      fileName,
      mimeType,
    };
  }
  if (typeof image.binaryProperty === 'string') {
    const itemIndex = Number.isInteger(Number(image.itemIndex))
      ? Number(image.itemIndex)
      : sourceItemIndex;
    return binarySource(
      context,
      items,
      image.binaryProperty,
      itemIndex,
      fileName,
      mimeType,
    );
  }
  throw new Error('Image object must contain url, dataUrl, base64, or binaryProperty');
}

async function normalizeImages(
  context: IExecuteFunctions,
  items: INodeExecutionData[],
  value: unknown,
  binaryProperties: string[],
  sourceItemIndex: number,
): Promise<ImageSource[]> {
  const references = [
    ...rawImageReferences(value),
    ...binaryProperties,
  ];
  return Promise.all(
    references.map((reference) => normalizeImageReference(context, items, reference, sourceItemIndex)),
  );
}

async function buildTask(
  context: IExecuteFunctions,
  items: INodeExecutionData[],
  raw: IDataObject,
  defaults: TaskDefaults,
  index: number,
  sourceItemIndex: number,
): Promise<ImageTask> {
  const prompt = asOptionalString(raw.prompt) ?? defaults.prompt;
  const model = asOptionalString(raw.model) ?? defaults.model;
  if (!prompt) throw new Error(`Task ${index} is missing prompt`);
  if (!model) throw new Error(`Task ${index} is missing model`);

  const extraBody = {
    ...defaults.extraBody,
    ...parseJsonObject(raw.extraBody, `tasks[${index}].extraBody`),
  };
  const imagesValue = raw.images ?? getPath(items[sourceItemIndex]?.json, defaults.imagesField);
  const binaryProperties = raw.binaryProperties === undefined
    ? defaults.binaryProperties
    : splitCsv(raw.binaryProperties);

  return {
    index,
    sourceItemIndex,
    prompt,
    model,
    images: await normalizeImages(
      context,
      items,
      imagesValue,
      binaryProperties,
      sourceItemIndex,
    ),
    negativePrompt: asOptionalString(raw.negativePrompt) ?? defaults.negativePrompt,
    size: asOptionalString(raw.size) ?? defaults.size,
    aspectRatio: asOptionalString(raw.aspectRatio) ?? defaults.aspectRatio,
    n: asOptionalNumber(raw.n) ?? defaults.n,
    seed: asOptionalNumber(raw.seed) ?? defaults.seed,
    responseFormat: asOptionalString(raw.responseFormat) ?? defaults.responseFormat,
    extraBody,
  };
}

export async function normalizeTasks(
  context: IExecuteFunctions,
  items: INodeExecutionData[],
  inputMode: 'items' | 'taskArray',
  tasksField: string,
  getDefaults: (itemIndex: number) => TaskDefaults,
): Promise<ImageTask[]> {
  if (inputMode === 'items') {
    return Promise.all(items.map(async (item, index) => {
      const defaults = getDefaults(index);
      return buildTask(context, items, item.json, defaults, index, index);
    }));
  }

  const rawTasks = getPath(items[0]?.json, tasksField);
  if (!Array.isArray(rawTasks)) {
    throw new Error(`Task Array mode expects an array at "${tasksField}"`);
  }
  const defaults = getDefaults(0);
  return Promise.all(rawTasks.map(async (raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`Task ${index} must be an object`);
    }
    const sourceItemIndex = Number.isInteger(Number((raw as Record<string, unknown>).itemIndex))
      ? Number((raw as Record<string, unknown>).itemIndex)
      : 0;
    if (!items[sourceItemIndex]) throw new Error(`Task ${index} references missing item ${sourceItemIndex}`);
    return buildTask(
      context,
      items,
      raw as IDataObject,
      defaults,
      index,
      sourceItemIndex,
    );
  }));
}
