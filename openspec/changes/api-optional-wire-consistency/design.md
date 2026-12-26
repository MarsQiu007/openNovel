# Design

## Context

动机与业务事故链路见 `proposal.md` 的 `Why`。本节只记录约束实现方式、且已在当前仓库实测核实的编码机制与现状事实。

### Effect 4 HttpApi 的真实编码链路（已读源码并实测）

- `packages/server` 的 `Api`（v2）与 `packages/opennovel` 的 `InstanceHttpApi`/`PublicApi`（legacy）都基于 Effect 4 `HttpApi`。
- `node_modules/effect/dist/unstable/httpapi/HttpApiEndpoint.js` 在构造端点时即完成 codec 转换并放入 `ep.success`/`ep.error`/`ep.payload` 等 `Set`：
  - 非流式 JSON `success` 与全部 `error`：非流式 schema 经 `transformResponse` 调 `Schema.toCodecJson`（`StreamSse`/`asText` 等流式 schema 跳过；`error` 禁止流式）。
  - `payload`/`query`：JSON 编码时经 `transformPayload` 调 `Schema.toCodecJson`（`NumberFromString` 等字符串编码场景走对应编码）。
  - 个别端点声明 `disableCodecs: true`（如 `experimental.worktree.create`）：`ep.success` 保留原始 schema，不做 `toCodecJson`，服务端按普通编码输出。
- 对 JSON 响应/错误，服务端线上字节就是 `Schema.encodeUnknownSync(toCodecJson(schema))` 的结果。两个非 Effect 客户端（`packages/client` 的 `src/generated` 与 legacy `@hey-api` SDK）直接 `JSON.parse` 不跑运行时解码；`packages/client/src/generated-effect`（经 `src/effect.ts` 被 `sdk-next` 消费）使用 `HttpApiClient` 按同一端点 schema 做运行时解码。

### 原生 `Schema.optional` 与仓库 `optional` 的行为差异（全部实测验证）

`packages/schema/src/schema.ts:19` 的仓库 `optional` 定义为 `optionalKey(schema).pipe(decodeTo(optional(toType(schema)), { decode: passthrough({ strict: false }), encode: transformOptional(Option.filter(v => v !== undefined)) }))`。

| 场景（schema 字段为 `string` 的可选字段 `x`） | 原生 `Schema.optional`（直调或 `.pipe`） | 仓库 `optional` |
| --- | --- | --- |
| `toCodecJson` encode `{ x: undefined }`（显式自有键） | `{"x":null}` | `{}`（省略键） |
| `toCodecJson` encode `{}`（缺键） | `{}` | `{}`（省略键） |
| `toCodecJson` decode `{ "x": null }` | `{ x: undefined }`，`Object.keys` 为 `["x"]`（自有键） | 抛错（拒绝 `null`） |
| `toCodecJson` decode `{}` | `{}`，`Object.keys` 为 `[]` | `{}`，`Object.keys` 为 `[]` |
| 普通 `encodeUnknownSync` 编码 `{ x: undefined }` | `{}`（省略键） | `{}`（省略键） |
| 普通 `decodeUnknownSync` 解码 `{ "x": null }` | 抛错（拒绝 `null`） | 抛错（拒绝 `null`） |
| 普通 `decodeUnknownSync` 解码 `{}` | `{}`（无自有键） | `{}`（无自有键） |

由此推出三个关键事实：
1. wire 出现 `null` 的条件是「schema 使用原生 `Schema.optional`（或非 `optionalKey` 的 `Schema.UndefinedOr` 字段）」且「producer 对象带有显式自有键 `key: undefined`」。只测普通 `encodeSync` 测不出这个差异——这正是原 `packages/schema/test/model-capabilities.test.ts` 漏检的原因。
2. 对不兼作请求 `payload`/`query` 的响应/错误字段，把原生 `Schema.optional` 换成仓库 `optional`，普通编码与存储解码行为**完全不变**，只改变 `toCodecJson` 下的编码（省略 `undefined` 而非发 `null`）、`toCodecJson` 解码（不再接受 `null`）以及类型/OpenAPI 推导。
3. 原生 `optional` 的 `toCodecJson` decode 把 `{x:null}` 解为**自有键 `x: undefined`**。`Config.update`/`Config.updateGlobal` 直接消费解码后的配置对象：`patchJsonc` 通过 `Object.entries(patch)` 把自有 `undefined` 键交给 `modify` 执行 JSONC **删键**（`writableGlobal` 里 `shell: ""` 转 `shell: undefined` 删键也是同一机制）。因此共享请求体的字段不能简单换成「`null` 解码后丢键」的编码器，否则外部传 `{"x":null}` 将不再删除配置键。

### 线上实证与全量机器盘点结果

