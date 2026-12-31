# MCP and WeChat Bridge

Feature Name: mcp-wechat-bridge
Updated: 2026-12-30

## Description

Add a self-hosted Node.js bridge that provides two-way MCP integration and a 微信客服 channel. The local app remains the source of truth for characters, personas, branches, presets, chats, and long-term memory. The bridge owns network exposure, credentials, provider cursors, durable queues, deduplication, and delivery state.

The first release supports text messages, Streamable HTTP and stdio external MCP servers, a role-facing Streamable HTTP MCP endpoint, and 微信客服 callback processing. The first release does not add personal-WeChat automation, group-chat simulation, media transfer through MCP, or cloud-hosted role storage.

## Architecture

```mermaid
flowchart LR
    W["个人微信用户"] --> KF["微信客服 Platform"]
    KF -->|"Encrypted callback"| CB["Bridge callback endpoint"]
    CB --> Q["Bridge durable inbox and routing"]
    APP["Local web or Android client"] <-->|"Authenticated events and RPC"| API["Bridge client API"]
    API <--> Q
    APP -->|"Role reply and memory turn"| MEM["Local chat and memory pipeline"]
    Q --> SEND["Bridge 微信客服 sender"]
    SEND --> KF
    EXT["External MCP server"] <-->|"Streamable HTTP or stdio"| MC["Bridge MCP client manager"]
    MC <--> API
    APP <-->|"Tool catalog and calls"| API
    MCPC["External MCP client"] <-->|"Authenticated Streamable HTTP"| RS["Bridge role MCP endpoint"]
    RS <--> RPC["Bridge role RPC queue"]
    RPC <--> APP
```

The local client maintains one authenticated outbound event stream to the bridge. WeChat inbound events and external MCP operations travel to the local client. The local client posts acknowledgements, generated replies, and MCP results to the bridge. The bridge handles role MCP operations through the fixed operation list and typed JSON arguments.

The local app remains available without a bridge. Bridge state is optional and can be removed without deleting local save data.

## Components and Interfaces

### Bridge service

Create a separate Node.js 22 service under `bridge/` with its own `package.json` and test command. Keep bridge dependencies out of the web bundle.

Proposed packages:

- `@modelcontextprotocol/server` for role MCP server primitives.
- `@modelcontextprotocol/client` and its `@modelcontextprotocol/client/stdio` export for outbound MCP connections.
- `@modelcontextprotocol/node` and `@modelcontextprotocol/express` for Streamable HTTP transport.
- `express` for HTTP endpoints.

The exact SDK package layout follows version 2.x of the official TypeScript SDK. The implementation pins exact versions in `bridge/package-lock.json` and uses transport adapters so the rest of the service is independent from SDK class names.

Configuration comes from environment variables and a bridge-local state directory:

```json
{
  "port": 8787,
  "publicBaseUrl": "https://bridge.example.com",
  "clientToken": "stored outside git",
  "adminToken": "stored outside git",
  "wechatKf": {
    "corpId": "",
    "corpSecret": "",
    "token": "",
    "encodingAesKey": "",
    "openKfId": ""
  },
  "mcpServers": {
    "example-http": {
      "transport": "http",
      "url": "https://tools.example.com/mcp",
      "authorization": "stored outside git"
    },
    "example-stdio": {
      "transport": "stdio",
      "command": "node",
      "args": ["server.js"],
      "env": {}
    }
  }
}
```

Secrets are loaded from environment variables or an ignored local environment file. A committed example file contains placeholders only. Logs and status responses include secret presence flags and never secret values.

### Bridge endpoints

Use fixed JSON response envelopes:

```json
{
  "ok": true,
  "data": {},
  "error": null,
  "requestId": "string"
}
```

```json
{
  "ok": false,
  "data": null,
  "error": {
    "code": "client_offline",
    "message": "A local client is required for this operation",
    "retryable": true
  },
  "requestId": "string"
}
```

Required endpoints:

- `GET /wechat/kf/callback` for URL verification.
- `POST /wechat/kf/callback` for encrypted 微信客服 events.
- `GET /api/client/events` for the authenticated local-client event stream; filters select WeChat inbound events, role MCP requests, or both.
- `POST /api/client/events/:eventId/ack` for idempotent acknowledgement.
- `POST /api/client/wechat/replies` for outbound replies with a required idempotency key.
- `GET /api/client/mcp/tools` for the external MCP tool catalog.
- `POST /api/client/mcp/tools/:toolName/call` for an approved external tool call.
- `POST /api/client/bindings` and `DELETE /api/client/bindings/:bindingId` for role bindings.
- `GET /api/client/status` for layered readiness and queue counts.
- `POST /mcp` for the authenticated role MCP endpoint.

