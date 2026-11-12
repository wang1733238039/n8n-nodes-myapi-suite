# 开发与维护

## 源码以 Git 为准

本仓库维护一个 n8n 插件包，包含 LLM、Image、Video 三个节点及共享运行时。

修改先进入 Git，完成检查后从确定的 commit 构建安装包并部署。线上临时改动必须回到仓库形成提交，再重新构建；不能长期只改服务器上的 JavaScript。

业务应用、服装上身等 n8n 工作流、连接凭证、服务器会话和真实执行记录由各部署环境管理，不纳入本源码仓库。

## 本地验证

推荐 Node.js 22。在仓库根目录执行：

```bash
npm ci
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

实际生成安装包使用 `npm pack`。GitHub Actions 对提交和 Pull Request 执行同样的基础检查；真实供应商测试需要单独授权并在部署环境执行。

## 修改边界

- 连接配置：`credentials/MyApi.credentials.ts`。
- 配置面板：`v2/node.ts`。
- 协议适配：`v2/adapters.ts`。
- 任务提交、查询和等待：`v2/task.ts`。
- 图片/视频输入输出：`v2/media.ts`。
- 输出与错误契约：`v2/contracts.ts`。
- 节点执行入口：`v2/execute.ts`；版本注册：`nodes/*/*.node.ts`。
- 旧版实现保留在 `nodes/` 与 `core/`，避免破坏已保存的 v1 工作流。

新增供应商优先扩展协议适配层。修改参数名称、节点类型、凭证类型或输出结构时，必须评估已保存工作流的兼容性，必要时保留旧版本并提供迁移说明。修改一个节点实例的模型只影响该实例；发布插件代码会影响安装该版本且使用对应节点实现的工作流。

## 提交约定

提交源码、测试、锁文件及维护文档。密钥仅保存在 n8n 凭证或私有环境中；测试使用虚构地址和假密钥。不要提交工作流导出、用户图片、供应商真实响应、执行日志、会话、`node_modules`、`dist` 或 `.tgz`。

部署和回退步骤见 [部署说明](docs/deployment.md)。
