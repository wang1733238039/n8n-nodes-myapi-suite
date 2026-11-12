# Docker n8n 部署与回退

## 从确定提交构建

使用独立干净 checkout，先记录 `git rev-parse HEAD`。执行 `npm ci`、`npm run typecheck`、`npm test`、`npm run build`、`npm pack`，记录安装包 SHA256。构建不需要供应商密钥。

部署记录保存在服务器私有目录，至少包含 Git commit、包版本、安装包 SHA256、n8n 版本、部署时间和备份位置。只有版本号不足以证明线上对应哪次源码。

## 更新插件

1. 确认当前容器、n8n 数据挂载位置、已安装包和正在运行的任务。安排无任务运行的窗口。
2. 备份现有插件目录、n8n 社区节点目录中的 package.json/package-lock.json，以及本次涉及的工作流快照。备份留在服务器私有目录。
3. 将本次安装包上传服务器，再复制到目标容器。下面命令中的文件名需替换为本次构建产物：

```bash
docker cp n8n-nodes-myapi-suite-0.2.0.tgz n8n:/tmp/n8n-nodes-myapi-suite-0.2.0.tgz
docker exec -u node -w /home/node/.n8n/nodes n8n npm install --omit=dev /tmp/n8n-nodes-myapi-suite-0.2.0.tgz
docker restart n8n
```

4. 检查健康接口、容器日志和安装包版本。确认三个节点已加载、v1 仍保留、新节点默认版本为 2。
5. 对本次涉及的业务工作流做回归。工作流从 v1 升级为 v2 时同时转换参数和下游输出读取；不能仅改 `typeVersion`。
6. 若上层应用来自同步 n8n API，重新检查成功执行快照与同步版本，再验收应用真实页面的输入布局和本次结果展示。

容器名称和路径按现场核实。更新插件不需要升级 n8n，也不应把运行中的 n8n 数据目录放进 Git。

## 验收与回退

自动化测试使用模拟供应商，不代表真实计费接口已验收。图片同步返回和异步查询分别记录证据；LLM、Image、Video 的现场结果分别记录。超时先核查原 execution 和供应商 taskId，不能盲目再次提交。

若插件或工作流回归失败，在无运行任务时恢复本次备份的插件与安装清单，并恢复本次实际修改的工作流版本；重启后重新检查健康和业务流程。仅恢复包版本号不能替代恢复对应文件。应用配置回退使用更新前导出的应用快照。
