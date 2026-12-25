# Design

## Context

- `packages/core/src/session/runner/to-llm-message.ts` 把会话的 `system` 消息降为 LLM `Message.system(...)`；这类消息在会话中段由 Context Source 更新产生。
- `packages/llm/src/protocols/openai-chat.ts` 的 `lowerMessages` 把 `request.system` 拼成开头的 system 消息，随后对每条 `role === "system"` 的消息调用 `ProviderShared.wrappedSystemUpdate("OpenAI Chat", message)`（`<system-update>…</system-update>`），再粘贴到上一条 user 消息或新推一条 user 消息。若被粘贴的 user 已在上一轮请求中发送（例如上一轮以 user 结尾后又产生系统更新、连续更新或没有 assistant 输出的边界），该 user 内容会变化并破坏前缀缓存；而典型 `[新 user, system]` 边界的 user 是本轮新加的，不会改写上一轮前缀，所以不能宣称“每次更新都改写”。
- `openai-compatible-chat.ts` 复用 `OpenAIChat.protocol`；`openai.ts`、`azure.ts`、`github-copilot.ts` 的 Chat 变体与 `openrouter.ts` 也复用 `OpenAIChat.route`/协议请求构造，检查放在协议层会同时影响这些路由。
- `ModelV2.Info.capabilities` 目前只有 `tools` / `input` / `output`。它在公开契约中并通过生成物被使用：`packages/client/src/generated`、legacy SDK `packages/sdk/js/src/v2/gen/types.gen.ts`、`packages/sdk/openapi.json`、docs OpenAPI 副本；`plugin/models-dev.ts` 甚至直接从 legacy SDK 类型导入 `ModelV2Info`。
- LLM 层的 `Model.compatibility` 目前只有 `toolSchema`，而 `SessionRunnerModel.fromCatalogModel` 的三个分支现在只调用 `.model({ id })`，**从未**传 `compatibility`；这是本变更必须补的新接线，不是既有通路。`@ai-sdk/openai` 在 fork 映射到 `OpenAIResponses.route`，不走 Chat protocol；`@ai-sdk/openai-compatible` 才走 `OpenAIChat.protocol`。
- 当前 models.dev 快照没有 `systemUpdates` 字段；`config/plugin/provider.ts` 覆盖能力时又用 `{ tools, input, output }` 整个重建 `model.capabilities`，会丢掉额外字段。因此本 change 的启用来源是显式模型配置（`capabilities.systemUpdates: true`），**不预设任何模型为 true**；未来目录数据源提供该字段时可再映射，真实模型启用清单是 follow-up。
- `ProviderShared.systemUpdateText` 负责校验中段 system 内容只含文本；`wrappedSystemUpdate` 在其上用 XML 转义包成文本。新的原生分支必须复用它做纯文本校验，而不是直接 `joinText` 跳过校验。

## Goals / Non-Goals

**Goals:**

- 只有模型能力声明 `systemUpdates: true` 的模型才把中段 system 消息作为独立 `role: "system"` 消息发出。
- 对支持模型，不破坏工具调用与工具结果的相邻结构、不丢弃结果不齐时的更新、不让新增系统更新改写此前的消息。
- 未声明能力的模型、未启用该能力的请求、其他 protocol 与既有历史行为保持逐字节不变。
- 本次只落能力开关与协议支持；默认无模型启用，不伪造 models.dev 数据。

**Non-Goals:**

- 不改变 Anthropic / Bedrock 的 `Message.system` 原生处理或包装文本；不改变 OpenAI Responses 的 system/instructions 语义。
- 不按模型名或 provider 名硬编码启用名单；不替用户自动启用模型。
- 不改 prompt cache 策略、缓存 TTL、计费、Context Epoch 或持久化格式；不移植 #71264 的 SSE 快路径与 TUI 遥测。
- 不修改 `packages/opennovel/script/api.json` 或伪造未来源的 models.dev 字段。

## Decisions

### D1：能力放在 `Model.Capabilities`，经新接的 `ModelCompatibility` 到 protocol

