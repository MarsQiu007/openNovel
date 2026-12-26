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
| 普通 `decodeUnknownSync` 解码 `{ "x": null }`（来自 JSON 文本） | 抛错（拒绝 `null`） | 抛错（拒绝 `null`） |
| 普通 `decodeUnknownSync` 解码 `{}` | `{}`（无自有键） | `{}`（无自有键） |
| 普通 `decodeUnknownSync` 解码内存对象 `{ x: undefined }`（显式自有 `undefined` 键） | 成功，产出 `{ x: undefined }` | **抛错**（`optionalKey` 拒绝显式 `undefined` 值） |
| `Schema.fromJsonString` decode `{"x":null}` / encode `{ x: undefined }` | 失败 / `{}` | 失败 / `{}`（实测两者完全等价） |

由此推出四个关键事实：
1. wire 出现 `null` 的条件是「schema 使用原生 `Schema.optional`（或非 `optionalKey` 的 `Schema.UndefinedOr` 字段）」且「producer 对象带有显式自有键 `key: undefined`」。只测普通 `encodeSync` 测不出这个差异——这正是原 `packages/schema/test/model-capabilities.test.ts` 漏检的原因。
2. 对不兼作请求 `payload`/`query` 的响应/错误字段，把原生 `Schema.optional` 换成仓库 `optional`，普通**编码**行为完全不变（都省略 `undefined`），普通**解码**对所有合法 JSON 解析结果（`JSON.parse` 产物的键值不含 `undefined`）也完全不变（都拒绝 `null`、缺键都得 `{}`）。仅有两类差异：`toCodecJson` 下的编解码行为（即本方案要修的 HTTP JSON wire 与 Effect 客户端运行时解码），以及**内存 JS 对象显式传 `{ x: undefined }` 做普通 `decode`/`Schema.is`**（后者会变拒绝，必须审查所有普通 decode 调用点，见下条）。
3. 已穷查目标 schema 的普通 `decode`/`Schema.is` 调用点并确认输入均不含自有 `undefined` 键：
   - `SessionMessage.Message` 的 5 处普通 decode（`projector.ts:27`、`history.ts:111`、`revert.ts:52`、`store.ts:69`、`session.ts:261`）输入均为 `{ ...row.data, id: row.id, type: row.type }`；`SessionMessageTable.data` 为 Drizzle `text({ mode: "json" })`（底层 `JSON.parse`），不可能有 `undefined` 值。
   - `v1-migration.ts:325` `decodeV2Message` 的 compaction 构造器（405-438 行）只传 `reason`/`summary`/`recent` 等显式有值字段，不传 `usage`/`error`/`cause` 键；实施时以既有 v1-migration 测试复核。
   - `EventV2` 的 `decodeSerializedEvent`（`event.ts:59`）仅被 `events.durable` 的 DB `readAfter` 调用（`EventTable.data` 同为 `text({ mode: "json" })`）；`replay`（`event.ts:455`）调用方在 `control-plane/workspace.ts` 中传入来自同步传输 JSON 的 `payload.syncEvent`。
   - `Schema.is(SessionEvent.Durable)`（`session.ts:532`）作用于 `events.durable` 流，而该流全部来自 DB `readAfter` → `decodeSerializedEvent` 的解码产物（解码缺键字段为无自有键对象，实测确认），不会误判滤掉事件。
   - `session.ts` 中 `Schema.is`/`Stream.filter` 以外的 `Model.Capabilities`/`Skill.Info`/`Vcs` 等均来自 DB 或服务端构造后经 HTTP/JSON 边界，且全量聚焦测试与 `turbo test` 兜底验证。
4. `Schema.Class` / 错误类与仓库 `optional` 组合已用真实实例实测通过：`new C({ name: "a", x: undefined, y: undefined })`（`x` 为 `optional(String)`、`y` 为 `optional(NullOr(String))`）经 `Schema.toCodecJson(C)` 编码为 `{"name":"a"}`（`undefined` 省略、`NullOr` 的 `null` 保留输出 `null`），解码缺键对象正常。**测试注意**：给类实例编码测试必须传真实实例（`new C(...)` 或保留原型的 `Object.assign(Object.create(Object.getPrototypeOf(v)), v)`），不能用 `{ ...instance }` 展开成普通对象（会丢原型触发 `instanceof` 报 `Expected C`）。
5. 原生 `optional` 的 `toCodecJson` decode 把 `{x:null}` 解为**自有键 `x: undefined`**。`Config.update`/`Config.updateGlobal` 直接消费解码后的配置对象：`patchJsonc` 通过 `Object.entries(patch)` 把自有 `undefined` 键交给 `modify` 执行 JSONC **删键**（`writableGlobal` 里 `shell: ""` 转 `shell: undefined` 删键也是同一机制）。因此共享请求体的字段不能简单换成「`null` 解码后丢键」的编码器，否则外部传 `{"x":null}` 将不再删除配置键。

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