- 用户本机 `xianxia` 目录共 76 个会话、`time_archived IS NULL`（未归档）为 0 个。`session.list` handler（`packages/server/src/handlers/session.ts`）返回 `previous: first ? ... : undefined`、`next: last ? ... : undefined`（显式自有键 `undefined`）。对运行中 sidecar 实测 `GET /api/session` 返回 `{"data":[],"cursor":{"previous":null,"next":null}}`。`session.messages` handler（`packages/server/src/handlers/message.ts`）采用相同 `previous`/`next` 三元写法。
- `packages/app/src/context/novel-queries.ts:566-570` 的 `loadDirectorySessions`：第 567 行只拦截「`page.data.length > 0 && next === undefined`」，空页 `next === null` 穿过该行后在第 568 行被 `typeof next !== "string"` 拦下抛 `Invalid session cursor: empty, repeated, or cyclic next`。页大小为 1000，故触发条件为：① 未归档会话首页即为空（如全部已归档）；② 未归档会话数恰为 1000 整数倍导致多拉出一个空尾页。
- 盘点方法：直接遍历 `Api` 与 `PublicApi` 的 `.groups` → `endpoints`，取 `ep.success`/`ep.error` `Set` 中**原样未改动**的 wire codec `s`，生成合法 Type 值并**按对象嵌套深度逐层**仅将该层可选字段置为自有 `undefined`（联合类型按 `type`/`_tag` 判别字面量选择对应分支），调用 `Schema.encodeUnknownSync(s)` 整体编码，只记录「`candidate` 为自有 `undefined` 而 `encoded` 对应路径为 `null`」的字段；请求共享用 `Schema.toType(s).ast` 与 `Schema.toType(requestCodec).ast` 的字段类型 AST 对象引用交集判定（`reqTypeAst`）。共检查 **1,117 个非流式 `success`/`error` codec**（临时探针脚本运行后已删除，未留在仓库）。
- 盘点结论：
  - **v2 与纯响应/错误泄漏**（`reqTypeAst=false`）全部可用仓库 `optional` 直接收敛：会话/消息游标、`Model.Capabilities.systemUpdates`、`Compaction` 的 `error`/`cause`/`usage`、`SessionEvent.Durable` 压缩结束事件 `usage`（被 `GET /api/session/:sessionID/history` 非流式 JSON 引用）、`integration.get` 的 `UndefinedOr` `data`、v2/legacy 错误类可选字段，以及 legacy `FileContent`/`McpResource`/`ToolInsight` 本地响应 struct、`Skill.Info.description`、`ConfigHealth.Issue`、`Vcs.Info`/`Vcs.FileDiff`、`GlobalEventSchema` 等。
  - **请求共享泄漏**（`reqTypeAst=true`）只在 legacy 面：`ConfigV1.Info` 配置树（`/config`、`/global/config` 的 `success` 与 `PATCH` `payload` 共享同一字段 AST）以及 `WorkspaceInfo` 的 `branch`（`CreateInput` 直接复用 `Info.fields.branch`）。`ConfigV1` 完全不被 `packages/protocol/src` 引用，不进入 v2 `packages/client` 类型。
  - 已排除的误报/非目标：`Schema.optional(Schema.NullOr(...))` 是显式可空业务值（如 `WorkspaceInfo` 的 `branch`/`directory`/`extra` 在 `fromRow` 中直接接收 DB `string | null`）；`packages/schema/src` 内所有裸 `optional(...)` 均已核实 import 自 `./schema`（仓库 `optional`）；`Model.Ref.variant`、`Location.Ref.workspaceID`、`Assistant.error`（`session-message.ts:187` 已是 `.pipe(optional)`）经整体编码仲裁**不发 `null`**；`experimental.worktree.create` 设了 `disableCodecs: true` 不做 `toCodecJson`。
- 本地数据现状核查：`session_message` 表中 `"usage":null`/`"error":null`/`"cause":null` 行数均为 0；EventV2 `event` 表中 `"usage":null` 行数为 0。消息投影写库（`packages/core/src/session/projector.ts` `Schema.encodeSync`）与 durable 事件写库走普通编码（本就省略 `undefined`）。
- `book-import.tsx` 现状（已核对 231-255、515-565、592-617 行）：AI 拆章建队失败时已设置 `aiSplitState("error")`（渲染现有文案「AI 拆章启动失败。」）并把具体错误写入 `tidy` 错误文本展示，`report` 信号保留不丢失，底部已有「启动 AI 拆章」按钮（`novel.import.aiSplitStart`）在 `!tidyPending()` 时可点击并重新调用 `startAiSplit`；`sendNovelSessionInstruction` 先查 `findBoundNovelSession`，有未归档绑定会话则直接复用发 prompt，无则走 `createAndBindSession`（create → bind → prompt）。因此 UI 展示与重试链路本身已满足 spec 的新增场景，无需改 `book-import.tsx` 或 i18n locale 文件，缺的是前置游标 bug 修复与回归测试锁定。

## Goals / Non-Goals

**Goals:**

- 在 Schema 原语层一次性消除「`toCodecJson` 把显式 `undefined` 编成 `null`」的整类根因，覆盖 v2 与 legacy 全部非流式 `success`/`error` 响应（含嵌套 struct 与错误 `data`），不依赖逐个 producer 自觉改写 `...(cond ? { x } : {})`。
- 使非流式响应的 wire、OpenAPI、`@opennovel-ai/client` 生成类型与 legacy SDK 生成类型四者对非 `NullOr` 可选字段一致为「非必填、无 `null` 分支」。
- 对请求/响应共享的 legacy `ConfigV1` 字段做到「响应省略 `undefined` 键 + 请求 `null` 解码结果与原生逐键等价（保留自有 `undefined` 键供 `patchJsonc` 删键）」双保证。
- 客户端完整分页读取对新版「省略键」与旧版 sidecar「`null`」均健壮，同时完整保留防截断、防空串、防非字符串、防重复/循环、防部分结果的安全不变量。
- 用确定性、不依赖单字段重构的端点级 wire codec 守卫测试与等价性测试防止回归，并修正/补齐贴近真实 wire 的分页与导入测试。

**Non-Goals:**

- 不设计跨版本「新版 Effect `HttpApiClient`（`sdk-next`/`generated-effect`）直连仍发 `null` 的旧版 sidecar」兼容层（两者同仓同版本发布；跨版本容忍由非 Effect 客户端和 `app` 分页 `?? undefined` 承担）。
- 不通过 HTTP 中间件、自定义 `JSON.stringify` replacer 或响应后处理删除 `null` 键（会误删 `NullOr` 合法 `null` 或配置中的显式 `null`，且掩盖 schema 类型不一致）。
- 不重构 legacy `public.ts` 的 `stripOptionalNull` OpenAPI 后处理机制（它对 legacy 请求 OpenAPI 类型的收敛仍然需要，且对使用仓库 `optional` 的非 `NullOr` 字段变为无操作）。
- 不为导入报告页重做 UI 或新增 i18n key（现有状态文案、错误文本与「启动 AI 拆章」按钮已满足 spec）。
- 不改动非 `HttpApi` 内部的 `Schema.optional`（如 `packages/core` 内部配置读取以外的领域错误、`storage` 等不与端点响应共享的 schema），也不处理已归因的既有基线测试失败与预存工作区脏文件。

## Decisions

### D1：在 Schema 的 JSON codec 构造器层收敛响应编码，不改 handler 对象字面量

所有需要「无值省略键」的纯响应/错误可选字段，统一把原生 `Schema.optional` 机械替换为仓库 `optional`：