`packages/schema/src/model.ts` 的 `Model.Capabilities` 增加可选 `systemUpdates: boolean`；`packages/llm/src/schema/options.ts` 的 `ModelCompatibility` 增加同名可选字段。`SessionRunnerModel.fromCatalogModel` 在三个构造分支（`@ai-sdk/openai`、`@ai-sdk/anthropic`、`@ai-sdk/openai-compatible`）都把目录 capability 填入 LLM `Model.compatibility`，同时不丢未来可能存在的其他 compatibility 字段；capability 未声明且没有其他字段时保持 `compatibility` 为 undefined，不制造空对象改变既有 Model 形状。只有 `openai-chat.ts` 的协议读 `systemUpdates`（`@ai-sdk/openai` 走 Responses 时自然不受影响）。注意现有配置模型的 `capabilities` 仍需同时提供必填的 `tools` / `input` / `output`；不改 schema 的必填约束。

`ConfigProviderPlugin` 的模型能力覆盖必须保留 `systemUpdates`：构造 capabilities 时先展开既有值，再覆盖 config 的 `tools` / `input` / `output`；config 显式给出 `systemUpdates` 时按它覆盖，否则继承当前值，不能因为改其它能力而清掉它。`models-dev.ts` 的模型映射保持现状（没有该字段）；本 change 不打开任何模型，用户通过现有模型配置显式声明 `capabilities.systemUpdates: true` 启用，真实模型验收与默认启用另列 follow-up。

**替代方案**：在协议层按 provider/模型名判断——会重复难维护名单且无法让配置接管；只接 models.dev 字段——当前快照没有该字段，会永远为 false，形成假绿；直接让配置整块替换 capabilities——会丢掉目录能力（M6 的坑）。
公开契约变化是确定的：`Model.Capabilities` 在 `packages/client`、`packages/sdk/js`、`packages/sdk/openapi.json` 与 docs OpenAPI 中已有副本；实现必须按仓库规则重新生成并提交生成物，不能只靠手改。

### D2：支持模型用独立 system 消息，其他模型逐字节保持旧包装

`lowerMessages` 保留开头 `request.system` 的聚合 system 消息。循环遇到 `role === "system"` 时先 `ProviderShared.systemUpdateText("OpenAI Chat", message)` 校验内容只含文本（非文本仍按现有错误失败）；随后：

- capability 为 true：把纯文本 part 用 `joinText` 组成独立 `{ role: "system", content }` 消息，保持原顺序；不应用 `<system-update>` 包装，也不做 XML 转义（文本按原样发出）；
- capability 不为 true：走原来的 `wrappedSystemUpdate` user 内容降级，路径、文本与消息形态不变。

实现时保留现有 `pendingImages` 的 flush 与图片合并顺序，不能把图片挂到错误的 user/tool 交换，也不能把新的 system 文本拼回上一条 user。`pendingImages` 的 flush 推迟到支持模型的 system 消息真正要发出之前（无论它是立即发出还是从 D3 队列刷出）：`assistant(A,B) → toolA(含图片) → S → toolB` 必须先输出 tool A、tool B，再输出 `user(image)`，最后才是独立 system 消息；不能在 tool A 与 tool B 之间提前 flush 图片。

**替代方案**：所有 OpenAI 兼容服务都直接发中段 system——部分服务拒绝该角色；对所有模型都延后工具边界——会改变 capability=false 的既有请求（B/M1 的冲突），所以延后仅用于支持模型。

### D3：支持模型的工具边界队列与确定性的刷出规则

遍历 `request.messages` 时，对支持模型记录当前 assistant 消息里尚未被 tool 结果结算的 tool call（按 tool call ID 或等价配对）。如果 `system` 出现时仍有待结算调用，把它的文本按到达顺序放入本地 FIFO 队列，不立即输出。之后：

1. 每收到一条该组的 tool 结果就减少待结算集；当最后一个待结算调用被结算后，立即按顺序发出队列中的 system 消息，再继续后面的消息；
2. 若下一个消息是既非该组 tool 结果也非 system 的消息（例如 user/assistant），或遍历结束仍没有结算完，则先按顺序发出队列中的 system 消息，再处理下一个消息 / 结束；
3. 只要仍有待结算调用，连续的 system 消息就只入队、不触发上面的提前刷出（下一个消息仍是 system 时不进入规则 2）；因此 `assistant(calls A,B) → S1 → S2 → tool A → tool B` 与 `assistant(calls A,B) → S1 → tool A → S2 → tool B` 都让 S1、S2 在 tool B 之后按 FIFO 发出；
4. 队列永远不因结果缺失而丢弃；队列项都只转换成独立 system 消息（支持模型）；不支持模型完全不经过该队列。