Client endpoints require a bearer token with client scope. Administrative endpoints require an administrative token. The role MCP endpoint uses a separate role token so a client credential cannot impersonate role access.

### Local client connection center

Add a connection center reachable from settings with separate sections for bridge connection, external MCP tools, role MCP access, and WeChat customer service.

Store bridge configuration in a dedicated global key:

```js
{
  bridge: {
    enabled: boolean,
    baseUrl: string,
    clientToken: string,
    protocolVersion: number,
    roleMcp: {
      enabled: boolean,
      writeEnabled: boolean
    },
    wechat: {
      enabled: boolean,
      openKfId: string
    }
  }
}
```

Add `bridgeClient` as a standalone module with no dependency on page rendering. It owns:

- authenticated event stream connection and exponential reconnect;
- event acknowledgement;
- per-event idempotency keys;
- outbound reply posting;
- external tool discovery and invocation;
- local RPC handlers for the role MCP endpoint;
- status snapshots for the connection center.

The event stream uses an authenticated SSE endpoint in the first release. Reconnection resumes from the last acknowledged event identifier. The bridge stores events until acknowledgement or expiry.

### External MCP manager

The bridge creates one MCP client per configured external server. HTTP servers use `StreamableHTTPClientTransport`. Stdio servers run only on the bridge host.

The manager discovers tools during startup and on an explicit refresh. Each catalog entry contains:

```js
{
  serverId: string,
  qualifiedName: string,
  title: string,
  description: string,
  inputSchema: object,
  enabled: boolean,
  approvalMode: 'always' | 'read-only' | 'never',
  riskHints: string[]
}
```

The local client stores per-role enablement and approval settings separately from the bridge catalog. The model receives only enabled schemas. Tool calls use the selected server, qualified tool name, validated arguments, and a timeout. Returned content is converted into bounded JSON text before returning to the model loop.

The existing assistant tool loop in `_asSend` can consume the same catalog. Character replies add an optional tool phase before the final text generation:

1. Send current conversation with enabled tool schemas and tool choice `auto`.
2. Execute selected tools through the bridge.
3. Append assistant tool calls and tool results.
4. Repeat up to a fixed tool-round limit.
5. Request a final text-only response for chat rendering.

If tools are enabled, the character request uses non-streaming tool rounds and may stream only the final text-only response. Tool schemas and results never enter the visible history or long-term memory.

### Role MCP endpoint

The bridge exposes fixed role operations rather than generic local-client remote procedure calls.

Read operations:

- `list_roles`: returns current local roles with identifiers, names, relationships, and capability flags.
- `get_role`: returns the selected role profile plus configured memory sections.
- `get_role_memory`: returns the long-term summary and structured memory table.
- `get_role_history`: returns a bounded recent message slice with stable message identifiers.

Write operations, enabled only after separate user confirmation:

- `append_user_message`: appends a user message with source metadata.
- `generate_role_reply`: appends or continues a turn and requests a role reply.
- `send_role_message`: delivers an approved message through the local app or an enabled bound channel.

Each request includes a role scope containing character identifier, persona identifier, and active greeting branch. The local client checks the scope against current data. The bridge times out requests while the required local client is offline and keeps them in the bounded queue.

### WeChat customer service adapter

The adapter implements the official 企业微信微信客服 callback and message APIs.

Permissions:

- Obtain an access token with the configured corporate identifier and 微信客服 secret.
- Verify callback signatures before decryption.
- Decrypt callback payloads with the configured token and encoding key.
- Retrieve incremental messages with `sync_msg` and persist the returned cursor.
- Send text replies with `send_msg` using the bound `open_kfid` and external user identifier.

The adapter returns normalized message objects:

```js
{
  provider: 'wechat-kf',
  openKfId: string,
  externalUserId: string,
  providerMessageId: string,
  receivedAt: number,
  type: 'text' | 'unsupported',
  text: string,
  rawType: string
}
```

The callback handler acknowledges only after validating and durably enqueuing the retrieval event. Message retrieval and model processing run after acknowledgement. The cursor advances only after the retrieved page is durably stored.

Delivery eligibility uses provider timestamps, provider response fields, and current account state. Store per-conversation attempts and provider message identifiers. A reply moves through `queued`, `sending`, `sent`, `failed`, or `expired`. A request with an existing idempotency key returns the previous result.

