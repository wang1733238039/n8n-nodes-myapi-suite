import { VersionedNodeType } from 'n8n-workflow';
import { createV2Node } from '../../v2/node';
import { MyApiVideoV1 } from './MyApiVideoV1';
export class MyApiVideo extends VersionedNodeType {
  constructor() {
    super({ 1: new MyApiVideoV1(), 2: createV2Node('video') }, { displayName: 'MyAPI Video', name: 'myApiVideo', icon: 'fa:video', group: ['transform'], defaultVersion: 2, description: '视频 API · 异步任务、提交查询与统一输出' });
  }
}