在 `packages/schema/src/schema.ts` 紧邻 `optional` 新增并导出 `optionalCompat`（最终落地实现）：

```ts
const undefinedOmitOnJsonEncode = Schema.declareConstructor<undefined, undefined>()(
  [],
  () => (u, self) =>
    u === undefined
      ? Effect.succeed(u)
      : Effect.fail(new SchemaIssue.InvalidType(self, Option.some(u))),
  {
    expected: "undefined",
    generation: { runtime: "Schema.Undefined", Type: "undefined" },
    toArbitrary: () => (fc) => fc.constant(undefined),
    toCodecJson: () =>
      Schema.link()(Schema.Null, {
        decode: SchemaGetter.transform(() => undefined),
        encode: SchemaGetter.omit(),
      }),
  },
)

export const optionalCompat = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.Union([schema, undefinedOmitOnJsonEncode]))
```

已实测其行为（`packages/schema/test/optional-compat.test.ts` 与 `packages/opennovel/test/config/optional-compat-config.test.ts` 锁定）：
- `.Type` 与 `.Encoded`：`string | undefined`（或 `S["Type"] | undefined` / `S["Encoded"] | undefined`）可选键，与原生 `Schema.optional` **完全一致**，均不含 `null`（TS 类型经 `Equal` 双向严格相等断言验证）。
- 普通 `decodeUnknownSync` 与 `encodeSync` 与原生 `Schema.optional` **完全一致**：`{ x: null }` 普通 decode 拒绝；`{ x: undefined }` 普通 decode 产出自有键 `x` 且值为 `undefined`；普通编码按原生行为处理（对纯 JSON 输入与普通 `fromJsonString` 一致省略 `undefined`）。
- `toCodecJson` decode 与原生 `Schema.optional` **完全一致**：`{}` → `{}`（无自有键 `x`），`{ x: null }` → 自有键 `x` 且值为 `undefined`（`hasOwnProperty` 为 true），`{ x: "ok" }` → `{ x: "ok" }`。
- `toCodecJson` encode（HttpApi 非流式 JSON 响应编码路径）**唯一差异**：`{ x: undefined }` → `{}`（原生 `Schema.optional` 会编码为 `{"x":null}`），`{}` → `{}`，`{ x: "ok" }` → `{ x: "ok" }`。
- OpenAPI 与代码文档元数据 **100% 与原生一致**：`optionalCompat` 根 AST 是无 `encoding` 的 `Union`（与原生 `optionalKey(UndefinedOr(S))` 同构），`SchemaRepresentation.getLastEncoding` 停在根节点本身，因此后续 `.annotate({ description })` / `.annotateKey(...)` 与内层注解全部保留；内层 `undefinedOmitOnJsonEncode` 的 `toCodecJson` link 目标 `Schema.Null` 与原生 `Undefined` 的 `toCodecJson` link 目标相同。在 6 种基础类型 × 5 种内外层注解组合（共 45 个变体）上实测 `OpenApi.fromApi` 原始输出（`stripOptionalNull` 之前）与原生 `Schema.optional` **0 差异**（`stripOptionalNull` 后亦 0 差异），`SchemaRepresentation.toCodeDocument` 的 `.Type` 字符串亦全部一致。因此 legacy `public.ts` 的 `stripOptionalNull` 行为与原生逐字段相同，`packages/sdk/openapi.json` 与 `packages/sdk/js/src/v2/gen/types.gen.ts` 中 `Config` 组件描述与类型声明**零漂移**（实测两文件 diff 仅含 `integration.get` 的 `data` 变为非必填非 null）。
- `httpapi-codegen` 可移植性与属性测试兼容：`generation` 注解（`runtime: "Schema.Undefined", Type: "undefined"`）与 `toArbitrary`（`fc.constant(undefined)`）使 `U` 通过 `httpapi-codegen` 的 `assertPortable`/`metadataPortable` 检查，且 `Schema.toArbitrary(ConfigV1.Info)` 生成的全部样本均能正常解码（`core/test/config/config.test.ts` FastCheck 属性测试通过）。`packages/client` 使用 `emitPromise`（仅取 `.Type` 生成类型）与 `emitEffectImported`（直接引用 `ClientApi` 权威 schema），不依赖 `emitEffect` 独立组内联输出。
- 因此 `PATCH /config` 或 `PATCH /global/config` 传 `{ "shell": null }` 时，`toCodecJson` 解码产物仍是带自有键 `shell: undefined` 的对象，传给 `patchJsonc` 后照旧执行删键；`config.ts` handler 的 `update` 返回 `ctx.payload` 时，经 `optionalCompat` 的 `toCodecJson` encode 会把这些 `undefined` 键省略掉，响应 JSON 不再回显 `"shell": null`。

