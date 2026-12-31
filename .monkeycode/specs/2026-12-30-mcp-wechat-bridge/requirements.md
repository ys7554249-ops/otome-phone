# Requirements Document

## Introduction

为小手机增加一个可选的自托管桥接服务。桥接服务既连接外部 MCP 服务，也把角色能力暴露为 MCP 服务，同时通过企业微信微信客服连接个人微信。角色人设、聊天历史、预设和长期记忆继续保存在小手机本地，桥接服务只负责协议、队列、密钥、映射和消息投递。

## Glossary

- **本地客户端**：运行小手机网页、PWA 或 Android 应用的浏览器环境。
- **桥接服务**：由用户部署的 Node.js 服务，提供客户端连接、微信客服适配、外部 MCP 客户端和角色 MCP 服务端。
- **外部 MCP 服务**：桥接服务作为 MCP 客户端连接的工具服务，传输方式包括 Streamable HTTP 和由桥接服务启动的 stdio。
- **角色 MCP 入口**：桥接服务向外部 MCP 客户端提供的 Streamable HTTP 入口。
- **微信客服**：企业微信提供的微信客服能力，个人微信用户可以在微信内使用该客服会话。
- **绑定会话**：一个微信客服账号下的外部用户与一个本地角色、马甲及存档范围的对应关系。
- **角色回合**：由一条用户消息和该消息触发的角色回复组成的一次本地聊天处理。
- **投递窗口**：微信客服服务商允许向指定外部用户发送消息的时间范围和数量范围。
- **待处理事件**：桥接服务保存并等待本地客户端确认处理的微信入站消息或外部 MCP 调用。

## Requirements

### Requirement 1: 可选桥接连接

**User Story:** AS a user, I want to connect the local app to a bridge service that I control, SO THAT MCP and WeChat features remain optional and portable.

#### Acceptance Criteria

1. WHEN the user opens the connection settings, THE local client SHALL present the bridge address, access token, connection state, and independent switches for external MCP tools, role MCP access, and WeChat customer service.
2. WHEN the user saves a bridge configuration, THE local client SHALL verify authentication and protocol version before marking the configuration connected.
3. IF the bridge is unreachable or rejects the access token, THE local client SHALL keep existing chat, memory, and role data available and show the failed connection step.
4. THE local client SHALL display a masked token value after saving and SHALL exclude the bridge access token from ordinary data export unless the user explicitly selects credential export.
5. WHEN the user disables a connection feature, THE local client SHALL stop starting new requests for that feature while preserving existing chat history and role data.

### Requirement 2: External MCP tool integration

**User Story:** AS a user, I want characters and the assistant to use external MCP tools, SO THAT a role can complete tasks beyond text generation.

#### Acceptance Criteria

1. WHEN an administrator configures an external MCP service on the bridge, THE bridge service SHALL support Streamable HTTP endpoints and stdio processes.
2. WHEN the bridge connects to an external MCP service, THE bridge service SHALL discover tool names, descriptions, input schemas, and permission metadata and expose the discovered catalog to an authenticated local client.
3. WHEN a user enables tools for a role or the assistant, THE local client SHALL require explicit selection of each enabled tool and its approval mode.
4. WHILE a role server is generating a reply with enabled tools, THE local client SHALL send only the selected tool schemas and SHALL route tool calls through the bridge service.
5. WHEN an enabled tool has interactive approval, THE local client SHALL show the server name, tool name, and arguments before sending the call.
6. IF a tool call times out, fails, or returns invalid content, THE local client SHALL return a structured error to the model loop and preserve the current chat turn.
7. THE bridge service SHALL keep external MCP credentials and stdio environment values outside the local client and outside ordinary chat exports.

### Requirement 3: Role access through MCP

**User Story:** AS a user, I want external MCP clients to read and optionally message my roles, SO THAT other authorized assistants can use the same role data.

#### Acceptance Criteria

