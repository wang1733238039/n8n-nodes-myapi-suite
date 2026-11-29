# n8n-nodes-myapi-suite

一个包内提供 `MyAPI LLM`、`MyAPI Image` 和 `MyAPI Video` 三个 n8n 节点。

## 源码维护

本仓库是节点包源码的唯一维护入口。后续改动先提交 Git，再从确定的 commit 构建、验证并部署。仓库包含三个节点、公共模块、自动化测试及锁文件；业务工作流和凭证由部署环境管理。

开发流程见 [维护说明](CONTRIBUTING.md)，Docker 安装、验收和回退见 [部署说明](docs/deployment.md)。

## 安装

```bash
npm install n8n-nodes-myapi-suite-0.2.1.tgz
```

重启 n8n 后，新建 `MyAPI` Credential，填写 Base URL、API Key 和认证方式。

## 节点

- `MyAPI LLM`：Chat Completions、Responses、自定义 JSON。
- `MyAPI Image`：文生图、图生图、多图、同步/异步自动兼容。
- `MyAPI Video`：文生视频、图生视频、任务提交和轮询。

## 知否网关视频

在现有 `MyAPI Video` v2 中选择“知否网关 · 多图参考异步视频”。凭证 Base URL 填完整公开 API 基址（例如 `https://api.zhiai.art/api/v1`），模型从当前账号目录选择，不预设账号权限或渠道。

此适配器使用 `video/generations` 提交、`ai/result/{taskId}` 查询，按输入顺序把全部参考图编码为 `content[]` 中的 `reference_image`，并映射比例、分辨率、时长与音频选项。生成模式需与目标模型能力一致；该参考图入口不承担首尾帧、视频或音频素材输入。上游 `process` 映射为运行中，成功结果为 `data.videos[]`；失败保留任务 ID 和脱敏原因。高级查询路径留空时使用所选协议默认值，已保存的显式覆盖仍然有效。

网关包含多个来源时，应使用账号授权或网关明确支持的服务组限制来源。只选择模型别名不等于锁定某一个上游，不能据此声称没有走特定渠道。

所有接口路径、模型名称和业务参数都保存在当前节点实例中。

## 新版参数与凭证

同一个 MyAPI 凭证保存 Base URL、API Key、认证方式和公共请求头。模型、提示词、尺寸和时长由各节点分别配置。固定模型不会被输入 JSON 的同名字段覆盖；需要动态模型时明确使用 n8n 表达式。

常用字段在主面板；生成选项、高级协议参数和运行设置使用原生折叠参数组。参考图数组支持 URL、{url}、{dataUrl}、{base64}、{binaryProperty}。Multipart 图片按原顺序上传，以文件签名确认 MIME。

## 提交、查询与重试

图片和视频提供生成并等待、仅提交、查询已有任务三种操作。查询操作不发送生成请求；同步协议仅支持生成。submitted/running 不代表已完成，只有 completed 才可读取最终结果。等待超时保留 taskId，可稍后查询。

默认不重试生成请求；网络结果未知时报告 submission_unknown，防止重复收费。只有供应商明确支持幂等 Header 且提供稳定幂等键时，才启用提交重试。查询和下载与生成分离。并发只限制本次节点执行，不是跨工作流的全局供应商限流。

## 输出与兼容

v2 统一输出 contractVersion、kind、success、status、taskId、model、data、meta、error。语言结果为 data.text/json/usage，图片为 data.images[]，视频为 data.videos[]；meta.requestId 与供应商 taskId 含义不同。错误消息和可选上游响应脱敏。

原节点类型和凭证类型保持不变；已保存 typeVersion=1 的工作流继续走旧实现，新节点默认 typeVersion=2。迁移时显式转换参数和下游结果路径，不能只修改版本数字。

## 维护与扩展

v2/adapters.ts 注册协议适配器，v2/task.ts 负责提交查询等待，v2/media.ts 负责媒体输入输出，v2/contracts.ts 定义契约，v2/node.ts 定义配置面板。添加供应商优先增加适配器，不复制三个节点的运行时。接口路径必须与凭证同源；下载图片不携带 API 密钥。

开发验证：npm run typecheck、npm test、npm run build、npm pack。发布包只包含 dist 和说明文件，不包含密钥及测试配置。
