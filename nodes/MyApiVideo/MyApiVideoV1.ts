import type { IExecuteFunctions, INodeExecutionData, INodeType, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { executeMyApiVideo } from './execute';

export class MyApiVideoV1 implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'MyAPI Video',
    name: 'myApiVideo',
    icon: 'fa:video',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"]}}',
    description: '调用视频生成接口，支持文生视频、图生视频、异步任务和并发轮询',
    defaults: { name: 'MyAPI Video' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'myApi', required: true }],
    properties: [
      {
        displayName: 'Operation', name: 'operation', type: 'options',
        options: [
          { name: 'Auto', value: 'auto' },
          { name: 'Text to Video', value: 'textToVideo' },
          { name: 'Image to Video', value: 'imageToVideo' },
        ], default: 'auto',
      },
      { displayName: 'Model', name: 'model', type: 'string', default: '', required: true },
      { displayName: 'Prompt', name: 'prompt', type: 'string', typeOptions: { rows: 5 }, default: '={{$json.prompt}}' },
      { displayName: 'Image Field', name: 'imageField', type: 'string', default: 'image', description: 'Input JSON field containing an image URL, Data URL or Base64 value' },
      { displayName: 'Binary Property', name: 'binaryProperty', type: 'string', default: '', description: 'Optional n8n binary property used as the reference image' },
      { displayName: 'Submit Path', name: 'submitPath', type: 'string', default: '/v1/videos/generations', required: true },
      {
        displayName: 'Request Format', name: 'requestFormat', type: 'options',
        options: [{ name: 'JSON', value: 'json' }, { name: 'Multipart Form Data', value: 'multipart' }], default: 'json',
      },
      { displayName: 'Image Body Field', name: 'imageBodyField', type: 'string', default: 'image' },
      {
        displayName: 'Execution Mode', name: 'executionMode', type: 'options',
        options: [{ name: 'Wait for Completion', value: 'wait' }, { name: 'Submit Only', value: 'submitOnly' }], default: 'wait',
      },
      { displayName: 'Task ID Paths', name: 'taskIdPaths', type: 'string', default: 'task_id,taskId,id,data.task_id,data.taskId,data.id' },
      { displayName: 'Submit Result Paths', name: 'submitResultPaths', type: 'string', default: 'data.url,url,video_url,videoUrl,data.video_url,data.videoUrl,data[].url,videos[].url' },
      { displayName: 'Poll Path', name: 'pollPath', type: 'string', default: '/v1/videos/tasks/{taskId}', displayOptions: { show: { executionMode: ['wait'] } } },
      {
        displayName: 'Poll Method', name: 'pollMethod', type: 'options',
        options: [{ name: 'GET', value: 'GET' }, { name: 'POST', value: 'POST' }], default: 'GET', displayOptions: { show: { executionMode: ['wait'] } },
      },
      { displayName: 'Poll Body JSON', name: 'pollBody', type: 'json', default: '{"id":"{taskId}"}', displayOptions: { show: { executionMode: ['wait'], pollMethod: ['POST'] } } },
      { displayName: 'Status Path', name: 'statusPath', type: 'string', default: 'data.status', displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Success Statuses', name: 'successStatuses', type: 'string', default: 'SUCCESS,succeeded,completed', displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Pending Statuses', name: 'pendingStatuses', type: 'string', default: 'IN_PROGRESS,NOT_START,PENDING,running,processing,queued', displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Failure Statuses', name: 'failureStatuses', type: 'string', default: 'FAILURE,failed,error,cancelled,canceled', displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Poll Result Paths', name: 'pollResultPaths', type: 'string', default: 'data.url,url,video_url,videoUrl,data.video_url,data.videoUrl,data[].url,videos[].url', displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Poll Interval (Seconds)', name: 'pollIntervalSeconds', type: 'number', default: 5, typeOptions: { minValue: 1, maxValue: 60 }, displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Poll Timeout (Seconds)', name: 'pollTimeoutSeconds', type: 'number', default: 900, typeOptions: { minValue: 10, maxValue: 7200 }, displayOptions: { show: { executionMode: ['wait'] } } },
      { displayName: 'Duration (Seconds)', name: 'durationSeconds', type: 'number', default: 0, description: '0 means omit', typeOptions: { minValue: 0 } },
      { displayName: 'Aspect Ratio', name: 'aspectRatio', type: 'string', default: '', placeholder: '16:9' },
      { displayName: 'Size', name: 'size', type: 'string', default: '', placeholder: '1080p' },
      { displayName: 'Seed', name: 'seed', type: 'number', default: -1, description: '-1 means omit' },
      { displayName: 'Extra Body JSON', name: 'extraBody', type: 'json', default: '{}' },
      { displayName: 'Additional Headers JSON', name: 'additionalHeaders', type: 'json', default: '{}' },
      { displayName: 'Concurrency', name: 'concurrency', type: 'number', default: 2, typeOptions: { minValue: 1, maxValue: 10 } },
      { displayName: 'Retry Count', name: 'retryCount', type: 'number', default: 2, typeOptions: { minValue: 0, maxValue: 10 } },
      { displayName: 'Request Timeout (Seconds)', name: 'timeoutSeconds', type: 'number', default: 180, typeOptions: { minValue: 5, maxValue: 1800 } },
      { displayName: 'Continue on Error', name: 'continueOnError', type: 'boolean', default: false },
      { displayName: 'Include Sanitized Raw Response', name: 'includeRaw', type: 'boolean', default: false },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    return executeMyApiVideo(this);
  }
}
