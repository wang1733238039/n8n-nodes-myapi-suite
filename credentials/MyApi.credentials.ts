import type { ICredentialType, INodeProperties } from 'n8n-workflow';

export class MyApi implements ICredentialType {
  name = 'myApi';

  displayName = 'MyAPI';

  properties: INodeProperties[] = [
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: 'https://api.openai.com',
      placeholder: 'https://api.example.com',
      required: true,
      description: 'API 服务根地址，三个节点可共用；模型名称请在各节点中单独填写',
    },
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      required: true,
    },
    {
      displayName: 'Authentication',
      name: 'authType',
      type: 'options',
      options: [
        { name: 'Bearer Token', value: 'bearer' },
        { name: 'Custom Header', value: 'customHeader' },
      ],
      default: 'bearer',
    },
    {
      displayName: 'Header Name',
      name: 'headerName',
      type: 'string',
      default: 'Authorization',
      displayOptions: { show: { authType: ['customHeader'] } },
    },
    {
      displayName: 'Header Prefix',
      name: 'headerPrefix',
      type: 'string',
      default: '',
      displayOptions: { show: { authType: ['customHeader'] } },
    },
    {
      displayName: 'Common Headers JSON',
      name: 'commonHeaders',
      type: 'json',
      default: '{}',
      description: 'Optional headers shared by all three MyAPI nodes',
    },
  ];
}
