# 接口文档

## 桥接服务 HTTP 接口

桥接服务响应使用固定 JSON 封套：

```json
{
  "ok": true,
  "data": {},
  "error": null,
  "requestId": "req_..."
}
```

失败响应包含 `ok: false`、`data: null` 和带 `code`、`message`、`retryable` 的 `error` 对象。

### `GET /health`

无需鉴权。返回服务就绪状态和 `protocolVersion: 1`。

### `GET /api/status`

要求 `Authorization: Bearer <admin-token>`。返回协议版本以及各令牌、微信客服配置的存在标记。响应不包含令牌或密钥的真实值。

### 客户端、微信与 MCP 端点

| 方法与路径 | 作用 |
|------|------|
| `GET/POST /wechat/kf/callback` | 微信客服回调验证、解密和事件入站 |
| `GET /api/client/events` | 需要 client token 的 SSE 事件流 |
| `POST /api/client/events/:eventId/ack` | 幂等确认收件箱事件 |
| `POST /api/client/wechat/replies` | 按幂等键提交微信出站回复 |
| `POST /api/client/wechat/replies/:id/retry` | 重试失败的可重试出站回复 |
| `POST /api/client/wechat/static-replies` | 入队静态文本回复 |
| `GET /api/client/mcp/tools` | 刷新并返回外部 MCP 工具目录 |
| `POST /api/client/mcp/tools/:toolName/call` | 经 schema 校验和超时控制调用工具 |
| `POST /api/client/bindings` | 创建一次性微信绑定码 |
| `GET /api/client/bindings` | 列出绑定及最新投递状态 |
| `DELETE /api/client/bindings/:bindingId` | 撤销绑定并产生 `binding.changed` 事件 |
| `GET /api/client/status` | 分层就绪状态、队列数量和工具摘要 |

客户端状态还返回 `features.callback`、`features.wechatAccount`、`features.externalMcp` 各层就绪状态与错误分类，以及 `failedItems`。`POST /api/client/wechat/replies/:id/retry` 和 `POST /api/client/wechat/retrievals/:id/retry` 只接受仍在有效期且可重试的失败项，更新原队列记录并保留原幂等键。

微信入站回复提交 `bindingId`、`inboundMessageId`、`idempotencyKey`、纯文本 `parts` 和回复的 `localMessageIds`；桥接校验入站消息属于该绑定。SSE `wechat.delivery` 回执包含 `bindingId`、`inboundMessageId`、`roleScope`、`localMessageIds` 和 `state`（`sent`、`failed` 或 `expired`），供客户端更新原回复。

### `POST /mcp`

要求 `Authorization: Bearer <role-token>`。使用 Streamable HTTP 提供固定角色操作：`list_roles`、`get_role`、`get_role_memory`、`get_role_history`、`append_user_message`、`generate_role_reply`、`send_role_message`。读写请求写入 `mcp.request` 收件箱事件，等待本地客户端确认；客户端离线时返回 `client_offline` 并保留有界队列。

`list_roles` 可省略 `roleScope`；其他操作使用 `roleScope` 指定角色范围，历史 `limit` 支持 1 至 200（默认 50）。`generate_role_reply` 传入文本时追加消息再回复，省略文本时接续当前对话。`send_role_message` 的 `channel` 默认为 `local`，指定 `wechat-kf` 时要求唯一的有效绑定。写入须启用角色 MCP 写权限并在本地逐次确认；取消返回 `mcp_write_rejected`。微信发送结果包含本地消息 ID 和投递状态，`queued` 表示桥接已接受入队，`expired` 表示本地消息已保留且微信投递窗口已过期。

### 错误状态

| 状态码 | code | 含义 |
|------|------|------|
| 401 | `unauthorized` | 缺少令牌或令牌无效 |
| 403 | `forbidden` | 令牌有效但作用域不匹配 |
| 404 | `not_found` | 路径不存在 |
| 503 | `storage_failure` | 桥接状态存储不可用 |

## 桥接配置