- `Schema.optional(X)` → `optional(X)`；`X.pipe(Schema.optional)` → `X.pipe(optional)`。内层 schema `X`（含校验、品牌、`NullOr` 等）保持原样不动，保证校验规则、字段值类型（`.Type`）与 OpenAPI 基础类型不变。
- 导入约定：不用 import alias、不用 star import。
  - `packages/schema/src/` 内复用已有 `import { optional } from "./schema"`（`model.ts`、`session-message.ts`、`session-event.ts` 均已导入 `optional`）。
  - `packages/protocol/src/` 各目标文件从 `@opennovel-ai/schema/schema` 导入 `optional`：`groups/session.ts` 并入已有的 `import { ..., optional } from "@opennovel-ai/schema/schema"`，其余文件（`errors.ts`、`groups/message.ts`、`integration.ts`、`event.ts`、`novel.ts`、`technique.ts`、`sync.ts`、`project-copy.ts`）新增同名导入。
  - `packages/core/src/` 与 `packages/opennovel/src/` 目标文件从 `@opennovel-ai/schema/schema` 导入 `optional`（两包 `package.json` 均已依赖 `@opennovel-ai/schema`）。若目标文件已有同名 `optional` 标识符冲突（预期无，实施时先查），按文件既有局部命名调整而非 alias 导入。
- handler 侧 `packages/server/src/handlers/session.ts` 与 `message.ts` 的 `previous: first ? ... : undefined` **保持不变**：仓库 `optional` 的 encode 通过 `Option.filter` 对显式 `undefined` 也输出省略键，无需为了编码正确去改写 handler 三元表达式。

**为什么选它**：一处构造器替换同时修好服务端 `toCodecJson` 编码、端点 `toCodecJson` Encoded 类型（从而修好 `packages/client` `types.ts`）与 OpenAPI 基础类型，机械、可穷举、可被自动化守卫验证。
**备选与否决理由**：
- 只改 `loadDirectorySessions` 加 `?? undefined`：用户明确否决的最小补丁；`session.messages` 游标、错误 `data` 字段、`Config` 响应等其余同类泄漏原封不动，且 `packages/client` 类型仍与 OpenAPI 矛盾。
- 逐 handler 把 `: undefined` 改成条件 spread：producer 与 `mapError` 构造点分散（数十处），改漏即复发，且修不了类型声明中的 `| null`。
- 服务端统一 JSON replacer 删除所有 `null`：误伤 `Schema.NullOr` 的合法 `null`（如可空 `archived`、显式 `NullOr` 字段）并掩盖真实类型契约。

### D2：双原语分工——`optional` 用于纯响应，`optionalCompat` 专用于 legacy `ConfigV1` 请求/响应共享树

在 `packages/schema/src/schema.ts` 紧邻 `optional` 新增并导出 `optionalCompat`（`Option` 与 `SchemaGetter` 在该文件第 1 行已导入）：

```ts
export const optionalCompat = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema)).pipe(
    Schema.decodeTo(Schema.optional(Schema.toType(schema)), {
      decode: SchemaGetter.transformOptional(Option.map((value) => (value === null ? undefined : value))),
      encode: SchemaGetter.transformOptional(Option.filter((value) => value !== undefined)),
    }),
  )
```

已实测其行为：
- `toCodecJson` encode：`{ x: undefined }` → `{}`，`{}` → `{}`，`{ x: "ok" }` → `{ x: "ok" }`（显式 `undefined` 与缺键都省略键）。
- `toCodecJson` decode：`{}` → `{}`（无自有键 `x`），`{ x: null }` → 自有键 `x` 且值为 `undefined`（`Object.keys` 为 `["x"]`），`{ x: "ok" }` → `{ x: "ok" }`；JS 侧显式传 `{ x: undefined }` 解码时与原生 `Schema.optional` 一样抛错。**对全部合法 JSON 输入，其 `toCodecJson` decode 产物的自有键集合与值与原生 `Schema.optional` 完全一致**。
- 因此 `PATCH /config` 或 `PATCH /global/config` 传 `{ "shell": null }` 时，解码产物仍是带自有键 `shell: undefined` 的对象，传给 `patchJsonc` 后照旧执行删键；`config.ts` handler 的 `update` 返回 `ctx.payload` 时，经 `optionalCompat` encode 会把这些 `undefined` 键省略掉，响应 JSON 不再回显 `"shell": null`。
- 普通 `decodeUnknownSync` 下，`optionalCompat` 对配置文件中的显式 `null` 也解为自有 `undefined`（原生普通 decode 对 `null` 抛错）——这是仅有的普通解码差异，属于把「原本解析失败」宽松化为「按未设置/待删键处理」，不会使任何现有可解析配置失效；写盘 `JSON.stringify` 会自然去除 `undefined` 键。实施时用测试确认配置文件解析路径无既有快照断言依赖 `null` 报错文案。
- `optionalCompat` 的 `toCodecJson` decode 接受 `null`，其 `toCodecJson` Encoded AST 的字段类型含 `null`、原生 OpenAPI 会带 `null` 分支——这正是只把它用于 **legacy-only `ConfigV1` 树**的原因：`ConfigV1` 不被 `packages/protocol/src` 引用，不进 v2 `packages/client`；legacy `public.ts` 的 `stripOptionalNull` 会对输出到 `packages/sdk/openapi.json` 的所有组件剥除 `null` 分支，因此 legacy `openapi.json` 与 legacy `types.gen.ts` 中 `Config` 的类型声明保持 `field?: T` 不变，与响应省略 `undefined` 的实际 wire 一致。

**替换范围**：`packages/core/src/config/v1/` 下所有非测试 `.ts` 文件中的 `Schema.optional(X)` → `optionalCompat(X)`、`X.pipe(Schema.optional)` → `X.pipe(optionalCompat)`（已用括号配对脚本扫描全部 `Schema.optional(...)` 调用，内层含 `NullOr` 的数量为 **0**，不会误吞显式 `null` 业务值）。文件顶部从 `@opennovel-ai/schema/schema` 导入 `optionalCompat`（各文件已有从 `@opennovel-ai/schema/...` 的导入惯例，遵循无 alias 规则）。替换后 `grep "Schema\.optional" packages/core/src/config/v1` 在非测试源码中应为 0。

**备选与否决理由**：
- 共享 `ConfigV1` 也换仓库 `optional`：`PATCH` 传 `null` 会在 `toCodecJson` decode 阶段直接 400，破坏外部调用方清配置能力；即使改在 handler 前预处理 `null` 也需要额外中间件且丢掉与原生 decode 的精确等价性。
- 为 `Config` 单独复制一套响应专用 schema：字段近 40 个且嵌套十余层，产生双份 schema 维护负担与 OpenAPI 组件重名/改名风险，违背「不引入冗余结构」要求。
- `optionalCompat` 的 decode 用 `Option.filter` 把 `null` 变成 `Option.none()`：实测 `dec {x:null}` 会变成 `{}`（丢自有键），会破坏 `patchJsonc` 删键，故明确用 `Option.map(v => v === null ? undefined : v)` 保留 `Option.some(undefined)`。

