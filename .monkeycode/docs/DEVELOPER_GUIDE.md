# 开发指南

## 环境要求

- Node.js 22 或更高版本
- npm 10 或兼容版本
- 浏览器环境用于网页客户端验证

## 安装与运行客户端

```bash
npm install
```

该应用的网页入口为根目录 `index.html`。本地预览可使用任意静态服务器，但需确认请求访问的是当前工作区中的 HTML、脚本和 Service Worker。

## 测试客户端

现有客户端测试位于 `tests/`，可按变更范围运行，例如：

```bash
node --test tests/character-memory-deletion.test.js tests/chat-output-parser.test.js
```

部分测试依赖浏览器或未安装的测试库，运行前需确认项目本地依赖状态。

## Android 资源同步

修改根目录网页资源后运行：

```bash
npm run android:sync
```

该命令执行 `prepare:www` 生成 `www/`，并通过 Capacitor 同步到 Android 工程资源目录。资源清单由 `scripts/prepare-www.mjs` 固定维护，新增根目录网页文件时需要同步更新该清单。

## 桥接服务开发

桥接服务使用独立依赖目录：

```bash
cd bridge
npm install
npm test
npm start
```

本地配置可从 `bridge/.env.example` 复制为 `bridge/.env`，并填入占位符对应的真实值。`bridge/.env` 与 `bridge/state/` 已被 `.gitignore` 排除，禁止提交真实令牌或密钥。

桥接代码使用 ES modules。HTTP 响应统一通过 `src/http.mjs` 输出，作用域鉴权通过 `src/auth.mjs` 执行，状态文件通过 `src/state-store.mjs` 串行更新并原子替换。

## 客户端桥接开发

客户端的桥接逻辑位于根目录 `bridge-client.js`，不依赖页面渲染。`index.html` 负责在启动时创建 `createClientRuntime`，在保存桥接配置后重启运行时。外部回合管线位于 `external-turn.js`，承担来源与外部消息幂等、消息元数据和微信文本投影；`mcp-tools.js` 承担逐 owner 工具开关、首次披露、schema 命名和工具载荷净化。`index.html` 通过共享的 `commitChatReply` 让手动聊天与外部回合复用回复解析、状态提取、消息提交、记忆事实和 `rememberChatTurn`，并在助手和角色回复循环中消费已披露的外部 MCP 工具；工具轮使用非流式请求，角色工具阶段结束后再请求最终纯文本回复。微信入站事件和角色 MCP 生成回复都接入 `processExternalChatTurn`。角色 MCP 读写由 `_handleRoleMcpRequest` 执行，写入在确认后再次检查配置、角色范围和请求有效期。

客户端桥接测试使用独立 Node 测试：

```bash
node --test tests/bridge-client.test.js tests/role-mcp-page.test.js
node --test tests/external-turn.test.js tests/external-turn-page.test.js
node --test tests/mcp-tools.test.js tests/mcp-tools-page.test.js
```

`tests/external-turn-page.test.js` 覆盖微信入站串行、出站断线重交及过期回写；`bridge/test/outbound.test.mjs` 使用模拟微信接口验证窗口与投递回执。真实微信端投递需要在配置好的客服账号上单独验收。

`tests/mcp-tools-page.test.js` 覆盖外部 MCP 关闭时停止目录刷新和工具调用、审批等待期间关闭开关，以及保留逐工具设置；`tests/external-turn-page.test.js` 覆盖桥接诊断失败时普通聊天提交与记忆更新仍可用。

桥接状态和恢复测试可运行 `npm --prefix bridge test`。失败出站项只有在截止时间内且供应商结果可安全重试时才提供操作；已经确认发送的回复会从 `sentParts` 之后恢复。

普通全量备份不会导出 `bridge.clientToken`；导出弹窗中必须明确勾选凭据选项才包含令牌。导入桥接配置通过 `mergeImportedBridgeConfig` 保留当前设备的令牌。连接测试和连接中心错误使用 `describeBridgeError` 按网络、协议、鉴权或状态接口层展示。
