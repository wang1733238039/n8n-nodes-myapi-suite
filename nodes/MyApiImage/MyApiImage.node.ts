import { VersionedNodeType } from 'n8n-workflow';
import { createV2Node } from '../../v2/node';
import { MyApiImageV1 } from './MyApiImageV1';
export class MyApiImage extends VersionedNodeType {
  constructor() {
    super({ 1: new MyApiImageV1(), 2: createV2Node('image') }, { displayName: 'MyAPI Image', name: 'myApiImage', icon: 'fa:image', group: ['transform'], defaultVersion: 2, description: '图片 API · 同步异步、提交查询与统一输出' });
  }
}