### D3：纯响应/错误全量转换清单（逐包逐文件，可机械核对）

以下所有条目均满足「属于非流式 HttpApi `success`/`error`（或 SSE 类型对齐项）且 `reqTypeAst=false` 不兼作请求 `payload`/`query` 解码」；统一按 D1 的机械写法替换为仓库 `optional`（`organizeError` 保留内层 `NullOr`）：

1. `packages/schema/src/`（复用已导入的 `optional`）：
   - `model.ts`（第 49 行附近）：`Capabilities.systemUpdates`（`Schema.Boolean.pipe(Schema.optional)` → `Schema.Boolean.pipe(optional)`）。
   - `session-message.ts`（第 210、217、219 行）：`Compaction` 的 `error`、`cause`、`usage` 三处 `Schema.optional(...)` → `optional(...)`。同 struct 其他字段已是 `.pipe(optional)`，普通写库/读库编码解码零变化。
   - `session-event.ts`（第 509 行）：压缩结束事件 `data.usage`（`Schema.optional(Usage)` → `optional(Usage)`）。该 struct 同时属于 `SessionEvent.Durable`：对 `GET /api/session/:sessionID/history` 非流式 JSON 消除 `usage: null`；对 SSE（`session.events`）与 durable 事件存储普通编码/解码字节与行为不变。
   - 复核 `session-message.ts:187` `Assistant.error` 已是 `UnknownError.pipe(optional)`，**不改**。
2. `packages/protocol/src/`（从 `@opennovel-ai/schema/schema` 导入 `optional`）：
   - `groups/session.ts`（128、129 行）：`session.list` `cursor.previous`/`next`（`SessionsCursor.pipe(Schema.optional)` → `SessionsCursor.pipe(optional)`）。
   - `groups/message.ts`（32、33 行）：`session.messages` `cursor.previous`/`next`（`Schema.String.pipe(Schema.optional)` → `Schema.String.pipe(optional)`）。
   - `groups/integration.ts`（31 行）：`integration.get` 的 `success: Location.response(Schema.UndefinedOr(Integration.Info))` 改为 `Location.response(optional(Integration.Info))`。`packages/server/src/location.ts` 的 `response` helper 返回 `{ location, data }`（`data` 为显式自有键），无匹配项时 `data` 为 `undefined` 现编码为省略 `data` 键（原先 `Schema.UndefinedOr` 实测编码为 `{"data":null}`）。消费端 `res.data` 由 `null` 变 `undefined`，真值判断与 `?.`/`??` 行为一致。
   - 错误类全部可选字段（错误类从不进入请求 `payload`）：
     - `errors.ts`（7、8、23、32、41 行）：`InvalidRequestError` 的 `kind`/`field`、`ConflictError` 的 `resource`、`ServiceUnavailableError` 的 `service`、`UnknownError` 的 `ref`。
     - `groups/novel.ts`（146、156、157、166、174、182、190、198、208 行）：`NovelNotFoundError` 与 `ChapterNotFoundError` 等的 `novelId`、`chapterId`、`field`（`NovelValidationError`/`WorldMapValidationError`）、`mapId`（`WorldMapNotFoundError`，即使个别类未直接挂上 `error` 列表也一并统一，避免同类文件内两套写法）、`imageId`、`code`、`reason`（`NovelImportError`）。其中 `novelId` 与 `field` 各在多个错误类中出现，替换该文件错误 `data` 内的全部 9 处 `Schema.optional`。
     - `groups/technique.ts`（26、37 行）：两个错误 `data.techniqueId`。
     - `groups/sync.ts`（14 行）：`SyncErrorResponse.data.code`。
     - `project-copy.ts`（14 行）：`ProjectCopyError.data.forceRequired`。
   - `groups/event.ts`（10、11、12 行）：SSE `EventSchema` envelope 的 `metadata`、`durable`、`location` 改用 `optional(...)`。`EventSchema` 仅用于 `event.subscribe` 的 `StreamSse` 与导出类型 `OpenNovelEvent`；`server/handlers/event.ts` 用 `Schema.encodeUnknownOption` + `JSON.stringify` 发送 SSE，普通编码本就省略 `undefined`，切换后 SSE wire 字节不变，OpenAPI SSE data schema 与 TS 类型对齐 `packages/schema/src/event.ts`。
3. `packages/core/src/`（导入 `{ optional }`）：
   - `config/health.ts`（20、21 行）：`ConfigHealth.Issue` 的 `keyPath`、`fixSummary`（已确认仅被 legacy `global.ts` 两个 `success` 引用，不进 `payload`）。
   - `config/v1/` 按 D2 使用 `optionalCompat`，不用 `optional`。