**替换范围**：`packages/core/src/config/v1/` 下所有非测试 `.ts` 文件中的 `Schema.optional(X)` → `optionalCompat(X)`、`X.pipe(Schema.optional)` → `X.pipe(optionalCompat)`（已用括号配对脚本扫描全部 `Schema.optional(...)` 调用，内层含 `NullOr` 的数量为 **0**，不会误吞显式 `null` 业务值）。文件顶部从 `@opennovel-ai/schema/schema` 导入 `optionalCompat`（各文件已有从 `@opennovel-ai/schema/...` 的导入惯例，遵循无 alias 规则）。替换后 `grep "Schema\.optional" packages/core/src/config/v1` 在非测试源码中应为 0（实测为 0）。

**备选与否决理由**：
- 共享 `ConfigV1` 也换仓库 `optional`：`PATCH` 传 `null` 会在 `toCodecJson` decode 阶段直接 400，破坏外部调用方清配置能力；即使改在 handler 前预处理 `null` 也需要额外中间件且丢掉与原生 decode 的精确等价性。
- 为 `Config` 单独复制一套响应专用 schema：字段近 40 个且嵌套十余层，产生双份 schema 维护负担与 OpenAPI 组件重名/改名风险，违背「不引入冗余结构」要求。
- 用 `Schema.optional(schema).pipe(Schema.decodeTo(Schema.optional(Schema.toType(schema)), ...))` 包装：会在根 AST 引入 `encoding` 外壳，`SchemaRepresentation` 的 `getLastEncoding` 沿编码链走到末环 `link.to` 而丢掉后加在外层节点上的 `.annotate` 元数据（实测 `Union` 外层 `description` 在 `OpenApi.fromApi` 原始输出即丢失，导致 `packages/sdk/openapi.json` 7 处 `Config` 描述回退与 `types.gen.ts` JSDoc 回退），且其 `Encoded` 类型含 `null`、原生 OpenAPI 会带 `null` 分支。改用 `Schema.optionalKey(Schema.Union([schema, undefinedOmitOnJsonEncode]))` 保持根 AST 无 `encoding` 后彻底消除该问题。
- 内层 `undefined` 分支 decode 用 `Option.filter` 把 `null` 变成 `Option.none()`：会把 `{x:null}` 解成 `{}`（丢自有键），破坏 `patchJsonc` 删键，故 JSON decode 用 `SchemaGetter.transform(() => undefined)` 保留 `Option.some(undefined)`。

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
   - 导入 AI 拆章/报告页测试（分两层落地）：① 委托层在 `workspace-data.test.ts`（happy-dom 单测）覆盖「建会话并绑定成功后 prompt 首次失败、随后重试同一委托时复用该未归档绑定会话直接发 prompt 且 `create` 总计只调用 1 次」与目录无未归档会话时各游标形态；② UI 报告状态与交互层落在 Playwright smoke `packages/app/e2e/smoke/book-import-ai-split.spec.ts`（包内无 `.test.tsx` / `@solidjs/testing-library` 组件测试基建，仓库 UI 流程测试统一用 Playwright smoke，与 `book-import-tidy.spec.ts` 一致）：zh locale（localStorage `opennovel.global.dat:language`）下验证目录空页 wire `next: null` 时 AI 模式导入确认后自动 `create → bind → prompt` 成功并跳转工作台会话路由、不显示「AI 拆章启动失败。」；模拟后续页非空缺 `next` 时报告页保留书名/报告信息、显示「AI 拆章启动失败。」与 `Invalid session cursor: missing next`、「启动 AI 拆章」可点击且 create/bind/prompt 均为 0；恢复分页后点击「启动 AI 拆章」重试成功跳转且 create/prompt 各 1 次。断言使用现有 zh 字典文案，不改 locale 文件与组件源码。
