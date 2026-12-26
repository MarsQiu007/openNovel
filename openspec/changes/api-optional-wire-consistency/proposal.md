# Proposal

## Why

HttpApi 部分非流式 JSON `success`/`error` 可选字段使用 Effect 原生 `Schema.optional`，其 JSON codec（`Schema.toCodecJson`）会把对象上显式存在的 `undefined` 键编码成 `null`（并把 `{ key: null }` 解成自有键 `key: undefined`），而 OpenAPI（legacy 侧经 `stripOptionalNull` 剥除 `null` 分支）与仓库预期契约表达的是「可选非空、无值省略键」。这一契约漂移已引发真实故障：目录无未归档会话时 `GET /api/session` 返回 `{"data":[],"cursor":{"previous":null,"next":null}}`，导入书籍后的 AI 拆章在 `loadDirectorySessions` 将 `null` 判为非法游标而抛 `Invalid session cursor`，导致建书成功但 AI 拆章建队失败；同时 `packages/client` 生成类型带 `| null`、OpenAPI 与 legacy SDK 类型不带 `null`，分页单测 mock 又伪造了真实接口不会产出的形状。需要对该根因做全量根治，而非只在单一调用点打补丁。

## What Changes

- 扩展 `packages/schema/src/schema.ts` 的可选字段原语：保留现有 `optional`（`optionalKey` + 省略 `undefined` 编码、解码拒绝 `null`）不变，新增 `optionalCompat`（`toCodecJson` 解码在全部合法 JSON 输入上与原生 `Schema.optional` 逐键等价，包括保留 `{ key: null }` 解码为自有键 `key: undefined` 以供 JSONC 配置删键语义使用；编码恒省略 `undefined` 键），供请求与响应共享字段使用。
- **全量收敛非流式 JSON 响应与错误契约**：对 v2（`packages/protocol`）与 legacy（`packages/opennovel` instance httpapi）HttpApi 非流式 `success`/`error`（含嵌套引用 struct 与错误 `data`）中所有不兼作请求 `payload`/`query` 解码的原生 `Schema.optional` 统一替换为仓库 `optional`：
  - 分页游标：`session.list` 与 `session.messages` 的 `cursor.previous`/`cursor.next`。
  - 会话与模型负载：`Model.Capabilities.systemUpdates`、`Session.Message.Compaction` 的 `error`/`cause`/`usage`、`SessionEvent.Durable` 中压缩结束事件的 `usage`（该事件 schema 同时用于 `session.history` 非流式 JSON 响应）。
  - 错误负载：`protocol/errors.ts` 的 `kind`/`field`/`resource`/`service`/`ref`，`groups/novel.ts` 各错误 `data` 的 `novelId`/`chapterId`/`field`/`mapId`/`imageId`/`code`/`reason`，`groups/technique.ts` 的 `techniqueId`，`groups/sync.ts` `SyncErrorResponse.data.code`，`project-copy.ts` `ProjectCopyError.data.forceRequired`；legacy `httpapi/errors.ts` 全部 8 个可选字段与 `provider.ts` `ProviderAuthApiError.data` 4 个可选字段。
  - 其他非流式响应：v2 `integration.get` 的 `success.data`（由 `Schema.UndefinedOr(Integration.Info)` 改为仓库 `optional(Integration.Info)`，无匹配项时省略 `data` 键而非发 `null`）；legacy `FileContent` 及其 `patch` 子对象 7 个可选字段、`McpResource.description/mimeType`、`ToolInsight` 各响应 struct 的原生 `Schema.optional` 字段（其中 `organizeError` 内层为 `NullOr`，仅将外层换成仓库 `optional` 以保留显式 `null` 值并省略 `undefined`）、`Skill.Info.description`、`ConfigHealth.Issue.keyPath/fixSummary`、`Vcs.Info.branch/default_branch` 与 `Vcs.FileDiff.patch/status`、`GlobalEventSchema.project/workspace`（SSE raw handler 编码对齐）。
  - SSE 契约类型对齐：`protocol/groups/event.ts` 的 envelope `metadata`/`durable`/`location` 改用仓库 `optional`（SSE 运行编码本就省略 `undefined`，wire 字节不变，仅对齐 OpenAPI 与 TS 类型声明与 `schema/event.ts`）。