4. `packages/opennovel/src/`（导入 `{ optional }`）：
   - `server/routes/instance/httpapi/errors.ts`（7、8、29、38、39、48、57、66 行）：全部 8 处错误可选字段（`kind`、`field`、`resource`、两个 `service`、`status`、`operation`、`ref`）。
   - `server/routes/instance/httpapi/groups/file.ts`：`LegacyContent` 及其嵌套 `patch` 内的 7 处（65 `diff`、66 `patch`、70 `oldHeader`、71 `newHeader`、81 `index`、84 `encoding`、85 `mimeType`）改为 `optional(...)`；第 28-32 行 `FindFileQuery` query 字段不动。
   - `server/routes/instance/httpapi/groups/experimental.ts`：`McpResource` 的 `description`/`mimeType`（16、17 行）改为 `optional(...)`；`activeOrgName` 已是 `optionalKey` 不动；`Worktree` 的 `CreateInput` 是 payload 不动。
   - `server/routes/instance/httpapi/groups/global.ts`：`GlobalEventSchema` 的 `project`/`workspace`（41、42 行）改为 `optional(...)`（`/global/event` 为 `handleRaw` SSE 流，普通编码省略行为不变）。`GlobalUpgradeInput.target`（55 行）是 input payload 不动。
   - `server/routes/instance/httpapi/groups/provider.ts`：`ProviderAuthApiError.data` 的 `providerID`、`field`、`message`、`kind`（25-28 行）4 处改为 `optional(...)`。`ProviderAuthApiError` 只作 `error`，`AuthorizeInput`/`CallbackInput` payload（`provider/auth.ts`）不动。
   - `server/routes/instance/httpapi/groups/tool-insight.ts`：只改本地响应 struct 的原生 `Schema.optional`：
     - `ModelSource`：`agentModel`、`defaultModel`（12、13 行）。
     - `ToolInsightStatusResponse` 及 `recentFailure`：`root`（19）、`model`（20）、`recentFailure`（27）、`failureKind`（31）；`recentFailure.organizeError`（32）为 `Schema.optional(Schema.NullOr(Schema.String))`，替换外层为 `optional(Schema.NullOr(Schema.String))`（`undefined` 省略键，显式 `null` 值仍输出 `null`）。
     - `IssueSummary`：`failureKind`（43）替换为 `optional(Schema.String)`；`organizeError`（44）同法外层替换保留 `NullOr`。
     - `DiagnosticEntry`：58-72 行的 13 处（`sessionID`、`turnID`、`callID`、`novelID`、`disposition`、`errorCategory`、`errorSignature`、`occurrenceID`、`fingerprint`、`issue`、`feedback`、`sessionMissing`、`content`）全部外层改为 `optional(...)`；`content` 内 `input`/`output`/`error`（74、75、76 行）改为 `optional(Schema.Unknown)`（实测 `optional(Unknown)` 编码 `undefined` 省略键、编码 `null` 输出 `null`）。
     - `ToolInsightDiagnosticsResponse`：`nextCursor`（83 行）。
     - `RecoveryConfirmResponse` 的 `items` 元素：`reason`（118 行）。
     - 明确不动：`FingerprintsPayload`（88 行 `fingerprints`）、`RecoveryConfirmPayload`（107 行 `fingerprints`）、`diagnostics` 的 query 字段（140-150 行）。
   - `skill/index.ts`（36 行）：`Skill.Info.description` 改为 `optional(Schema.String)`（`Skill.Info` 不在 `payload`；普通 decode 从 skill frontmatter 解析时原生与仓库 `optional` 对 `null` 均拒绝、对缺键均接受，行为不变）。
   - `project/vcs.ts`：`Info` 的 `branch`/`default_branch`（244、245 行）与 `FileDiff` 的 `patch`/`status`（254、257 行）共 4 处改为 `optional(...)`（纯响应 schema；`ApplyInput` 不动）。

**明确不动的 `Schema.optional`（非目标）**：`protocol/src` 内所有 `query`/`payload` 字段（`location.ts`、`fs.ts`、`message.ts` 前 3 处、`session.ts` 除 128-129 外的全部、`permission.ts`、`integration.ts` 的 `label`/`code` payload、`novel.ts` 的 576+ query 与 1412+ query 等）、`packages/schema/src/novel-mode.ts` 的 `NovelModePatch`、`technique.ts` 的 `CreateTechniqueInput`/`UpdateTechniqueInput`、`packages/opennovel/src/control-plane/types.ts` 的 `WorkspaceInfo`（内层 `NullOr` 且与 `CreateInput` 共享 `branch`）以及 `WorkspaceInfo` 同文件其他请求共享字段、DB JSON 列解析（如 `handlers/novel.ts:272` 的 `parseSplitCleaningPending` 内部 struct 普通解码，非 HTTP 响应 schema）。

### D4：客户端完整分页归一与类型消费面同步

`loadDirectorySessions`（`packages/app/src/context/novel-queries.ts:521-581`）按如下要点修改（不提取新单次 helper，逻辑内联在函数内）：

- 输入参数 `list` 返回类型的游标声明放宽为 `cursor?: { next?: string | null }`（如实反映非 Effect 客户端 `JSON.parse` 可能拿到旧版 sidecar `null` 的事实，不写 `any`）。
- 循环内游标处理替换为以下结构（无 `try`/`catch`、无 `next!` 非空断言）：

```ts
const next = page.cursor.next ?? undefined
if (next !== undefined && (typeof next !== "string" || next.length === 0 || usedCursors.has(next))) {
  throw new Error("Invalid session cursor: empty, repeated, or cyclic next")
}
if (next === undefined) {
  if (page.data.length > 0) throw new Error("Invalid session cursor: missing next")
  return sessions
}

for (const session of page.data) {
  if (seenSessions.has(session.id)) continue
  seenSessions.add(session.id)
  sessions.push(session)
}
if (page.data.length < DIRECTORY_SESSION_PAGE_LIMIT) return sessions
usedCursors.add(next)
cursor = next
```

（信封检查 `!page || !Array.isArray(page.data) || !page.cursor || typeof page.cursor !== "object"` 保持在上述代码之前原样不动。）

逐条核对既有与新增行为：
- 旧版空页 `{"data":[],"cursor":{"previous":null,"next":null}}` 与新版空页 `{"data":[],"cursor":{}}`：`next` 归一为 `undefined`，进入 `next === undefined` 分支且 `page.data.length === 0` → 直接 `return sessions`。因空页 `page.data` 无元素，提前 return 与原先「收集 0 个元素后 `< limit` return」结果完全等价，且同样不会发多余请求。
- 页大小整数倍满页后的空尾页（`next` 为 `null` 或省略）：上一满页 `next` 为有效字符串继续，空尾页进入上述分支返回全部 `1000` 条已收集会话。
- 非空页 `next` 缺失或为 `null`：`next` 归一为 `undefined` 且 `page.data.length > 0` → 抛 `Invalid session cursor: missing next`（含 `"cursor"` 字样，兼容既有断言）。
- `next` 为空串 `""`：`"" ?? undefined` 仍为 `""`，首个 `if` 的 `next.length === 0` 抛 `empty, repeated, or cyclic next`。
- `next` 为数值等非字符串非空值：首 `if` 的 `typeof next !== "string"` 抛错（`input.list` TS 类型虽为 `string | null | undefined`，测试可用类型收窄外的模拟响应验证运行时防御；运行时 `typeof` 检查保留）。注：在 `next` 静态类型为 `string` 后 `typeof next !== "string"` 不触发 TS 错误。
- 重复/循环游标：`usedCursors` 的 `has` 检查与 `add` 时机保持「继续下一轮请求之前已 add 当前 `next`」的等价顺序，既有测试断言 `calls` 分别为 2 和 3 不变。
- 非空短尾页带有效 `next`：跳过前两个分支，收集元素后 `page.data.length < LIMIT` 返回，既有行为不变。
- 后续页 reject、signal abort（循环顶部 `input.signal?.throwIfAborted()` 与请求后检查均保留不动）、信封缺失均照旧抛错。
- 循环末尾 `cursor = next` 处 TS 已将 `next` 收窄为 `string`，删除原 `next!`。