3. **`packages/schema` 与 `packages/protocol` 层 `toCodecJson` 编码测试**：
   - 更新/补充 `packages/schema/test/model-capabilities.test.ts`：除原有普通 `encodeSync` 断言外，增加 `Schema.toCodecJson(Model.Capabilities)` 对 `{ systemUpdates: undefined }` 编码结果不含 `systemUpdates` 键、解码 `{}` 不报错、`systemUpdates: true` 正常编码为 `true`。
   - 为 `session-message` 的 `Compaction`、`session-event` 的压缩结束 `data`、`protocol` 的会话/消息响应 cursor struct 与各错误类（`InvalidRequestError`、`NovelImportError`、`ProjectCopyError`、`SyncErrorResponse` 等）补充 `Schema.toCodecJson` 编码 `{ 可选字段: undefined }` 断言 JSON 中无对应 `null` 键（外层与嵌套 `data` 都覆盖）；同时覆盖显式 `NullOr` 字段传 `null` 仍输出 `null`（如 `ToolInsight` 的 `organizeError`）与有值字段正常编码。
   - 断言 `Schema.toCodecJson` 编码结果与 `packages/client` 期望形状一致，防止回到只测普通 `encodeSync` 的假覆盖。
4. **端点级非流式 wire 确定性守卫测试（核心防回归；单文件、CI 内执行、零新依赖、亚秒级纯函数采样）**：
   - **唯一守卫测试文件落点**：`packages/opennovel/test/server/httpapi-optional-wire.test.ts`（唯一的 wire 守卫测试文件），共享纯 AST 辅助集中在单一非测试模块 `packages/opennovel/test/lib/wire-optional-check.ts`（导出 `checkApi`/`checkGroup` 等，只被该守卫测试引用、不跨包复制、不进生产源码），文件内两个顶层 `describe` 分别测 v2 `Api`（从 `@opennovel-ai/server/api` 导入）与 legacy `PublicApi`（从 `@/server/routes/instance/httpapi/public` 导入）。
     - **为什么不放 `packages/server/test/` 并写两份**：`turbo.json` 的 `test` 任务只有 7 个包（`opennovel`、`core`、`app`、`ui`、`novel-store`、`session-ui`、`client`），`packages/server` **不在 CI `turbo test` 内**，放那里 CI 不会执行 v2 守卫；复制两份 150 行遍历器又违反反冗余规则。放进 `packages/opennovel/test/` 后 v2 与 legacy 守卫都由 CI `opennovel#test`（`script/test-sharded.ts` 收集全部 `test/**/*.test.ts`）执行。
     - **测试组织**：AST 辅助放在单一共享模块 `test/lib/wire-optional-check.ts`（全部 `type` 别名与类型守卫，不用 `any`、不用 `try/catch`、不 `import fast-check`——避免未在 `package.json` 声明的幻影依赖），守卫测试文件对 v2 `Object.values(api.groups)` 与 legacy `Object.values(PublicApi.groups)` **按每个非流式 group 生成一个 `test(...)`**（v2 24 个 + legacy 39 个 group = 63 个 group 泄漏用例，外加非空转、两组 100% 采样率与请求 `null` 兼容共 **65 个测试**；纯流式 `server.event` group `checked=0` 自动跳过），每个 group 的泄漏路径独立断言 `toEqual([])`，失败时测试名直接标出 group。
     - **跳过范围**：仅跳过 `HttpApiSchema.isStreamSchema(s)` 的流式成功响应与 `/global/event`（`handleRaw` 手写 SSE 流、不走 `s` 编码）；其余全部非流式 `success` 与全部 `error`（包括 legacy `/config` 与 `/global/config`）统一纳入同一断言——因为 `optionalCompat` 的 encode 同样省略 `undefined`，修复后 `Config` 响应也不再有 `undefined → null` 泄漏，**无需为 `Config` 设任何豁免**。
   - **测试算法（已通过原型实测验证）**：不随机、不猜 `DateTime`/类实例叶子值，而是从端点 wire codec `s` 自身的 decode 自举合法 Type 样本：
     1. `wireSamples(s.ast)` 生成纯 JSON wire 候选：`String` 用 `Schema.decodeUnknownOption(Schema.make(node))` 从内置候选池（含 `wrk_`/`ses_`/`per_` 等前缀品牌 ID、UUID、URL、路径、`provider/model` 等）筛出合法值；`Number` 同样预筛（`1`、`0`、`1700000000000` 等）；`Literal` 取字面量；`Arrays` 生成 `[]`、单元素数组与 3 元素最小数组（覆盖 `minItems:3`）并用同一 `decodeUnknownOption` 预筛；`Objects` 按字段候选交错生成至多 `64` 个变体；`Union` 对各非 `Undefined`/`Void` 分支各取前 4 个候选后**按分支轮询交错**（防止前几个分支挤满截断排在后面的联合臂，如 `compaction`/`session.next.compaction.ended`），含 `null` 候选由解码器筛除；`Declaration` 有 `Objects` 参数时递归生成其 JSON 对象，无 `Objects` 参数（如 `DateTime` 的 wire 数值 codec、`Uint8Array`）用 `validLeafValues` 从 `[1700000000000, 1, 0, ISO字符串, "s", null, new Uint8Array()]` 预筛。最终实测参数（数组元素候选取前 `48` 个、对象变体上限 `64`、`typeSamples` 上限 `256`）下 **1,117 个目标非流式 codec（v2 496 + legacy 621）采样成功率 100%（`unsampled=0`）**。
     2. `typeSamples` 用 `Schema.decodeUnknownOption(s)(wireSample)` 筛出能成功解码的候选并取 `Option.value`——得到的是 `s` 解码器亲手构造的真实 Type 值（真类实例、真 `DateTime` 实例，原型正确），上限 `256` 个。
     3. 按对象嵌套深度 `d = 0..10` 逐层生成 `candidate = setUndefinedAtDepth(tAst, base, 0, d)`：只把 `objDepth === d` 且「可选（`ps.type.context?.isOptional === true` 或浅层联合含 `Undefined`）且浅层联合不含 `Null`（`!isNullableAst`）」的字段置为自有 `undefined`（浅层判断只沿 `Union.types`/`Suspend` 外壳，**不深入子 `Objects` 的 `propertySignatures`**，避免把子对象内层 `NullOr` 误判到外层）；类实例拷贝用 `Object.assign(Object.create(Object.getPrototypeOf(value)), value)` 保留原型与 `instanceof`；`Union` 用 `pickArm` 按 `type`/`_tag` 判别字面量只选匹配 `cand` 的分支（杜绝跨分支把 `Compaction.error` 误记到 `Assistant.error` 名下——原型已验证 `Assistant.error` 零误报）。
     4. 用 `Schema.encodeUnknownOption(s)(candidate)`（`Option` 判成功，无 `try/catch`）编码，成功后用 `collectNullLeaks` 配对遍历 `candidate` 与 `encoded`（数组同步按下标配对、`Union` 同样只走 `pickArm` 分支），收集「`candidate` 该自有键为 `undefined` 且 `encoded` 该键为 `null`」的路径并 `expect(leaks).toEqual([])`。
     - 原型实测上述算法在**未修复代码**上总耗时约 **1.7 秒**（按 group 拆分后单测试仅几十毫秒），检出全部已知真实泄漏（两套游标、`systemUpdates`、`Compaction` 三字段、`session.history` 的 `data[].data.usage`、全部错误可选字段、legacy 各响应 struct 与 `Config` 共享树），且对已是仓库 `optional` 的字段（`Assistant.error`、`Location.Ref.workspaceID`、`Model.Ref.variant` 等）零误报。
   - **`optionalCompat` 等价性测试**（放 `packages/schema/test/`）：用原生 `Schema.optional` 与 `optionalCompat` 分别构造同形 `Struct`，对 `{}`、`{ x: null }`、`{ x: "v" }` 以及嵌套对象/数组内同类字段组合，断言 `Schema.toCodecJson` decode 产物 `expect(optionalCompatDecoded).toEqual(nativeDecoded)` 且 `Object.keys` 一致（特别断言 `{ x: null }` 解码后 `Object.prototype.hasOwnProperty.call(res, "x") === true` 且 `res.x === undefined`）；断言 encode `{ x: undefined }` 与 `{}` 均为 `{}`。配置更新 HTTP 集成测试**直接追加到既有 `packages/opennovel/test/server/httpapi-config.test.ts`**，复用其 `app()`、`tmpdirEffect`、`it.live` 与 `afterEach`（`disposeAllInstances`/`resetDatabase`）清理模式（遵循 `test/AGENTS.md` 与 `test/server/AGENTS.md`，不碰用户真实配置）。
   - **请求入参未误改守卫**：选若干代表性非共享请求 `payload`/`query`（如 `session.update` 的 `title`、`LocationQuery` 的 `directory`、technique `UpdateTechniqueInput` 的 `name`）断言 `Schema.toCodecJson` decode 对显式 `null` 仍按原行为成功解码，确保 D3「明确不动」清单未被执行偏差破坏。