- **兼容请求共享的 legacy 配置契约**：`core/src/config/v1/` 下 `ConfigV1.Info` 树中与 `PATCH /config`、`PATCH /global/config` 请求体共享的原生非 `NullOr` `Schema.optional` 字段改用 `optionalCompat`（含 `Config` 根字段、`compaction`、`experimental`、`watcher`、`tool_output`、`general`、`skills`、`enterprise`、`attachment`/`image`、`server`、`toolInsight` 等嵌套结构），使 `GET`/`PATCH` 响应不再发无意义 `null`，同时外部 `PATCH` 传 `null` 删除配置键的行为保持不变。
- **客户端消费防御与类型同步**：`packages/app` 的 `loadDirectorySessions` 对 `cursor.next` 做 `?? undefined` 归一，同时兼容新版「省略键」与旧版 sidecar「`null`」两种 wire，消除 `next!` 非空断言并保留全部真分页异常拒绝逻辑；核查全仓依赖响应可选字段 `| null` 的代码并在类型收敛后同步修正。
- **生成物全量再生成**：在 `packages/client` 运行 `bun run generate` 更新 `src/generated` 与 `src/generated-effect`；在仓库根运行 `bun ./script/generate.ts` 重新生成 `packages/sdk/openapi.json` 与 legacy SDK，使 wire、OpenAPI、`packages/client` 类型、legacy SDK 类型四者一致。
- **防回归体系**：修正 3 处不真实的分页 mock；补齐空目录、`cursor.next: null` 旧版 wire、页大小整数倍空尾页与非空页 `next: null` 拒绝的测试；补齐目录无未归档会话下导入 AI 拆章/AI 整理委托回归测试；新增基于端点真实非流式 wire codec 的确定性「可选字段 `undefined` 不编码为 `null`」守卫测试与 `optionalCompat` 请求解码等价测试。

**BREAKING**（仅 TypeScript 编译期类型收窄）：`packages/client` 生成类型中上述响应可选字段由 `?: T | null` 收敛为 `?: T`；运行时 wire 由偶发 `null` 改为省略键（对 JSON 消费者更安全）。若调用方源码依赖 `=== null` 窄化需在本变更内一并调整；legacy `@opennovel-ai/sdk` 类型经既有 `stripOptionalNull` 处理基本不变。

**非目标**：

- 不修改 v2 及 legacy 非共享请求 `payload`/`query` 中的原生 `Schema.optional` 字段，保留外部请求显式传 `null` 的既有解码容忍（如 `LocationQuery`、`SessionsQuery`、`NovelModePatch`、`CreateTechniqueInput`/`UpdateTechniqueInput`、`FingerprintsPayload`、各 update payload 等全部不动）。
- 不改变 `Schema.NullOr` 显式可空值的语义（`null` 仍是合法业务值时照常编码为 `null`）；不动 `WorkspaceInfo.branch/directory/extra` 等内层为 `Schema.NullOr` 且与请求共享的字段（其 producer `fromRow` 传的是 `null` 而非 `undefined`）。
- 不改变 SSE 事件流与 EventV2 durable 事件持久化的 wire/存储编码格式（两者走普通编码，本就省略 `undefined` 键），不改任何数据库表结构或迁移。
- 不放宽分页安全不变量：非空页缺失 `next`、空串游标、非字符串游标、重复或循环游标、后续页请求失败、响应信封缺失仍判定为分页异常；此类真分页异常下导入后 AI 整理与 AI 拆章仍 MUST NOT 创建替代会话、发送指令或启动替代队列。
- 不改动与本次契约无关的既有基线失败（如已归因的 `plugin`/`sdk-next`/`workspace.test.ts` 基线问题）或工作区预存的符号链接 `T`、未跟踪本地配置等脏状态。

## Capabilities

### New Capabilities

- `http-optional-response-contract`: HttpApi 非流式 JSON `success`/`error`（含嵌套引用对象）可选字段统一「无值省略键」编码契约，OpenAPI 与两套 SDK 生成类型与之保持一致，明确请求入参、显式 `NullOr` 与事件流的语义边界，并提供确定性防回归约束。

### Modified Capabilities

- `session-list-query`: 新增分页终止游标与空结果页语义要求：空结果页省略 `next`（或旧版返回 `null`）属于正常终止而非分页异常，客户端完整分页读取兼容两种形态且继续拒绝真分页序列异常。
- `novel-book-import`: 明确「分页序列异常」不包含合法空结果页的终止游标；目录无未归档会话时导入后 AI 整理/AI 拆章正常委托，AI 拆章建队失败时保留书籍与原文存档、展示失败原因并支持幂等重试。

## Impact