其他消费面同步：
- 全仓 grep `cursor?.next`、`cursor.next`、`previous`、`systemUpdates`、`capabilities.systemUpdates` 以及本次从 `types.ts` 移除 `| null` 的字段，重点排查 `=== null`/`!== null` 比较（TS2367）或显式 `: string | null` 类型标注。已知 `home-session-index.ts`、`server-session.ts`、`server-sync.tsx`、`novel-sessions.ts`、`run.ts`、`session.ts`、`embedded-client.ts` 等使用真值判断或 `?? undefined`，预期无需改动；以各依赖包 `bun typecheck` 实测为准，只改真实报错或真值语义不符的点。
- `packages/server` 的 `session.list`/`session.messages` handler 不改（`optional` 编码自动省略 `: undefined` 的键）；确认 `session.list` 非空页恒产非空字符串 `next` 的事实写入测试注释或断言，解释「非空页无 `next` 属异常」的业务依据。

### D5：测试修正与确定性 wire 防回归守卫

1. **修正 3 处分页 mock 以覆盖真实 wire 双形态**：
   - `packages/app/src/context/novel-queries.test.ts` 的 `sessionPage`：签名放宽为 `sessionPage(ids: string[], next?: string | null, previous?: string | null)`；返回 `cursor` 按三态构造：`next === null` 时 `{ previous: null, next: null }`（旧版/未修复服务端空页形状），`next === undefined` 时 `{}`（保留既有 `sessionPage(["partial"])` 缺 `next` 测试与新版空页省略键形状），`next` 为字符串时 `{ previous: previous ?? "prev-cursor", next }`（非空页带完整 `previous` 与 `next`，贴近真实 handler）。
   - 同步核查 `packages/app/src/context/server-session.test.ts`（159 行附近）与 `packages/app/src/pages/novel/workspace-data.test.ts`（70 行附近）的分页响应构造，保持其默认返回符合服务端非空页/空页形状，并允许用例显式传 `next: null`。
2. **新增分页与委托回归测试**（全部在对应包目录运行）：
   - `loadDirectorySessions`：① 旧版 `next: null, previous: null` 空首页返回 `[]`（直接锁定本次线上事故响应体）；② 新版省略键空首页返回 `[]`；③ 1000 满页后分别接 `next: null` 空尾页与省略键空尾页均返回 1000 条且只请求 2 次；④ 非空页 `next: null` 抛 `cursor` 错误（不截断返回）；⑤ 既有全部异常用例原样保留并通过。
   - `findBoundNovelSession` / `sendNovelSessionInstruction`（`workspace-data.test.ts` 或相邻既有测试文件）：目录全部会话已归档（`session.list` 返回空数组 + `cursor: { previous: null, next: null }` 或 `cursor: {}`）时：无绑定时返回 `null` 并正常走 `create → bind → prompt`；绑定关系存在但会话已归档时同样返回 `null` 走新建绑定；后续页 reject 或非空页缺 `next` 时拒绝且不调用 `create`/`prompt`。
   - 导入 AI 拆章/报告页测试（既有 `book-import` 测试文件或 `workspace-data.test.ts` 覆盖委托层 + 组件测试覆盖报告状态，沿用包内 happy-dom 惯例与真实实现，不 mock 全局 `globalThis`）：目录无未归档会话时 AI 模式导入确认后 `create → bind → prompt` 成功并跳转工作台会话路由、不显示「AI 拆章启动失败。」；若委托在发指令前失败（如模拟后续页读取失败），报告页保留书籍标题/报告信息、显示「AI 拆章启动失败。」与具体错误文本、「启动 AI 拆章」可点击；模拟「建会话并绑定成功后 prompt 失败」后点击「启动 AI 拆章」，断言复用该会话发 prompt 且 `create` 只调用一次、书籍未重复创建（委托层可验证会话 `create` 计数为 1）。测试断言中文文案使用现有 zh 字典文案，不改 locale 文件。
3. **`packages/schema` 与 `packages/protocol` 层 `toCodecJson` 编码测试**：
   - 更新/补充 `packages/schema/test/model-capabilities.test.ts`：除原有普通 `encodeSync` 断言外，增加 `Schema.toCodecJson(Model.Capabilities)` 对 `{ systemUpdates: undefined }` 编码结果不含 `systemUpdates` 键、解码 `{}` 不报错、`systemUpdates: true` 正常编码为 `true`。
   - 为 `session-message` 的 `Compaction`、`session-event` 的压缩结束 `data`、`protocol` 的会话/消息响应 cursor struct 与各错误类（`InvalidRequestError`、`NovelImportError`、`ProjectCopyError`、`SyncErrorResponse` 等）补充 `Schema.toCodecJson` 编码 `{ 可选字段: undefined }` 断言 JSON 中无对应 `null` 键（外层与嵌套 `data` 都覆盖）；同时覆盖显式 `NullOr` 字段传 `null` 仍输出 `null`（如 `ToolInsight` 的 `organizeError`）与有值字段正常编码。
   - 断言 `Schema.toCodecJson` 编码结果与 `packages/client` 期望形状一致，防止回到只测普通 `encodeSync` 的假覆盖。