### D6：SDK 与 OpenAPI 再生成步骤及一致性核对（契约变更必做）

按仓库规则严格使用生成脚本，不手改生成目录：

1. **重新生成 `packages/client` SDK**：在 `packages/client` 目录运行 `bun run generate`（执行 `script/build.ts`，重写 `src/generated` 与 `src/generated-effect`）。禁止手工编辑这两个目录。
2. **重新生成 legacy SDK 与 OpenAPI**：在仓库根运行 `bun ./script/generate.ts`（该脚本依次执行：`bun ./packages/sdk/js/script/build.ts` → 在 `packages/opennovel` 执行 `bun dev generate > ../sdk/openapi.json` → `bun prettier --write packages/sdk/openapi.json packages/sdk/js/src/gen packages/sdk/js/src/v2`）。按 AGENTS.md 仓库约定 legacy JS SDK 的构建入口 `packages/sdk/js/script/build.ts` 已由该根脚本调用；实施时检查 `git diff --stat` 确认生成范围符合脚本定义（若根脚本与 legacy build 职责有重叠或产生非预期无关改动，先查明脚本实际产物再保留标准生成输出）。
3. **核对真实差异（排除 Windows fsmonitor 与预存脏状态干扰）**：
   - 本机 `core.fsmonitor=true` 可能让符号链接等显示假 `M`；用 `git diff -- packages/client/src/generated packages/client/src/generated-effect packages/sdk/openapi.json packages/sdk/js/src` 查看真实文本 diff，必要时结合 `git hash-object --path` 对比。
   - 预期 `packages/client/src/generated/types.ts`：`session.list`/`session.messages` 的 `cursor.previous`/`next`、`systemUpdates`、压缩相关可选字段、SSE `OpenNovelEvent` 对齐字段、各错误可选字段、`integration.get` 的 `data` 从 `| null` 收敛为非 `null` 可选类型（`next?: string`、`systemUpdates?: boolean` 等）。
   - 实测 `packages/sdk/openapi.json` 与 legacy `types.gen.ts`：`Config` 组件及全部非目标字段描述、类型声明零漂移；唯一文本 diff 为 `integration.get` 的 `data`——OpenAPI 中由 `required: ["location", "data"]` 的 `$ref: IntegrationInfo` 变为 `required: ["location"]` 下的非空内联对象属性（结构与 `IntegrationInfo` 组件逐字段相等、无 `null`），`types.gen.ts` 对应 `data?: { ... }`。