环境变量由 `bridge/src/config.mjs` 加载，进程环境变量覆盖 `bridge/.env`：

| 变量 | 默认值 | 作用 |
|------|--------|------|
| `BRIDGE_HOST` | `127.0.0.1` | 监听地址 |
| `BRIDGE_PORT` | `8787` | 监听端口 |
| `BRIDGE_PUBLIC_BASE_URL` | 空 | 对外基地址 |
| `BRIDGE_CLIENT_TOKEN` | 空 | 本地客户端作用域令牌 |
| `BRIDGE_ADMIN_TOKEN` | 空 | 管理作用域令牌 |
| `BRIDGE_ROLE_TOKEN` | 空 | 角色 MCP 作用域令牌 |
| `BRIDGE_STATE_DIR` | `./state` | 状态文件目录 |
| `BRIDGE_MCP_SERVERS` | `{}` | 外部 MCP 服务 JSON 配置，含 HTTP URL/凭据或 stdio 命令/环境 |
| `BRIDGE_MCP_TOOL_TIMEOUT_MS` | `30000` | 外部工具调用和目录请求超时 |
| `BRIDGE_ROLE_MCP_TIMEOUT_MS` | `30000` | 角色 MCP 等待本地确认的超时 |
| `BRIDGE_ROLE_MCP_QUEUE_TTL_MS` | `300000` | 离线角色 MCP 请求保留时间 |
| `WECHAT_KF_*` | 空 | 微信客服配置 |

`bridge/.env.example` 仅提供占位值。

## 状态存储接口

`BridgeStateStore` 暴露以下方法：

- `init()`：创建状态目录。
- `read(collection)`：读取 `bindings`、`inbox` 或 `wechat` 集合。
- `update(collection, updater)`：在串行队列中读取、修改、裁剪并原子写入集合。
- `flush()`：等待当前写队列完成。

每个集合对应独立 JSON 文件：`bindings.json`、`inbox.json`、`wechat.json`。存储失败抛出带 `code: storage_failure` 的 `BridgeStorageError`。

### MCP 模块

- `ExternalMcpManager`：按配置创建 HTTP 或 stdio MCP 客户端，维护服务状态和工具目录，执行 schema 校验、超时和结果大小限制。
- `RoleMcpService`：注册固定角色 MCP 工具，将请求写入 `inbox` 的 `mcp.request` 事件并等待客户端确认。

### 客户端桥接模块

根目录 `bridge-client.js` 暴露 `globalThis.OtomeBridgeClient`，提供配置规范化、掩码、连接测试、状态刷新、事件确认、微信回复、绑定码创建/列表/撤销、MCP 工具目录与调用、SSE 事件流和 `createClientRuntime`。运行时通过页面注入的确认缓存与事件处理钩子工作；页面启动时创建并刷新快照，保存配置后重启，页面卸载时停止。普通全量导出写入不含 `clientToken` 的 `bridge` 配置；导入时保留本机 `clientToken`，显式勾选凭据导出才会包含令牌。

根目录 `external-turn.js` 暴露 `globalThis.OtomeExternalTurn`，提供来源与投递状态规范化、消息元数据归一化、有界幂等索引、`createExternalTurn` 回合运行器、`projectWechatText` 微信纯文本投影、`localMessageIds` 和 `createExternalTurn`。页面以 `(source, externalMessageId)` 为外部消息身份，成功回合返回本地用户与回复消息标识及带回执幂等键的出站投影。

根目录 `mcp-tools.js` 暴露 `globalThis.OtomeMcpTools`，提供逐 owner 允许列表存储（`externalMcpToolSettings`）、目录默认关闭、首次启用披露、`server/tool` 到模型函数名的有界唯一映射与反向解析、审批模式判定、结构化成功/错误结果以及工具载荷净化。模型只接收已启用且已披露工具的 schema；交互审批展示服务名、工具名和参数；工具结果通过结构化消息返回模型循环，带 `toolPayload`、`toolCalls` 或 `toolCallsResult` 的消息在历史、记忆和微信出站投影中被过滤。