1. THE bridge service SHALL expose an authenticated Streamable HTTP MCP endpoint for role tools and resources.
2. WHEN an authorized MCP client lists roles, THE bridge service SHALL return the current roles available from a connected local client, including identifiers, names, relationships, and channel capability flags.
3. WHEN an authorized MCP client reads a role, THE bridge service SHALL return the selected role profile, long-term memory summary, structured memory table, and bounded recent history within the configured scope.
4. WHEN a role supports write access and the user has enabled it, an authorized MCP client SHALL be able to append a user message, request a role reply, or deliver an approved message through an enabled channel.
5. IF the local client required for a role operation is offline, THE bridge service SHALL return an explicit unavailable result and preserve the queued request for a bounded retry period.
6. THE bridge service SHALL accept role operations from the fixed operation list with arguments that match the declared role scope and schema.
7. WHEN a write operation requires approval, THE local client SHALL show the requesting MCP client, operation, target role, and content before applying the change.
8. THE local client SHALL record accepted MCP-originated role messages with their source metadata and SHALL include those messages in normal chat processing and memory extraction.

### Requirement 4: WeChat customer service message intake

**User Story:** AS a user, I want personal WeChat messages to reach a role, SO THAT I can chat with the role from WeChat.

#### Acceptance Criteria

1. THE bridge service SHALL provide callback verification and encrypted callback handling for a configured 微信客服 account.
2. WHEN the callback endpoint receives an event, THE bridge service SHALL verify the signature, decrypt the payload, acknowledge within the provider timeout, and process message retrieval asynchronously.
3. WHEN a callback reports new messages, THE bridge service SHALL retrieve messages with the provider cursor, persist the next cursor, and deduplicate messages by provider message identifier.
4. THE first release SHALL convert text messages into role input and SHALL record unsupported message types with a user-visible unsupported-type result.
5. IF a duplicate callback or repeated sync returns an already processed message, THE bridge service SHALL process that message once and preserve the existing delivery state.
6. IF callback verification, decryption, token acquisition, or message retrieval fails, THE bridge service SHALL retain the previous cursor, preserve a retryable event state, and report the failed step without exposing credentials.

### Requirement 5: WeChat conversation binding

**User Story:** AS a user, I want a WeChat conversation to map to a specific role, SO THAT each external user talks to the intended character and persona.

#### Acceptance Criteria

1. WHEN the user starts WeChat binding for a role, THE local client SHALL request a short-lived, one-time binding code from the bridge service.
2. WHEN a WeChat customer sends the matching binding code, THE bridge service SHALL bind that external user and customer service account to the selected role, persona, and save scope.
3. WHEN a binding code is expired, already used, revoked, or associated with a different role scope, THE bridge service SHALL preserve the previous mapping and return a binding rejection result.
4. WHEN a bound external user sends an ordinary message, THE bridge service SHALL route the message to the bound role and SHALL prevent concurrent processing of two messages from the same external conversation.
5. WHEN the user revokes a binding, THE bridge service SHALL stop routing new messages to that role and SHALL preserve the local chat history already synchronized.
6. WHEN an unbound external user sends a message, THE bridge service SHALL route the message through the configured static binding instruction or silent ignore policy without invoking a role model.
7. THE local client SHALL show the bound role, WeChat customer service account, external user label, creation time, and latest delivery state without displaying another save scope.

### Requirement 6: WeChat reply generation and delivery

**User Story:** AS a bound WeChat user, I want the role to reply in the same WeChat conversation, SO THAT the conversation works like a normal chat.

#### Acceptance Criteria

1. WHEN a bound text message reaches a connected local client, THE local client SHALL create a normal user message and generate the role reply through the existing role reply pipeline.
2. BEFORE delivery, THE local client SHALL convert a role reply into channel-safe plain text that omits internal tags, hidden thoughts, HTML cards, tool payloads, and memory metadata.
3. THE local client SHALL combine multiple generated bubbles into one outbound text message under the default WeChat delivery policy.
4. WHEN the local client returns an outbound reply, THE bridge service SHALL send the reply through the bound 微信客服 account and record queued, sent, failed, or expired state.
5. WHILE the provider delivery window or message quota allows delivery, THE bridge service SHALL send eligible replies; WHEN the window or quota no longer allows delivery, THE bridge service SHALL mark the reply expired and preserve the local message.
6. WHEN the provider accepts a reply, THE bridge service SHALL keep the sent text and provider delivery identifier with the binding conversation for deduplication and diagnosis.
7. IF delivery fails, THE bridge service SHALL retain the local chat message, record the provider error category, and expose a bounded retry action for replies without an accepted provider identifier.