这样完整序列 `assistant(tool_calls) → system → tool result → user` 最终为 `assistant → tool result → system → user`；不完整序列 `assistant → system → user` 则为 `assistant → system → user`，不会丢更新也不会把 system 插进 tool calls 与匹配结果之间。

**替代方案**：不定义结果缺失时的刷出——会静默吞掉更新；等下一轮再发——会改变既有消息顺序并无谓增加延迟。

### D4：验证矩阵、文档与生成物

- 协议测试（`openai-chat.test.ts` / `openai-compatible-chat.test.ts`）：支持/未声明/false 三态；上一轮以 user 结尾后新增 system 更新时对该 user 之前（含该 user）的序列化 JSON 前缀不变；system 插入工具 calls 与结果之间（含结果不齐/多 tool calls/多个更新/连续 system 更新、夹在两条结果之间的 system 更新）的完整消息序列；tool 结果带图片后接 system 时的 `tool → user(image) → system` 顺序；非文本 system part 仍失败；不支持模型走旧包装且和现行输出字节相同。前缀比较对 `JSON.stringify(body.messages.slice(...))` 做，不依赖 `prepare` 后对象的引用。
- Core 集成测试用 `@ai-sdk/openai-compatible`（带 api.url）的目录模型，通过已导出的 `SessionRunnerModel.fromCatalogModel` / runner resolve 路径设置 `capabilities.systemUpdates: true`，断言实际 prepared Chat body 有独立 system 消息；`@ai-sdk/openai` 走 Responses，保持不变。同时测试 config 覆盖 tools/input/output 后 systemUpdates 仍保留。
- 更新仍写着只支持 Anthropic 原生 system 的文档：`packages/llm/AGENTS.md` 的 Chronological System Updates 小节与 `specs/v2/schema-changelog.md` 的相关说明；保持代码与文档一致。
- 公开能力 schema 变化后从 `packages/client` 运行 `bun run generate` + `check:generated`，并按仓库约定重新生成 legacy JS SDK（`packages/sdk/js/script/build.ts`）与 OpenAPI 副本；对生成文件做 diff 核对并随实现提交，不手改生成物。

## Risks / Trade-offs

- [支持的模型列表目前只能由用户配置声明，默认没有任何模型获益] → 本 change 明确定位为 opt-in 管道；proposal 不宣称已默认启用；后续在真实模型验证后补目录数据或 capability overlay。
- [能力字段会改变公开 schema 与生成物] → 列出 client / legacy SDK / OpenAPI 全套再生成步骤并核对生成差异，不能用“可能受影响”含糊带过。
- [旧包装与新的独立 system 消息文本/消息数不同，可能改变实际 provider usage] → 现有 `watermark-core` 与 legacy 阈值估算都基于 Session 消息、不会因本次 lowering 改变；只在显式 opt-in 的模型启用，不修改旧模型路径。
- [工具边界队列遇到结果缺失可能丢更新] → 明确在下一个既非 tool 结果也非 system 的消息前或遍历结束刷出；补 partial/unmatched tool-call 测试。
- [不支持模型的行为被意外改变] → 延后队列只在 capability=true 启用；为 false/unset 增加基准序列对比测试。
- [配置覆盖或目录映射清掉 capability] → config 的 capabilities 构造采用展开保留语义并加回归测试；不依赖当前不存在的 models.dev 字段。
- [文档仍宣称只有 Anthropic 支持中段原生 system] → 把 `packages/llm/AGENTS.md` 与 `specs/v2/schema-changelog.md` 的更新列进任务。

## Migration Plan

无数据库/持久化迁移与历史消息改写。默认 capability 为 false，所有现有模型请求路径逐字节不变；用户显式配置 `systemUpdates: true` 后仅该模型使用新编码。回滚 revert 代码与生成物即可恢复旧行为，无需数据修复。若目录数据源未来提供该能力，再在其映射处补可选字段读取并对真实模型验证；本 change 只交付可验证的 opt-in 管网。