4. **端点级非流式 wire 确定性守卫测试（核心防回归）**：
   - 落点分两处避免依赖环：`packages/server/test/`（可直接 import `src/api` 的 `Api` 与 `effect`/`Schema`）测 v2 全部非流式 `success` 与 `error`；`packages/opennovel/test/`（可直接 import `PublicApi`/`InstanceHttpApi`）测 legacy 全部非流式 `success`（跳过 `HttpApiSchema.isStreamSchema` 以及 `/global/event` 这类 raw SSE 声明）与 `error`，并单独对 `/config`、`/global/config` 做请求/响应共享规则校验。若 `packages/server` 测试目录已有 httpapi 测试文件，优先并入或新建单一专用测试文件（跟随包内命名）。
   - 测试算法（与本次已跑通的盘点探针同源，但**去掉 `try`/`catch` 与 `any`**，全程用 `Option` 与类型守卫）：
     - 用 `Schema.toType(codec).ast` 取 Type AST，`Schema.toArbitrary(codec)` 配合固定种子 `fc.sample(arb, { numRuns: 40, seed: 123 })` 生成确定样本（固定 seed + 固定次数 → 每次运行样本完全相同，非概率波动测试）。
     - 按对象嵌套深度 `d`（`0..10`）逐层构造 `candidate`：仅把当前层 `acceptsUndefined` 且 `!acceptsNull` 的可选字段置为自有 `undefined`（排除 `NullOr` 显式可空字段以免把合法 `null` 误判；`NullOr` 字段允许传 `null` 输出 `null`），其余字段保留原样本并递归下钻；`Union` 用 `type`/`_tag` 判别字面量匹配样本所属分支（找不到判别匹配时才取首个非 `Undefined`/`Null` 分支）；`Arrays` 映射元素类型；`Declaration` 下钻到其 `Objects` 参数并保留原型（`Object.assign(Object.create(Object.getPrototypeOf(v)), v)`）。
     - 用 `Schema.encodeUnknownOption(s)(candidate)`（返回 `Option`）代替 `try { encode } catch {}`：对 `Option.some` 的结果做 `candidate`/`encoded` 同步递归比对，收集「`candidate` 自有键为 `undefined` 而 `encoded` 该键为 `null`」的 JSON 路径（含 `success`/`error`、HTTP method/path）。
     - `expect(leaks).toEqual([])`：断言零泄漏；一旦失败，错误 diff 直接列出具体端点与字段路径，定位精确。固定 seed 下若因未来 `Schema`/`fast-check` 升级导致随机样本变化，测试断言的是「零泄漏」而非快照，仍然成立且不会误报（因为只统计确实编码为 `null` 的实测结果）。
   - **`optionalCompat` 等价性测试**（放 `packages/schema/test/`）：用原生 `Schema.optional` 与 `optionalCompat` 分别构造同形 `Struct`，对 `{}`、`{ x: null }`、`{ x: "v" }` 以及嵌套对象/数组内同类字段组合，断言 `Schema.toCodecJson` decode 产物 `expect(optionalCompatDecoded).toEqual(nativeDecoded)` 且 `Object.keys` 顺序/集合一致（特别断言 `{ x: null }` 解码后 `Object.prototype.hasOwnProperty.call(res, "x") === true` 且 `res.x === undefined`）；断言 encode `{ x: undefined }` 与 `{}` 均为 `{}`。另在 `packages/opennovel` 补配置更新集成/单测：模拟 `PATCH` 解码 `{"shell": null}` 后传入 `Config` 更新链路，断言 JSONC 中 `shell` 键被删除且响应 JSON 不含 `"shell": null`（可复用现有 `config` 测试基建与临时目录，不碰用户真实配置）。
   - **请求入参未误改守卫**：选若干代表性非共享请求 `payload`/`query`（如 `session.update` 的 `title`、`LocationQuery` 的 `directory`、technique `UpdateTechniqueInput` 的 `name`）断言 `Schema.toCodecJson` decode 对显式 `null` 仍按原行为成功解码，确保 D3「明确不动」清单未被执行偏差破坏。

### D6：SDK 与 OpenAPI 再生成步骤及一致性核对（契约变更必做）

按仓库规则严格使用生成脚本，不手改生成目录：

1. **重新生成 `packages/client` SDK**：在 `packages/client` 目录运行 `bun run generate`（执行 `script/build.ts`，重写 `src/generated` 与 `src/generated-effect`）。禁止手工编辑这两个目录。
2. **重新生成 legacy SDK 与 OpenAPI**：在仓库根运行 `bun ./script/generate.ts`（该脚本依次执行：`bun ./packages/sdk/js/script/build.ts` → 在 `packages/opennovel` 执行 `bun dev generate > ../sdk/openapi.json` → `bun prettier --write packages/sdk/openapi.json packages/sdk/js/src/gen packages/sdk/js/src/v2`）。按 AGENTS.md 仓库约定 legacy JS SDK 的构建入口 `packages/sdk/js/script/build.ts` 已由该根脚本调用；实施时检查 `git diff --stat` 确认生成范围符合脚本定义（若根脚本与 legacy build 职责有重叠或产生非预期无关改动，先查明脚本实际产物再保留标准生成输出）。
3. **核对真实差异（排除 Windows fsmonitor 与预存脏状态干扰）**：
   - 本机 `core.fsmonitor=true` 可能让符号链接等显示假 `M`；用 `git diff -- packages/client/src/generated packages/client/src/generated-effect packages/sdk/openapi.json packages/sdk/js/src` 查看真实文本 diff，必要时结合 `git hash-object --path` 对比。
   - 预期 `packages/client/src/generated/types.ts`：`session.list`/`session.messages` 的 `cursor.previous`/`next`、`systemUpdates`、压缩相关可选字段、SSE `OpenNovelEvent` 对齐字段、各错误可选字段、`integration.get` 的 `data` 从 `| null` 收敛为非 `null` 可选类型（`next?: string`、`systemUpdates?: boolean` 等）。
   - 预期 `packages/sdk/openapi.json` 与 legacy `types.gen.ts`：上述响应字段保持/变为 `type: string`（无 `null`）与 `next?: string`；`Config` 组件经 `stripOptionalNull` 类型声明不变；`integration.get` 的 `data` 若原先 OpenAPI 含 `null` 分支，现收敛为非 `null` 可选属性——核对实际 diff 确认符合契约。
4. **验证生成幂等与 `check:generated`**：
   - 再运行一次 `bun run generate`（`packages/client`）确认连续生成无新变化。
   - `packages/client` 的 `check:generated` 脚本为 `bun run generate && git diff --exit-code -- src/generated src/generated-effect`（比较工作区与暂存区 index）：在生成物改动已 `git add` 到暂存区后运行可通过；未 `git add` 时即使代码正确也会因工作区相对 index 的生成 diff 报非零。实施时先 `git add` 预期生成文件（精确路径，绝不 `git add -A`/`git add .`），再跑 `bun run check:generated`。

### D7：验证节奏、oxlint 调用方式与推送前 CI 等价门