4. **验证生成幂等与 `check:generated`**：
   - 再运行一次 `bun run generate`（`packages/client`）确认连续生成无新变化。
   - `packages/client` 的 `check:generated` 脚本为 `bun run generate && git diff --exit-code -- src/generated src/generated-effect`（比较工作区与暂存区 index）：在生成物改动已 `git add` 到暂存区后运行可通过；未 `git add` 时即使代码正确也会因工作区相对 index 的生成 diff 报非零。实施时先 `git add` 预期生成文件（精确路径，绝不 `git add -A`/`git add .`），再跑 `bun run check:generated`。

### D7：验证节奏、CI 精确命令与平台差异（已对照 `.github/workflows` 与 `turbo.json` 核实）

- **CI 工作流实际命令**（审查已逐行核对 `.github/workflows/{generate,test,typecheck}.yml` 与 `turbo.json`）：
  - `generate.yml`：Ubuntu 上仅执行 `./script/generate.ts` 后 `git diff --exit-code`（全仓范围 diff 必须为空）。根 `package.json` **没有 `"generate"` script**（根目录跑 `bun run generate` 会报 script not found），因此根生成命令统一写 `bun ./script/generate.ts`；`packages/client` 的生成是 `cd packages/client && bun run generate`，其 `check:generated` 在 `test.yml` 的 Linux-only 步骤中执行。
  - `test.yml` 的 unit 步：矩阵 Linux/Windows，运行 `GITHUB_ACTIONS=false bun turbo test`（`turbo.json` 仅 7 个 `test` 任务：`opennovel`、`core`、`app`、`ui`、`novel-store`、`session-ui`、`client`；Windows 带 `OPENNOVEL_TEST_SKIP_HEADLESS_BROWSER=true`）。随后 Linux-only 步骤才运行 `packages/client` 的 `bun run check:generated`、`packages/opennovel` 的 `bun run test:httpapi` 与 `bun run test:technique-e2e`——注释明确说明 Windows 上 `bun-pty` FFI `pty.create` 失败与浏览器超时所以只在 Linux 跑 exerciser 和 technique e2e。
  - `node-runtime` job（Ubuntu）：3 条 `bun build --target=node --outfile /tmp/*.mjs`（`packages/novel-store/test-node/with-transaction.node.ts`、`technique-feedback-migration.node.ts`、`packages/opennovel/test-node/sync-consume.node.ts`）→ `grep -q "setReturnArrays"` 且 `! grep -q "bun:sqlite"` → `node --test` 三个 bundle（此前本机已实测 9/9 通过）。
  - `typecheck.yml`：`bun turbo typecheck --concurrency=1`。
