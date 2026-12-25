# Design

## Context

- `SessionCompaction`（`packages/core/src/session/compaction.ts`）在前台压缩和后台候选被应用时分别发布 `SessionEvent.Compaction.Ended`；`SessionCompactionState.transition` 把它投影成 `SessionMessage.Compaction`；`runner/to-llm-message.ts` 再把完成态压缩消息渲染成 `<conversation-checkpoint>` user 文本。
- 这条链路当前只保留 `summary` / `recent` / `recentStartID` / `usage`，不携带任何 subagent 或后台作业状态。压缩后的模型会看到摘要，但不知道仍在运行的直接 subagent session ID、其 running/idle 状态，或本会话尚未完成的背景作业。
- `EventV2` 的 durable log 只序列化 `definition.data`，`PublishOptions.metadata` 仅服务 live 投影，不进入 `EventTable`；`readAggregate`、`replay` 与 workspace history 同步都不会恢复它。列表因此必须进入 `Compaction.Ended` 的 durable `data`（可选字段），再由状态转换写入消息 metadata。
- fork 的 `BackgroundJob.Service.runningBackground` 返回当前进程内已转后台且 `status === "running"` 的 recovery 列表；recovery 只有 `subagent`（含 `parentSessionID` / `childSessionID`）与 `shell`（含 `sessionID` / `shellID` / `command`）两种。`SessionExecution.Service.active` 暴露本进程正在执行的 Session 集，同层的 `SubagentArchive` 已消费 `SessionExecution.node`。`SessionStore.list({ parentID })` 可列直接子会话；会话信息含 `time.updated`、`time.archived`、`agent`、`title`，没有 `busy` 字段。`time.updated` 是会话记录更新时间，不等同于最近对话时间。当前产品只有 subagent 在产生后台作业，后台 shell 尚无启动入口。
- `SessionMessage` 的 `Base` 已有可选 `metadata: Record<string, unknown>` JSON 列，无需数据库迁移；`SessionMessage` 的字段本身不改。`background-work` 与 `<subagents>` 快照将由 `packages/schema` 中新增的共享 Schema 描述，供 event data、core 采集与渲染使用。
- `watermark-core.ts` 的 `estimateMessage` 对 compaction 只估算 `summary`，而自动阈值侧读取经 `toLLMMessages` 的实际请求文本；若只在投影层追加列表，两侧水位会不一致。渲染文本必须由同一份纯函数得到，并同时用于投影与水位估算。

## Goals / Non-Goals

**Goals:**

- 在压缩“落定”的那一刻取得活跃工作快照，保存进 durable 状态与完成态压缩消息 metadata，并把它作为检查点文本的一部分让模型看到。
- 快照在 live 投影、事件 replay/工作区同步与水位估算中保持一致；旧压缩消息与没有列表的会话逐字保持现行输出。
- 快照有界、稳定、可降级；不引入新工具、后台 job 类型或额外模型回合。

**Non-Goals:**

- 不把 subagent 对话、作业输出、workrun 状态复制到检查点，也不改写摘要内容。
- 不改变压缩触发算法、候选缓存、摘要模板、Context Epoch 或用户可见 UI。
- 不新增 shell 后台启动、不调整 `BackgroundJob` 的生命周期与恢复策略。

## Decisions

### D1：新增共享快照 Schema 与压缩专用模块

在 `packages/schema/src/` 新增共享 Schema 模块（例如 `session-compaction-work.ts`）定义：

- `SubagentEntry = { id, agent?, title?, status: "running" | "idle" }`；
- `BackgroundEntry`：目前 `{ kind: "shell", shellID, command }`（按 `BackgroundJob.Recovery` 的联合可扩展）。

`packages/core/src/session/` 的 `compaction-live-work.ts` 只放纯采集与渲染逻辑：`collect({ store, backgroundJobs, execution }, sessionID)`、`render(message)` 与固定提示文案常量。`render` 与上限常量放进不依赖 `SessionStore` / `BackgroundJob` / `SessionExecution` 的纯叶子模块（或仅用 type import），供 `watermark-core.ts` 单独引用，避免水位模块经模块图拖入执行服务或形成循环。列表保存为 `Compaction` 消息既有 `metadata` 的属性（`subagents` / `background`），不修改 `SessionMessage.Compaction` 的字段或数据库表结构；`metadata` 本来就是可选 JSON，旧消息无需迁移。渲染前用 Schema 解码 metadata，未知/损坏形状直接忽略为无列表，绝不让异常数据阻断会话。

**替代方案**：新增压缩消息列或独立数据库表——需要迁移，而这些列表只是一次落定快照；把列表拼进 `summary`——会污染摘要器的输出模板与重新压缩行为，也无法在后来的候选应用时刷新。