- 包级类型检查：按 `AGENTS.md` 在各包目录运行 `bun typecheck`（底层 `tsgo`），绝不直接调 `tsc`。受影响包目录：`packages/schema`、`packages/protocol`、`packages/core`、`packages/opennovel`、`packages/server`、`packages/client`（生成类型自洽）、`packages/app`，以及类型消费下游 `packages/sdk/js`（legacy SDK 的 `package.json` 所在目录，不在 `packages/sdk` 跑 `bun typecheck`）、`packages/sdk-next`、`packages/plugin` 等按 `turbo` 覆盖。
- lint：根 `package.json` 的 lint 脚本是 `oxlint`，根 `.oxlintrc.json` 带 `typeAware` 配置——从**仓库根**运行 `bun run lint <改动的 ts/tsx 文件列表>`（`bun run lint` 透传文件参数给 `oxlint`；若参数透传在 bun script 下需 `--`，用 `bun run lint -- <files>` 或 `bunx oxlint <files>` 从根执行，确保命中根配置），不要在子包目录裸跑 `oxlint` 导致根配置 `typeAware` 解析报错。
- 测试节奏遵守 `AGENTS.md` 与 `openspec/config.yaml`：迭代期只跑受影响包/文件的聚焦 `bun test`（测试从具体包目录运行，如 `cd packages/app && bun test --preload ./happydom.ts ./src/context/novel-queries.test.ts` 等按各包 AGENTS.md 测试命令）与 `bun typecheck`；全量回归（受影响 e2e 目录全量、受影响包全量 `bun test`、根 `bun turbo typecheck`）放在用户人工冒烟验收通过后、提交收尾/推送前执行。
- 本变更触碰 HttpApi 非流式响应/错误行为与 Protocol/Schema：
  - 必须跑 HttpApi exerciser：至少 coverage 模式 `cd packages/opennovel && bun run script/httpapi-exercise.ts --mode coverage --fail-on-missing --fail-on-skip`；推送/归档前按 `packages/opennovel/package.json` 的 `test:httpapi` 跑全三种模式（coverage、auth、effect，均带 `--fail-on-missing --fail-on-skip`）。
  - 改了 Protocol/Schema → 已跑 `bun run generate`（`packages/client`）与根 `bun ./script/generate.ts`，收尾前再跑一次生成验证幂等。
  - 推送前 CI 等价本地门：仓库根 `bun turbo typecheck` 全量（本机 `--concurrency=1` 已验证稳定）+ 受影响包全量 `bun test` + HttpApi exerciser 三模式 + 生成再验，全绿才推；推送 `main` 后确认远端 GitHub Actions（generate / typecheck / test）全绿才算完成（当前远端 `gh` 凭据 401 失效时先如实报告凭据阻塞，由用户凭据就绪后推送并核验 CI，不把未推送伪报为已完成归档收尾）。

## Risks / Trade-offs

- **[风险] 生成类型移除 `| null` 导致下游 `=== null`/`!== null` 报 TS2367，或误把运行期 `null` 路径改成不安全代码** → 缓解：先改 schema 并在 `packages/client` 重新生成，随后立刻对所有引用包跑 `bun typecheck` 收集完整报错清单；兼容跨版本 sidecar 的非 Effect 读取点统一用 `?? undefined`（对 `string | null | undefined` 和 `string | undefined` 都类型合法且不触发 TS2367），确实只服务新版 wire 的逻辑用真值/布尔判断；绝不手改 `src/generated` 或在源码里用 `as any` 压错。
- **[风险] 误把请求 `payload`/`query` 字段替换为仓库 `optional` 导致外部传 `null` 被 400 拒绝** → 缓解：D3 给出明确的文件与行级「不动」清单，替换时以 struct 上下文核对（不全局盲替换 `protocol` 的 `Schema.optional`）；D5 请求入参 `null` 解码守卫测试锁定代表性入参；`config/v1` 只用 decode 等价的 `optionalCompat` 而非严格 `optional`。
- **[风险] `optionalCompat` 普通 decode 对配置文件中显式 `null` 从抛错变为接受，改变配置文件容错表现** → 缓解：该变化仅把原本非法的配置宽松视为未设置，不使任何原本合法的配置失效；D5 用配置文件解析测试与 `PATCH` JSONC 删键测试双向验证，确保无快照/错误文案断言被破坏（若既有测试专门断言「配置文件含 `null` 必须报错」，则评估该断言对应的安全意图，在任务中记录并按配置契约同步测试预期，而非为迁就旧测试破坏 wire 收敛）。
- **[风险] `ConfigV1` 中个别 schema 也被其他非 HTTP 模块以 `toCodecJson` 编码复用，意外改变其输出格式** → 缓解：`optionalCompat` 与仓库 `optional` 的普通编码本就省略 `undefined`，其 `toCodecJson` encode 省略 `undefined` 与「期望干净 JSON」方向一致；`ConfigV1` 是配置模型，`JSON.stringify` 落盘本来就省略 `undefined`，不产生脏数据。
- **[风险] 确定性守卫测试算法本身出现假阴性（如某些联合分支样本未生成成功编码值）** → 缓解：固定种子 40 个样本 × 11 个对象深度逐层扫描（每层独立避免祖先 `undefined` 遮挡）+ `encodeUnknownOption` 保留所有能编码成功的样本；同时在 `schema`/`protocol` 层再叠加对具体已知 schema 的直接 `Schema.toCodecJson` 定点测试（D5 第 3 条）双保险，并确保守卫测试在修复前确实能抓到旧代码（实现时先对未修复代码运行一次新守卫测试确认其变红并列出本次盘点字段，证明测试有效后再完成修复转绿——TDD 式自证）。
- **[风险] `bun ./script/generate.ts` 在 Windows 本地生成大量无关格式化差异或触碰预存文件** → 缓解：生成前记录相关目录 `git status`；生成后逐一核对 `git diff` 文本内容；只精确 `git add` 属于本变更预期生成/修改的路径，绝不使用 `git add -A` 或 `git add .`，不触碰预存的符号链接 `T`、`packages/console/app/public/email`、`.claude/settings.local.json` 等无关项。

## Migration Plan

1. 无数据库结构迁移、无持久化格式迁移；本地 `novel.db`、`session.db`、配置文件与原文存档格式均保持兼容。
2. 部署顺序（单仓同版本发布）：Schema/Protocol/Core/legacy 响应 schema 与客户端 `packages/client` 生成类型在同一功能分支内完成并一起发布。桌面应用内 sidecar 与 Web UI 同版本打包，重启应用即同时生效。
3. 跨版本短期窗口：若 Web/桌面 UI 先于 sidecar 更新，`loadDirectorySessions` 的 `?? undefined` 已兼容旧 sidecar 的 `next: null`；其余 `app` 对响应字段的读取若涉及 `null` 一并按 `?? undefined`/真值安全处理。非 Effect `JSON.parse` 客户端收到「省略键」时字段值为 `undefined`，与既有可选属性访问完全兼容。`generated-effect`/`sdk-next` 与服务端同版本配套使用。
4. 回滚策略：直接回滚本变更的代码与生成物提交即可恢复原生 `Schema.optional` 声明与旧类型；因为未改变任何持久化编码格式（普通编码与存储解码前后一致），回滚代码不需要任何数据修复或回滚脚本。