- **包级类型检查与测试命令**：
  - 类型检查：在各包目录运行 `bun typecheck`（底层 `tsgo`），绝不手动调 `tsc`。legacy SDK 包目录是 **`packages/sdk/js`**（`packages/sdk` 无 `package.json`）。`packages/schema`、`packages/protocol` 有独立 `bun test`（核查各自 `package.json` `test` 脚本）；`packages/opennovel` 全量测试是 `bun run script/test-sharded.ts`（把 `test/**/*.test.ts` 分 4 片串行，防 Windows Bun runner 累计死循环），单文件聚焦测试在 `packages/opennovel` 下运行 `bun test --timeout 90000 <测试文件相对路径>`（`bunfig.toml` 已配置 `preload = ["@opentui/solid/preload", "./test/preload.ts"]`，无需手动加 `--preload`）。`packages/app` 单文件按 `packages/app/AGENTS.md` 用 `bun test --preload ./happydom.ts <路径>`。
  - lint：根 `package.json` 的 `lint` 脚本是 `oxlint`，根 `.oxlintrc.json` 带 `typeAware` 配置——从**仓库根**运行 `bun run lint -- <改动的 ts/tsx 文件列表>`（或根目录 `bunx oxlint <文件列表>`），不要在子包目录裸跑 `oxlint`。
  - 测试节奏遵守 `AGENTS.md` 与 `openspec/config.yaml`：迭代期只跑受影响包/文件的聚焦 `bun test` 与 `bun typecheck`；全量回归放在冒烟验收通过后、提交收尾/推送前执行。
  - HttpApi exerciser 本地门禁：coverage 模式在 Windows 本机已实测可通过，本地必须全绿：`cd packages/opennovel && bun run script/httpapi-exercise.ts --mode coverage --fail-on-missing --fail-on-skip`。三模式 `bun run test:httpapi` 在本地执行一次：其中 coverage 必须过；若 `auth`/`effect` 仅因 CI 注释明示的 Windows `bun-pty` `pty.create` FFI 平台限制失败，按 `AGENTS.md` CI 排查规则做基线 A/B 对照证明与本变更无关并如实记录（有可用 WSL/Linux 环境则在 Linux 下跑通三模式），最终由 Linux CI 终验——不硬改无关 PTY 代码，也不把平台性失败伪报成全绿。
  - 改了 Protocol/Schema → 已跑 `cd packages/client && bun run generate` 与根 `bun ./script/generate.ts`，收尾前再跑 `bun ./script/generate.ts` 并按 CI `generate.yml` 方式确认相关生成文件无二次漂移（本机工作区存在预存符号链接 `T` 与未跟踪本地文件，不能直接拿全仓 `git status` 非空当生成漂移——只对生成路径 `packages/sdk/openapi.json`、`packages/sdk/js/src` 用 `git diff --exit-code -- <paths>` 与干净 blob hash 核对，并在 Linux CI 以全仓 `git diff --exit-code` 终验）。
  - `packages/docs/openapi.json` 不属于 `script/generate.ts` 产物（且本机预存为符号链接 `T` 状态），`packages/opennovel/script/schema.ts` 也不在 CI `generate` 内（且其 `normalize` 本已剥除 `anyOf` 的 `null`，`optionalCompat` 不改变输出）——两者均不生成、不修改、不提交。
  - 推送前 CI 等价本地门：根 `bun turbo typecheck --concurrency=1` + CI 7 个 `turbo test` 任务包全量测试（Windows 按 CI 设 `OPENNOVEL_TEST_SKIP_HEADLESS_BROWSER=true`）+ 本次改动补充包（`schema`、`protocol`、`server`、`packages/sdk/js`）全量测试 + exerciser coverage（及三模式平台归因）+ `node-runtime` + 生成幂等核对。推送 `main` 后确认远端 GitHub Actions（generate / typecheck / test）全绿才算完成（当前远端 `gh` 凭据 401 失效时先如实报告凭据阻塞，不把未推送伪报为已完成归档收尾）。

## Risks / Trade-offs

