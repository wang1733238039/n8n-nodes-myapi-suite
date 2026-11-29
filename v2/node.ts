import { NodeConnectionTypes } from 'n8n-workflow';
import type { IExecuteFunctions, INodeProperties, INodeType } from 'n8n-workflow';
import type { Kind } from './contracts';
import { adaptersFor } from './adapters';
import { executeV2 } from './execute';

const str = (name: string, displayName: string, value = '', extra: Partial<INodeProperties> = {}): INodeProperties => ({ displayName, name, type: 'string', default: value, ...extra });
const num = (name: string, displayName: string, value: number, min = 0, max = 10000): INodeProperties => ({ name, displayName, type: 'number', default: value, typeOptions: { minValue: min, maxValue: max } });
const choice = (name: string, displayName: string, options: [string, string][], value: string, extra: Partial<INodeProperties> = {}): INodeProperties => ({ name, displayName, type: 'options', options: options.map(([name, value]) => ({ name, value })), default: value, ...extra });

export function createV2Node(kind: Kind): INodeType {
  const title = { llm: 'LLM', image: 'Image', video: 'Video' }[kind];
  const generating = kind === 'llm' ? {} : { displayOptions: { show: { taskAction: ['wait', 'submit'] } } };
  const properties: INodeProperties[] = [
    { displayName: '连接凭证只保存地址和密钥；模型与提示词由当前节点单独配置。', name: 'connectionNotice', type: 'notice', default: '' },
    choice('adapter', '接口协议 / 适配器', adaptersFor(kind).map(a => [a.label, a.id]), kind === 'llm' ? 'chat' : kind === 'image' ? 'images-compatible' : 'video-task'),
  ];
  if (kind !== 'llm') {
    properties.push(choice('taskAction', '任务操作', [['生成并等待完成', 'wait'], ['仅提交 · 返回任务 ID', 'submit'], ['查询已有任务 · 不重新生成', 'query']], 'wait', { displayOptions: kind === 'image' ? { hide: { adapter: ['images-sync'] } } : undefined }));
    properties.push(str('existingTaskId', '已有任务 ID', '', { required: true, displayOptions: { show: { taskAction: ['query'] } }, description: '填写上次返回的 taskId；查询操作不会发送生成请求' }));
  }
  properties.push(str('model', '模型名称', '', { required: true, description: '固定值或 n8n 表达式。不会自动读取输入 JSON 中的 model。', ...generating }));
  if (kind === 'image') properties.push(choice('operation', '生成类型', [['图像编辑 / 多图参考', 'edit'], ['文本生成图片', 'generate']], 'edit', generating));
  if (kind === 'llm') properties.push(str('systemPrompt', '系统提示词', '', { typeOptions: { rows: 3 } }));
  properties.push(str('prompt', kind === 'llm' ? '用户提示词' : '生成提示词', '={{$json.prompt}}', { typeOptions: { rows: 5 }, ...generating }));
  properties.push({ displayName: kind === 'llm' ? '参考图片 · 可选' : '参考图片', name: 'references', type: 'json', default: kind === 'image' ? '={{$json.images}}' : '[]', description: '数组：URL、{url}、{dataUrl}、{base64} 或 {binaryProperty}。图像编辑按数组顺序传递多张图。', ...generating });
  const options: INodeProperties[] = kind === 'llm' ? [
    num('temperature', 'Temperature', 0.7, 0, 2), num('top_p', 'Top P', 1, 0, 1), num('max_tokens', '最大输出 Tokens', 2048, 1, 1000000), choice('outputFormat', '输出格式', [['文本', 'text'], ['JSON 对象', 'json']], 'text'),
  ] : [str('aspect_ratio', '画面比例', kind === 'image' ? '3:4' : '9:16'), str('size', '输出尺寸', kind === 'image' ? '1K' : '720p'), num('seed', '随机种子 · -1 为不传', -1, -1, 2147483647), ...(kind === 'image' ? [num('n', '图片数量', 1, 1, 10), str('negative_prompt', '反向提示词'), choice('response_format', '上游返回格式', [['URL', 'url'], ['Base64 JSON', 'b64_json']], 'url')] : [num('duration', '视频时长 / 秒', 5, 1, 120)])];
  if (kind === 'video') options.push(
    { displayName: '生成音频 · 需模型支持', name: 'generate_audio', type: 'boolean', default: true },
    choice('video_mode', '视频生成模式 · 需模型支持', [['全能参考', 'omni_reference'], ['图片参考', 'image_reference'], ['文生视频', 'text_to_video']], 'omni_reference'),
  );
  properties.push({ displayName: '生成选项', name: 'options', type: 'collection', placeholder: '添加生成选项', default: {}, options, ...generating });
  if (kind === 'image') properties.push(choice('outputMode', '输出媒体格式', [['URL', 'url'], ['Binary', 'binary'], ['URL + Binary', 'both']], 'url'));
  properties.push(str('requestId', '请求标识', '={{$execution.id + ":" + $itemIndex}}', { description: '用于排查本次调用；不等同于供应商任务 ID' }));
  const advanced: INodeProperties[] = [
    str('submitPath', '提交接口路径', '', { description: '留空使用协议默认值。只允许凭证地址同源接口。' }),
    str('resultPaths', '结果字段路径', '', { description: '留空使用适配器默认映射；多个路径以英文逗号分隔' }),
    { displayName: '额外请求参数 JSON', name: 'extraBody', type: 'json', default: '{}', description: '不能覆盖明确配置的模型名称、提示词和生成选项' },
    { displayName: '附加请求头 JSON', name: 'additionalHeaders', type: 'json', default: '{}' },
    str('idempotencyHeader', '供应商幂等 Header 名', '', { description: '仅在供应商明确支持幂等时配置，例如 Idempotency-Key' }),
  ];
  if (kind === 'llm') advanced.push({ displayName: 'Messages JSON · Chat 协议', name: 'messagesJson', type: 'json', default: '', description: '显式消息数组会替换系统和用户提示词；仅用于 Chat 协议' });
  else advanced.push(str('pollPath', '任务查询路径', '', { description: '留空使用所选适配器默认查询路径；显式填写时优先使用当前值。' }), choice('pollMethod', '查询方式', [['GET', 'GET'], ['POST', 'POST']], 'GET'), { displayName: '查询请求 JSON', name: 'pollBody', type: 'json', default: '{"id":"{taskId}"}' }, str('taskIdPaths', '任务 ID 字段路径', 'task_id,taskId,id,data.task_id,data.taskId,data.id'), str('statusPath', '状态字段路径', 'status,data.status'), str('successStatuses', '成功状态', 'success,succeeded,completed'), str('pendingStatuses', '等待状态', 'submitted,pending,queued,running,processing,process,in_progress,not_start'), str('failureStatuses', '失败状态', 'failed,failure,error,cancelled,canceled,rejected'), str('imagesField', '参考图请求字段', kind === 'image' ? 'images' : 'image'));
  if (kind === 'image') advanced.push(choice('requestFormat', '编辑请求格式', [['Multipart Form Data', 'multipart'], ['JSON 图片数组', 'json']], 'multipart'), str('multipartImageField', 'Multipart 图片字段', 'image'));
  properties.push({ displayName: '高级 · 协议参数与字段映射', name: 'advanced', type: 'collection', placeholder: '添加协议配置', default: {}, options: advanced });
  properties.push({ displayName: '运行设置', name: 'execution', type: 'collection', placeholder: '添加运行设置', default: {}, options: [
    num('concurrency', '单次批量并发', kind === 'video' ? 2 : 3, 1, 20), num('requestTimeoutSeconds', '单次请求超时 / 秒', 200, 5, 1800), num('waitTimeoutSeconds', '任务等待上限 / 秒', 600, 10, 7200), num('pollIntervalSeconds', '查询间隔 / 秒', 5, 1, 60), num('queryRetries', '查询失败重试次数', 2, 0, 10),
    choice('submitRetry', '生成请求重试策略', [['保守 · 接单未知时停止自动重提', 'safe'], ['供应商支持幂等时重试', 'idempotent']], 'safe'), num('submitRetries', '幂等提交重试次数', 1, 0, 5),
    choice('failureMode', '单条任务失败时', [['停止并报告错误', 'stop'], ['输出错误项，继续其他任务', 'continue']], 'stop'),
    { displayName: '包含脱敏后的上游响应', name: 'includeRaw', type: 'boolean', default: false },
  ] });
  properties.push(str('idempotencyKey', '提交幂等键 · 仅用于已支持的供应商', '', { description: '同一业务操作重试时必须保持不变；不同任务必须不同' }));
  properties.push({ displayName: '并发只限制本次节点执行。多个工作流共享供应商时仍需供应商级限流。submitted/running 不代表已生成完成。', name: 'policyNotice', type: 'notice', default: '' });
  return {
    description: { displayName: `MyAPI ${title}`, name: `myApi${title === 'LLM' ? 'Llm' : title}`, group: ['transform'], version: 2, icon: kind === 'llm' ? 'fa:comment-dots' : kind === 'image' ? 'fa:image' : 'fa:video', subtitle: '={{$parameter["model"]}}', description: '共享连接、独立参数、协议适配与标准任务结果', defaults: { name: `MyAPI ${title}` }, inputs: [NodeConnectionTypes.Main], outputs: [NodeConnectionTypes.Main], credentials: [{ name: 'myApi', required: true }], properties },
    async execute(this: IExecuteFunctions) { return executeV2(this, kind); },
  };
}
