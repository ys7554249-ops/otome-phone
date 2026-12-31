# 架构设计

## 概述

Otome Phone 是一个本地优先的网页聊天应用，并通过 Capacitor 打包为 Android 应用。主要界面和业务逻辑集中在前端 `index.html` 中，数据由浏览器本地存储和 IndexedDB 保存，Service Worker 提供离线资源缓存。项目同时包含一个独立的 Node.js 桥接服务基础层，为后续 MCP 和微信客服集成提供持久化存储、鉴权和 HTTP 响应封套。

当前桥接服务已实现配置加载、状态存储、作用域鉴权、微信客服回调与出站投递、外部 MCP 客户端管理和角色 MCP 入口。本地客户端已通过独立的 `bridge-client.js` 接入配置、鉴权 SSE 事件流、事件确认、工具调用、连接快照以及绑定码创建、列表与撤销；`external-turn.js` 提供外部回合幂等、共享回复提交、来源记忆与微信纯文本投影；`mcp-tools.js` 与 `index.html` 提供逐工具允许列表、披露与审批、助手和角色模型工具循环，以及工具载荷隔离。连接中心已展示绑定角色、客服账号、掩码外部用户标签、创建时间和最新投递状态。

`index.html` 的角色 MCP 处理器校验角色范围和写权限，逐次展示请求内容并等待本地确认。追加与发送消息携带桥接事件标识，用于识别重放；生成回复复用外部回合管线。微信发送要求唯一有效绑定，投递状态回写原消息所在分支。

微信入站按客服账号与外部用户串行执行本地回合及出站提交。客户端保存回合与出站幂等键后调用回复接口，成功提交后确认入站事件。SSE 重连仍会重放尚未确认的事件，客户端用已保存回合重交回复。桥接依据微信消息时间判断投递窗口，并通过 `wechat.delivery` 回执更新原聊天分支的回复状态。

连接状态接口分别报告回调、微信客服账号和外部 MCP readiness，并给出队列中的可操作失败项。回调拉取和微信回复按有限次数自动重试；用户重试沿用原事件身份和幂等键。多段回复记录已确认部分，只投递剩余部分；无法确认供应商是否接收的单段发送保持人工重试关闭，避免重复消息。

普通聊天和记忆提交使用本地共享管线，不依赖桥接诊断状态。外部 MCP 目录刷新、工具审批完成后的调用及实际调用入口均校验独立功能开关；关闭开关会阻止新请求并保留已保存的逐工具设置。

```mermaid
flowchart LR
    User["浏览器或 Android 用户"] --> App["index.html 客户端"]
    App --> Store["localStorage 与 IndexedDB"]
    App --> Native["native-capabilities.js"]
    App --> Assets["静态脚本与样式"]
    App <-->|"事件流、回复、工具调用"| Bridge["bridge/ Node.js 服务"]
    Bridge --> State["bridge/state JSON 文件"]
    Bridge <-->|"Streamable HTTP / stdio"| External["外部 MCP 服务"]
    ExternalClient["外部 MCP 客户端"] <-->|"Role MCP /mcp"| Bridge
```

## 技术栈

- 客户端：HTML、JavaScript、CSS、Web Storage、IndexedDB、Service Worker
- Android 包装：Capacitor 8，配置位于 `capacitor.config.json`
- 桥接服务：Node.js 22、ES modules、内置 `node:http` 与 `node:test`
- 桥接依赖：Express 5.3.0、官方 `@modelcontextprotocol/*` v2 包
- 状态存储：桥接目录下的分文件 JSON，通过临时文件与 rename 原子替换

## 项目结构

```text
.
├── index.html                    # 网页主界面与大部分客户端逻辑
├── bridge-client.js              # 无页面依赖的桥接客户端与事件运行时
├── external-turn.js              # 外部回合幂等、消息元数据与微信文本投影
├── mcp-tools.js                  # 外部 MCP 工具设置、schema 选择、披露与载荷隔离
├── sw.js                         # 静态资源缓存 Service Worker
├── native-capabilities.js        # Capacitor 原生能力桥接
├── scripts/prepare-www.mjs       # 生成 www 并同步 Android 资源
├── tests/                        # 客户端逻辑测试
└── bridge/
    ├── package.json              # 独立桥接服务依赖与测试命令
    ├── src/config.mjs            # 环境变量与 .env 加载
    ├── src/state-store.mjs       # JSON 持久化状态存储
    ├── src/auth.mjs              # client/admin/role 作用域鉴权
    ├── src/http.mjs              # 统一响应封套与错误映射
    ├── src/wechat-kf.mjs         # 微信客服回调与消息 API
    ├── src/bindings.mjs          # 绑定码、路由和收件箱确认
    ├── src/outbound.mjs          # 微信出站状态机
    ├── src/events.mjs            # 客户端 SSE 事件流
    ├── src/mcp-manager.mjs       # 外部 MCP 客户端管理与工具目录
    ├── src/role-mcp.mjs          # 角色 MCP 服务端和请求队列
    ├── src/server.mjs            # HTTP 服务入口
    └── test/                     # 桥接服务测试
```

## 子系统

### 本地客户端

**目的**：提供角色聊天、记忆和配置界面。
**位置**：根目录 `index.html` 及相关脚本、样式。
**依赖**：浏览器存储、Service Worker、Capacitor 原生能力。

### 资源准备与 Android 同步

**目的**：按固定文件清单复制网页资源到 `www/` 与 Android assets，并注入原生能力脚本。
**位置**：`scripts/prepare-www.mjs`。
**依赖**：根目录静态资源。

### 桥接服务

**目的**：提供可独立部署的 Node.js 服务，承载微信客服、外部 MCP 客户端和角色 MCP 入口。
**位置**：`bridge/src/`。
**依赖**：Node.js 22 与 `bridge/package-lock.json` 锁定的依赖。

## 设计约束

- 桥接服务位于独立目录，根客户端打包清单不包含 `bridge/`。
- 桥接配置来自 `.env` 或进程环境变量，`.env` 与状态目录由 `.gitignore` 排除。
- 客户端、管理端和角色 MCP 端点分别要求 client、admin、role 作用域令牌。