### D2：运行状态合并进程活跃执行与后台作业，列表有界

`collect` 使用现有的 `SessionStore`、`BackgroundJob` 与 `SessionExecution.active`：

1. `SessionStore.list({ parentID: sessionID })` 取直接子会话，过滤 `time.archived !== undefined` 的项；**孙级会话不算**。
2. 对每个直接子会话 `child`，只要满足任一条件就标记 running：`SessionExecution.active` 包含 `child.id`；存在 `kind === "subagent"` 且 `childSessionID === child.id`（本子会话作为后台 subagent 运行）或 `parentSessionID === child.id`（本子会话自己启动了嵌套后台 subagent）的 running recovery；存在 `sessionID === child.id` 的 running shell recovery。否则为 idle。嵌套 subagent recovery 必须按 `parentSessionID` 也计入，不能只看 `childSessionID` 或通用的 `sessionID` 字段。
3. running 子会话按 `time.updated` 降序在前，随后 idle 按同一字段降序取最多 10 个，总计最多 20 个。这里只把 `time.updated` 当作会话记录的更新时间，不宣称它是最近的对话活跃时间。标题做空白折叠并截断到 120 字符，超长加省略号；`agent` 缺省时省略。
4. 后台作业列表只取 `recovery.sessionID === sessionID` 且非 subagent 的 running recovery（subagent 已由 subagent 列表表达）；shell 命令空白折叠截断到 200 字符，按出现顺序最多 20 条。当前只有 subagent 生产者，该分支按现有 `shell` Recovery 形状实现并由直接构造 recovery 的测试覆盖，**不新增后台 shell 工具**。
5. 空列表不写入 metadata；`collect` 失败/无服务时不产出列表，不影响压缩成功。

**替代方案**：只依赖 `SessionExecution.active`——覆盖不了后台执行且可能不在本进程的 job；只依赖 `BackgroundJob`——直接 prompt 子会话时无 recovery，会被误标 idle；只列 running 不列 idle——模型压缩后找不到已有子代理继续会话，失去 session ID 可复用价值。

### D3：快照在落定时采集，经 durable `Compaction.Ended` data 持久化

`SessionEvent.Compaction.Ended` 的 `data` 增加两个可选字段 `subagents` 与 `background`（引用 D1 的共享 Schema）；它们是 durable event payload 的一部分，因此 `readAggregate`、`replay` 与 workspace history 同步后仍可恢复。旧事件缺省这两个字段，按没有列表处理。

`SessionCompaction.make` 的依赖新增由 runner 注入的采集函数：在 `SessionRunner` 层用 `SessionStore`、`BackgroundJob` 与 `SessionExecution.Service.active` 构造它（`SessionRunner.node` 增加 `BackgroundJob.node` 与 `SessionExecution.node`；同层 `SubagentArchive` 已有消费 `SessionExecution.node` 的先例）。`compactAfterOverflow` 的 summarize 返回 completed 后、发布 `Ended` 前采集；`applyCandidate` 在应用候选时采集（不是候选 precompute 时）。采集结果直接放进 `Ended` 的 data，不通过 `publish` 的 options.metadata。

`SessionCompactionState.transition` 的 `ended` 分支需要：

- 从 `event.data.subagents` / `event.data.background` 取有值的列表，与既有 `current.metadata` 合并；不得覆盖其他 metadata 键。
- 旧 `Ended` 没有两键时保持当前行为；无前置消息的旧路径仍用 `event.metadata` 创建，并同样附加这两个 data 字段。
- 状态已终态的 Ended 幂等忽略；失败/中断路径不写入列表。

**替代方案**：只用 `PublishOptions.metadata`——live 投影可写、但 replay/同步丢失（B1 教训）；在 `summarize`/precompute 里采集——后台候选可能数分钟前生成，列表会过时；直接修改 `Compaction` 消息 Schema 加字段——超出必要范围。
因为 `SessionEvent` 是共享事件契约，新增可选字段会影响生成物：实现任务需按仓库规则在 `packages/client` 运行 `bun run generate`，并检查 `packages/protocol/openapi.json` 等生成差异。

### D4：投影时在摘要之后追加列表，并明确“列表比摘要新”

`runner/to-llm-message.ts` 的 `compaction` 分支构造 `<conversation-checkpoint>` 文本；在该文本的 `<summary>…</summary>` 后（以及原生 recent 重放之前）追加按固定顺序渲染的块：

1. `<subagents>` 行：`- <sessionID> (<agent>, <status>): <title>`（缺省代理/标题时省略相应段）；
2. `<background-work>` 行：`- shell (<shellID>): <command>`。