- **[风险] 生成类型移除 `| null` 导致下游 `=== null`/`!== null` 报 TS2367，或误把运行期 `null` 路径改成不安全代码** → 缓解：先改 schema 并在 `packages/client` 重新生成，随后立刻对所有引用包跑 `bun typecheck` 收集完整报错清单；兼容跨版本 sidecar 的非 Effect 读取点统一用 `?? undefined`（对 `string | null | undefined` 和 `string | undefined` 都类型合法且不触发 TS2367），确实只服务新版 wire 的逻辑用真值/布尔判断；绝不手改 `src/generated` 或在源码里用 `as any` 压错。
- **[风险] 误把请求 `payload`/`query` 字段替换为仓库 `optional` 导致外部传 `null` 被 400 拒绝** → 缓解：D3 给出明确的文件与行级「不动」清单，替换时以 struct 上下文核对（不全局盲替换 `protocol` 的 `Schema.optional`）；D5 请求入参 `null` 解码守卫测试锁定代表性入参；`config/v1` 只用 decode 等价的 `optionalCompat` 而非严格 `optional`。
- **[风险] `optionalCompat` 引入外层包装后丢失字段 OpenAPI `description`/元数据或改变配置文件解码容错表现** → 缓解：最终实现的普通 decode、普通 encode、`toCodecJson` decode 与 `.Type`/`.Encoded` 均与原生 `Schema.optional` 完全一致（无容错边界变化）；根 AST 保持无 `encoding` 的 `Union` 使 `.annotate`/`annotateKey` 不丢，`optional-compat.test.ts` 对 6 种类型 × 内外层 `annotate`/`annotateKey` 共 36 组用例断言 `OpenApi.fromApi` 输出与 `toCodeDocument` 的 `.Type` 与原生逐字段相等，另用 `core` 配置解析与 `opennovel` `PATCH` 集成测试验证配置加载与 JSONC 删键行为不变。
- **[风险] `ConfigV1` 中个别 schema 也被其他非 HTTP 模块以 `toCodecJson` 编码复用，意外改变其输出格式** → 缓解：`optionalCompat` 与仓库 `optional` 的普通编码本就省略 `undefined`，其 `toCodecJson` encode 省略 `undefined` 与「期望干净 JSON」方向一致；`ConfigV1` 是配置模型，`JSON.stringify` 落盘本来就省略 `undefined`，不产生脏数据。
- **[风险] 仓库 `optional` 普通 decode 拒绝内存对象自有 `{ x: undefined }` 键引发非 JSON 路径回归** → 缓解：Context 已逐点列出并核实全部已知普通 decode/`Schema.is` 输入均来自 `JSON.parse`（Drizzle `text({mode:"json"})` 或同步传输 JSON），不含自有 `undefined` 值；实现期额外运行 `projector`、`store`、`history`、`revert`、`v1-migration`、`event` 聚焦测试与受影响包全量测试兜底。
- **[风险] 端点级守卫测试采样假阴性或超时/冗余** → 缓解：采用实测 100% 采样的确定性 wire 自举算法（1,117/1,117 codec，`unsampled=0`；参数：数组元素候选 `48`、对象变体上限 `64`、类型样本上限 `256`、深度 `0..10`、联合臂轮询交错），按 `HttpApiGroup` 拆成 63 个独立 group 泄漏 `test()`（外加非空转、两组采样率与请求 `null` 兼容共 65 个 `test()`，单测试仅毫秒级、整文件实测约 6 秒含导入），唯一守卫测试文件 `httpapi-optional-wire.test.ts` 引用单一共享辅助模块 `test/lib/wire-optional-check.ts` 且落在 CI `opennovel#test` 内；同时在 `schema`/`protocol` 层叠加直接 `Schema.toCodecJson` 定点测试双保险，并已在实现第 1 组先在未修复代码上运行守卫自证变红（`41 pass / 24 fail`）列出全部基线泄漏字段。
- **[风险] `bun ./script/generate.ts` 在 Windows 本地生成大量无关格式化差异或触碰预存文件** → 缓解：生成前记录相关目录 `git status`；生成后逐一核对 `git diff` 文本内容；只精确 `git add` 属于本变更预期生成/修改的路径，绝不使用 `git add -A` 或 `git add .`，不触碰预存的符号链接 `T`、`packages/console/app/public/email`、`.claude/settings.local.json` 等无关项。

## Migration Plan

1. 无数据库结构迁移、无持久化格式迁移；本地 `novel.db`、`session.db`、配置文件与原文存档格式均保持兼容。
2. 部署顺序（单仓同版本发布）：Schema/Protocol/Core/legacy 响应 schema 与客户端 `packages/client` 生成类型在同一功能分支内完成并一起发布。桌面应用内 sidecar 与 Web UI 同版本打包，重启应用即同时生效。
3. 跨版本短期窗口：若 Web/桌面 UI 先于 sidecar 更新，`loadDirectorySessions` 的 `?? undefined` 已兼容旧 sidecar 的 `next: null`；其余 `app` 对响应字段的读取若涉及 `null` 一并按 `?? undefined`/真值安全处理。非 Effect `JSON.parse` 客户端收到「省略键」时字段值为 `undefined`，与既有可选属性访问完全兼容。`generated-effect`/`sdk-next` 与服务端同版本配套使用。
4. 回滚策略：直接回滚本变更的代码与生成物提交即可恢复原生 `Schema.optional` 声明与旧类型；因为未改变任何持久化编码格式（普通编码与存储解码前后一致），回滚代码不需要任何数据修复或回滚脚本。