### Binding and routing

Create binding codes in the local client from an authenticated bridge request:

```js
{
  code: 'short one-time code',
  expiresAt: number,
  roleScope: {
    characterId: string,
    personaId: string,
    greeting: number
  }
}
```

The bridge stores only a hash of the code. A WeChat text equal to an active code consumes the code atomically and creates a binding:

```js
{
  bindingId: string,
  openKfId: string,
  externalUserId: string,
  roleScope: object,
  createdAt: number,
  revokedAt: number | null
}
```

An external conversation maps to one active role binding. Unknown senders do not reach a model. The bridge applies the configured static instruction or ignores the sender.

The routing lock for an external conversation admits one role turn at a time. Later messages remain queued until the active turn finishes or reaches its expiry.

### Local external-turn pipeline

Refactor the manual chat send path so manual chat, WeChat turns, and accepted role MCP messages share the same reply commit stage.

Add a local function:

```js
async function processExternalChatTurn({
  charId,
  text,
  source,
  externalConversationId,
  externalMessageId,
  mode
})
```

The function performs:

1. Scope validation against current character, persona, and greeting branch.
2. Idempotency check using `(source, externalMessageId)` stored in a bounded local index and message metadata.
3. Normal user-message persistence with source metadata, delivery state, and pending reply state.
4. Reply generation through `getSmartChatReply` with the same history, presets, worldbooks, memory scope, and enabled MCP tools.
5. Shared reply parsing, side effects, state extraction, message commit, and `rememberChatTurn`.
6. Return of channel-safe outbound parts, outbound idempotency keys, and the local reply message identifiers.

Messages gain optional metadata:

```js
{
  channel: 'wechat-kf' | 'mcp',
  externalConversationId: string,
  externalMessageId: string,
  sourceClientId: string,
  deliveryState: 'received' | 'queued' | 'sent' | 'failed' | 'expired'
}
```

Existing messages without these fields remain unchanged.

Extract the reply-commit portion currently inside `pages.chat` `doReply` into a shared helper. Manual chat and external turns call the helper after generating `aiRes`. This keeps `parseAssistantChatOutput`, `assistantMessageFromOutput`, `_finishPendingUserMessages`, memory facts, and `rememberChatTurn` behavior identical.

For WeChat output, project processed reply lines through a text-only function. The function removes internal tags, HTML cards, hidden thought fields, and MCP-only payloads. The default channel policy joins surviving lines with newlines into one outbound text message. If no safe text remains, the bridge sends a short configured fallback rather than an empty message.

## Data Models

### Bridge state

Use a single-process JSON state store with serialized writes and atomic replacement in the state directory. Split durable collections into separate files to limit rewrite cost:

```js
// bindings.json
{
  bindings: [],
  usedCodes: []
}

// inbox.json
{
  events: [
    {
      eventId: string,
      kind: 'wechat-inbound' | 'mcp-request',
      idempotencyKey: string,
      state: 'queued' | 'delivered' | 'acknowledged' | 'failed' | 'expired',
      attempts: number,
      nextAttemptAt: number,
      expiresAt: number,
      payload: object
    }
  ]
}

// wechat.json
{
  cursor: string,
  seenMessageIds: string[],
  outbound: [
    {
      outboundId: string,
      idempotencyKey: string,
      providerMessageId: string | null,
      state: string,
      createdAt: number,
      sentAt: number | null,
      errorCode: string | null
    }
  ]
}
```

Cap deduplication arrays by age and count while retaining provider cursors. Write the provider cursor only after storing the page's normalized messages. Use atomic rename for each file.

### Local message and memory integration

`getMsgs(charId)` remains the single message source. Synced bridged messages are ordinary entries in that list. `saveMsgs` keeps the current branch behavior.

`rememberChatTurn(c, users, replies, facts)` receives bridged users and replies without changes. The existing pending event path ensures 立即提炼记忆 can find turns without extracted facts. The existing `_memoryId` field provides stable linkage for both immediately extracted facts and pending turns.

Add a bounded local idempotency map keyed by source and external message identifier. The message metadata is the durable idempotency record; the map accelerates lookup.

Outbound WeChat replies are stored separately from inbound event acknowledgements. An inbound event acknowledgement confirms local persistence and includes whether an outbound reply was created. The local client posts each outbound reply through `POST /api/client/wechat/replies` with its own idempotency key derived from the binding, inbound provider message identifier, and local reply message identifiers.

### Client-server protocol