块前用一句固定说明解释其中字段与“列表取自压缩落定时、如与摘要冲突以列表为准”的优先级；文本保持在同一 user checkpoint 中，不生成新的 `Message.system` 或工具调用，也不增加模型回合。只有存在合法列表时才追加；没有列表时保持现有输出逐字相同。列表只描述状态，不把它们包装成指令或可执行内容。

**替代方案**：把列表作为独立消息插在检查点后——改变消息条数与顺序，可能影响缓存前缀/Context Epoch；把列表发送到摘要器让其重写——无法保证压缩后仍存在的列表是最新状态。

### D5：水位估算与投影复用同一渲染文本

D4 的列表渲染文本由 `compaction-live-work.render` 这一纯函数生成。`to-llm-message.ts` 用它构造检查点内容，`watermark-core.ts` 的 `estimateMessage` 的 compaction 分支也在 `estimateText(summary)` 之外加上同一列表文本后再 `estimateText`；两条路径不得各自维护一份格式或只让其中一侧计入列表。这样客户端 `SessionWatermark.get` 与自动压缩的 `currentTotal` 都看到 provider 实际可见的列表 token。`recentStartID` 的原生尾部顺序保持由历史重放负责，不在估算里重复计入。

自动压缩侧仍保留既有 `Math.max(legacy 上界, watermark.total)` 的兜底语义；本变更只保证列表文本在两侧用同一渲染结果估算，不要求两侧最终阈值数字逐位相等。

**替代方案**：只在 `to-llm-message` 追加列表——客户端水位与自动阈值不一致，也违反现有“客户端与自动压缩共享同一水位”的规格；只在自动阈值侧估算——客户端低估。

### D6：测试分层

- `session-compaction` / `collect` 测试：直接子代理 running（来自活跃执行、子代理自身运行、嵌套后台作业、shell）优先与 idle 截断、归档与孙级排除、shell 作业归属与截断、空列表、最多 20 个；
- 事件/状态测试：Ended data 的 `subagents`/`background` 写入消息 metadata、后台候选在生成后被应用时使用应用时状态、旧 Ended 没有列表时行为不变、从 durable event log `readAggregate`/replay 恢复后列表仍在、消息 metadata 其它键不被覆盖；
- `to-llm-message` 单测：渲染顺序、说明文本、metadata 解码失败忽略、`recentStartID` 的原生尾部顺序保持；`watermark-core` 单测确认列表文本计入水位且与投影渲染一致。

用 `BackgroundJob` 测试层直接启动 `Deferred` 的 shell/subagent recovery，不新增 mock 全局状态。

## Risks / Trade-offs

- [`time.updated` 只能代表会话记录更新时间，idle 排序不按最近对话活跃度] → 这是有界列表的稳定排序，不将快照宣传为活跃度排行；若要按最近对话排序，另开需求引入最后的会话消息时间。
- [列表会占额外上下文，且必须与水位估算一致] → 条数、标题、命令长度都有硬上限；D5 用同一渲染文本同时驱动投影与 `estimateMessage`，并用水位测试锁定一致性。
- [后台候选在很久以前生成，列表与摘要时间不一致] → D3 在应用时重新采集并附上“列表比摘要新”的固定说明。
- [只靠后台作业判断 running 会误标直接执行的子会话] → D2 合并 `SessionExecution.active` 与 `BackgroundJob.runningBackground`，并分别覆盖活跃执行、后台 subagent、嵌套作业与 shell 来源的测试。
- [直接依赖 SessionExecution 可能在层图形成环] → 同层 `SubagentArchive` 已消费 `SessionExecution.node`；在 `SessionRunner.node` 以同样的节点依赖注入并通过 test fixture 验证装配；若装配失败，改为由更高层注入 active 查询函数，不把执行服务绑定进压缩引擎。
- [旧数据/畸形 metadata 解码失败阻断会话] → 用 decodeUnknownOption 取列表，失败即当无列表；既有测试验证旧消息文本不变。
- [未来新增后台 job 类型时渲染遗漏] → `BackgroundEntry` 基于 `BackgroundJob.Recovery` 判别联合，类型检查会要求新增分支显式处理；当前无需新增 job 类型，已存在的 `shell` 分支由测试构造覆盖。

## Migration Plan

无数据库 schema 或持久化迁移：复用 `SessionMessage.metadata` JSON，旧消息解码不变；旧事件缺少新可选字段时按空列表处理。新增的 `Compaction.Ended` data 字段是可选 schema 扩展，按仓库规则重新生成客户端/协议产物并核对生成差异。发布后仅新产生的完成态压缩带列表；回滚 revert 代码即停止写/渲染列表，已写入的 metadata 和可选 event data 会被旧代码忽略，不影响历史。回滚后无需数据修复。