### Requirement 7: Memory and history parity

**User Story:** AS a user, I want WeChat and MCP conversations to participate in the same memory system, SO THAT role continuity does not depend on where the message came from.

#### Acceptance Criteria

1. WHEN a WeChat or accepted role MCP message is saved locally, THE local client SHALL store it in the role's normal message list with source metadata and the active branch.
2. WHEN a WeChat role turn completes, THE local client SHALL execute the same reply parsing, state extraction, memory-fact recording, and pending event creation used by a normal chat turn.
3. WHEN a WeChat role turn has no extracted memory fact, THE local client SHALL create the normal pending chat event linked to the user and role message identifiers.
4. WHEN the user selects 立即提炼记忆, THE local client SHALL process pending WeChat and MCP-originated chat events with the same rules as local chat events.
5. WHEN the user starts 一键总结并恢复记忆, THE local client SHALL include WeChat and MCP-originated messages in the selected saved history scope.
6. THE local client SHALL prevent a bridged message identifier from creating duplicate local messages after reconnection or repeated acknowledgement.
7. THE local client SHALL retain channel metadata on synced messages and SHALL show the source channel in message details for synchronized messages.

### Requirement 8: Offline and reconnection behavior

**User Story:** AS a user, I want message intake and delivery to recover cleanly after temporary disconnections, SO THAT failures do not lose or duplicate conversation content.

#### Acceptance Criteria

1. WHILE the local client is offline, THE bridge service SHALL persist queued WeChat inbound events and role MCP requests with timestamps, delivery deadlines, and expiry.
2. WHEN the local client reconnects, THE bridge service SHALL replay unacknowledged events and SHALL accept idempotent acknowledgements.
3. WHEN an expired outbound reply can no longer use the provider delivery window, THE local client SHALL still save the synced inbound message and generated local reply and SHALL show the delivery as expired.
4. WHEN the local client was offline only during generation, THE bridge service SHALL keep the inbound event until the configured role-position timeout and SHALL expose the remaining delivery time.
5. IF bridge persistence fails before acknowledgement, THE bridge service SHALL leave the provider cursor or event state retryable and SHALL report a storage failure.

### Requirement 9: Security, privacy, and consent

**User Story:** AS a user, I want explicit control over credentials and data sharing, SO THAT MCP and WeChat integrations do not expose private role data unexpectedly.

#### Acceptance Criteria

1. THE bridge service SHALL require authenticated access for local-client endpoints, role MCP endpoints, and administrative configuration.
2. THE bridge service SHALL store WeChat secrets, external MCP credentials, and administrative tokens outside source control and SHALL redact credential values from logs and status responses.
3. WHEN the user enables an external MCP tool for a role, THE local client SHALL disclose the tool server, requested context categories, and approval mode before the first call.
4. THE local client SHALL send only the minimum role context required by a selected MCP operation or role reply.
5. THE bridge service SHALL restrict callback processing to configured accounts, external MCP targets to configured servers, and role operations to configured character and persona scopes.
6. WHEN the user enables role MCP write access, THE local client SHALL require an explicit write-access confirmation in addition to read access.
7. THE local client SHALL present an active connection indicator while a bridge client connection can receive events.

### Requirement 10: Diagnostics and recovery

**User Story:** AS a user, I want clear status and recovery actions, SO THAT I can identify whether a failure belongs to the client, bridge, MCP server, or 微信客服.

#### Acceptance Criteria

1. THE local client SHALL show bridge connectivity, callback readiness, 微信客服 account readiness, external MCP server readiness, pending event counts, and the latest error category.
2. WHEN a connection test runs, THE local client SHALL report each checked layer separately and SHALL identify the first failed layer.
3. WHEN a queued event fails repeatedly, THE bridge service SHALL move the event to a failed state with attempt count, error category, and retry eligibility.
4. WHEN the user retries a failed event, THE bridge service SHALL use the original idempotency key and preserve successful prior stages.
5. THE local client SHALL keep ordinary chat and memory usable while bridge diagnostics report a failure.