Server-sent events use named event types:

```text
event: wechat.inbound
id: evt_...
data: { normalized message, binding, outboundDeadline, roleTurnExpiresAt }

event: mcp.request
id: req_...
data: { requestId, operation, roleScope, arguments, expiresAt }

event: binding.changed
id: bind_...
data: { bindingId, action }
```

Client acknowledgements include the event identifier and result:

```json
{
  "eventId": "evt_...",
  "idempotencyKey": "wechat-kf:openKfId:externalUserId:providerMessageId",
  "result": {
    "accepted": true,
    "localMessageIds": ["..."],
    "outbound": []
  }
}
```

Repeated acknowledgements return the stored result. The local client posts outbound replies separately so an event can be acknowledged after local persistence even when provider delivery later fails. The bridge sends an outbound reply only when its delivery deadline and provider quota remain available.

## Correctness Properties

- A provider message identifier creates at most one local user message and at most one role turn.
- A binding code creates at most one binding and expires after its configured lifetime.
- An outbound idempotency key produces at most one provider send for a given reply set.
- Local chat and memory remain usable while the bridge is disabled or unreachable.
- WeChat and accepted role MCP turns use the same memory event and summary paths as local chat.
- Internal thoughts, status tags, HTML cards, tool inputs, and tool outputs remain outside WeChat outbound text.
- Role MCP operations read and write only the declared character, persona, and branch scope.
- Credentials remain on the bridge except for the local client's masked bridge token.
- An expired provider delivery window produces an expired delivery state and preserves the local reply.
- The provider cursor advances only after messages from the retrieved page are durably stored.

## Error Handling

- Bridge unreachable: show the failed network layer, reconnect with backoff, and keep all local chat features active.
- Invalid client token: stop reconnect attempts until the token changes and show an authentication error.
- Callback verification failure: return a provider error, log no secrets, and retain the existing cursor.
- Decryption failure: record a callback error category, retain the existing cursor, and process no message from that callback.
- Duplicate callback or sync page: return the prior outcome and preserve the current cursor.
- Unsupported WeChat message: store a normalized unsupported marker, send the configured static text response when allowed, and avoid model generation.
- Local client offline: retain events until expiry, report queue state, and prevent expired outbound sends.
- External MCP tool failure: return a bounded structured error to the tool loop and let the model produce a normal fallback reply.
- Role MCP local client unavailable: return `client_offline` with retry guidance and keep the request until its bounded expiry.
- WeChat send window or quota unavailable: mark the reply expired or failed according to provider response and preserve the local message.
- Bridge storage write failure: stop advancing cursors, retain retryable state, and expose a storage error category.

## Test Strategy

- Unit-test binding code expiry, one-time consumption, rebinding, and unknown-sender routing.
- Unit-test provider callback verification, decryption result handling, cursor persistence order, message normalization, and deduplication.
- Unit-test outbound state transitions and idempotency for accepted, failed, and expired deliveries.
- Unit-test event replay and acknowledgement after duplicate client reconnects.
- Unit-test tool catalog filtering, per-role allowlists, approval modes, schema validation, timeouts, and structured tool errors.
- Unit-test role MCP scope enforcement and read/write permission separation.
- Extract and unit-test the shared reply commit path so manual chat and external turns produce identical memory events, pending events, and message metadata.
- Unit-test plain-text projection for status blocks, hidden thoughts, HTML cards, memory tags, multi-bubble replies, and empty results.
- Verify that 立即提炼记忆 includes pending WeChat turns and that 一键总结并恢复记忆 includes bridged messages.
- Run bridge tests with local fake MCP servers and a local fake 微信客服 HTTP server; use no production credentials.
- Run browser checks for connection status, binding flow, tool approval, message source labels, mobile layout, and failure recovery when browser tooling is available.

## References

- Model Context Protocol TypeScript SDK: Streamable HTTP server and client transports, MCP server and client primitives, and stdio transport.
- 微信客服 API: callback event handling, `sync_msg`, and `send_msg` through the official 企业微信 API.
- `index.html`: `store`, `getMsgs`, `saveMsgs`, `getSmartChatReply`, `parseAssistantChatOutput`, `assistantMessageFromOutput`, `rememberChatTurn`, `autoSummarizeMemory`, and `summarizeMemoryHistory`.
- `sw.js` and `native-capabilities.js`: existing offline and native client boundaries.
- `.monkeycode/specs/2026-11-21-assistant-advisor/design.md`: existing tool-loop and consent design conventions.