- 受影响包与模块：
  - `packages/schema`：`src/schema.ts`（新增 `optionalCompat`）、`src/model.ts`、`src/session-message.ts`、`src/session-event.ts` 及对应测试。
  - `packages/protocol`：`src/errors.ts`、`src/groups/session.ts`、`message.ts`、`integration.ts`、`event.ts`、`novel.ts`、`technique.ts`、`sync.ts`、`project-copy.ts`。
  - `packages/core`：`src/config/v1/` 共享配置 schema（改用 `optionalCompat`）、`src/config/health.ts`（`Issue` 改用 `optional`）。依赖方向仍为 `Schema ← Core`，符合架构约束。
  - `packages/opennovel`：legacy `src/server/routes/instance/httpapi/` 下 `errors.ts` 与 `groups/file.ts`、`experimental.ts`、`global.ts`、`provider.ts`、`tool-insight.ts` 的纯响应/错误 schema，以及 `src/skill/index.ts`、`src/project/vcs.ts` 中的响应 schema；服务端非流式 JSON wire 行为随之收敛。
  - `packages/server`：路由 handler 无需为游标改写业务逻辑（`session.ts`/`message.ts` 返回 `: undefined` 在 `optional` 编码下自动省略键）；运行既有测试与 `bun typecheck` 确认契约类型同步（端点级 wire 守卫测试统一放在 `packages/opennovel/test/server/httpapi-optional-wire.test.ts`，同时覆盖 v2 与 legacy 且进入 CI `turbo test`）。
  - `packages/client`：仅通过 `bun run generate` 重新生成 `src/generated` 与 `src/generated-effect`，禁止手改。
  - `packages/sdk` 目录与 `packages/sdk/js` 包（`@opennovel-ai/sdk`）：通过根 `bun ./script/generate.ts` 重新生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen`、`packages/sdk/js/src/v2`；类型检查与测试在 `packages/sdk/js` 目录运行。
  - `packages/app`：`src/context/novel-queries.ts`（`loadDirectorySessions` 游标归一）、`src/context/novel-queries.test.ts`、`server-session.test.ts`、`src/pages/novel/workspace-data.test.ts` 等测试与相关类型消费点；必要时补充报告页失败状态测试。
  - 类型下游核查：`packages/sdk-next`、`packages/plugin`、`packages/opennovel` 中引用上述生成类型的代码经 `bun typecheck` 验证。
- 对调用方与兼容性：
  - **BREAKING**（编译期）：`packages/client` 部分响应可选字段类型移除 `| null`；实现阶段必须 grep `=== null`/`!== null` 等窄化点并以聚焦 `bun typecheck` 与全量 `turbo typecheck` 验证清零。
  - 运行时 wire 改善：不再把可选字段的 `undefined` 值发成 `null`；旧版客户端（只判真值、`== null` 或做 `JSON.parse`）对省略键天然兼容。
  - 跨版本边界：新版 `packages/app` 的完整分页读取兼容旧版 sidecar 的 `next: null`；`generated-effect`/`sdk-next` 走 Effect `HttpApiClient` 运行时解码，与同版本服务端「省略键」完全匹配（`sdk-next` 与服务端同仓同版本发布，不承诺新版 Effect 客户端直连仍发 `null` 的旧版 sidecar）。
  - legacy 请求兼容：`PATCH /config` 与 `PATCH /global/config` 传 `{ "key": null }` 的解码结果保持自有键 `key: undefined`，`patchJsonc` 的删键逻辑与 `mergeDeep` 行为不变。
- 本地数据兼容性：无数据库迁移、无表结构变更、无配置格式破坏。消息投影写库（`Schema.encodeSync`）、durable 事件写库与 SSE 编码均走普通编码，原生 `Schema.optional` 与仓库 `optional` 的普通编码都省略 `undefined`、普通解码都在缺键时得到 `{}` 且都拒绝 `null`；已实测本机 `session_message` 表 `"usage":null`/`"error":null`/`"cause":null` 行数为 0，EventV2 `event` 表 `"usage":null` 行数为 0。`optionalCompat` 的普通 decode、普通 encode、`toCodecJson` decode 与 `.Type`/`.Encoded` 均与原生 `Schema.optional` 完全一致（普通 decode 仍拒绝显式 `null`，`toCodecJson` decode 对 `{"x":null}` 产出自有键 `x: undefined` 供 JSONC 删键），只有 `toCodecJson` encode 将 `{x:undefined}` 的 `null` 改为省略键，不改变任何请求或配置文件的解码兼容边界。SSE `event.ts` envelope 字段切换前后 SSE 编码字节完全一致。
- 依赖与依赖方向：不新增第三方依赖；Protocol/Core 引用 `@opennovel-ai/schema/schema` 的 `optional`/`optionalCompat` 符合既有 `Schema ← Core/Protocol` 方向；Client 不引入对 Core/Server 的运行时依赖。
