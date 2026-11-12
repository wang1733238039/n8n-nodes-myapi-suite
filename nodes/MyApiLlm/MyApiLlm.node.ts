import { VersionedNodeType } from 'n8n-workflow';
import { createV2Node } from '../../v2/node';
import { MyApiLlmV1 } from './MyApiLlmV1';
export class MyApiLlm extends VersionedNodeType {
  constructor() {
    super({ 1: new MyApiLlmV1(), 2: createV2Node('llm') }, { displayName: 'MyAPI LLM', name: 'myApiLlm', icon: 'fa:comment-dots', group: ['transform'], defaultVersion: 2, description: '语言模型 API · 独立模型配置与统一输出' });
  }
}
