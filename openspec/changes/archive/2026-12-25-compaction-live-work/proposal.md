# Proposal

## Why

压缩完成后，openNovel 用摘要与最近原文替换可见历史，但当前检查点不记录仍在运行的后台子代理或其他后台作业。长篇写作与逐章审查会同时使用 `workrun`、多个写作 subagent 和后台任务；压缩后模型看不到这些子会话的 session ID、状态与仍在运行的作业，可能重复派发已经存在的工作，或把未完成的工作当成已完成。上游 #65136 把活跃 subagent 与后台作业写入压缩检查点，#75467 将其设为默认行为。

## What Changes

- 压缩完成时（前台压缩与应用后的后台候选）快照当时的活跃工作：本会话直接、未归档的 subagent 会话（session ID、agent、标题、running/idle 状态），以及本会话中仍在运行的非 subagent 后台作业。
- 列表有界：subagent 最多 20 个（running 优先，idle 最多 10 个按会话记录更新时间取最近），后台作业最多 20 个；后台 shell 命令截断到 200 字符、标题截断到 120 字符。
- 快照通过完成压缩事件的可选 durable 负载持久化并写入压缩消息 metadata，再在 provider 看到的检查点文本里追加在摘要之后；摘要与列表不一致时以列表为准。同一列表文本计入上下文水位。旧检查点没有列表时保持现有输出不变。
- 后台候选被应用时使用落定当时的快照，不沿用候选生成时的旧列表。
- 不引入上游 `compaction_jobs` 实验 flag；直接成为默认行为。

**非目标**：

- 不新增后台 shell 作业类型或改变现有 subagent 的启动、恢复与通知生命周期。
- 不把后台作业完整输出、subagent 对话正文或 workrun 队列复制进检查点。
- 不改压缩摘要模板、压缩阈值或其他 Context Epoch 行为；不增加额外模型回合。
- 不新增 UI；不改数据库表结构。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `session-context-compaction`: 压缩检查点记录并在 provider 上下文中呈现活跃 subagent 与后台作业快照。

## Impact

- 受影响包：`packages/schema`（`Compaction.Ended` 的可选 durable 字段与共享快照 Schema）、`packages/core`（compaction 完成路径、消息 metadata 与状态转换、provider 消息投影、水位估算、job/subagent 采集及测试）、`packages/client` 与 `packages/protocol`（生成的事件契约/OpenAPI 产物）。
- 共享事件契约新增可选字段，需按仓库规则在 `packages/client` 重新生成并核对生成物；无数据库表迁移（复用既有可选的压缩消息 metadata JSON）。
- 兼容性：旧压缩消息与旧压缩事件没有列表字段时零变化；新列表是可选数据，不参与摘要或结构校验。旧客户端忽略额外字段。
- 上游来源：`c9afad62068201f61c4d12ddac5cedbfe7e33808`（#65136）、`fc932c8cc17b4fe9120c5d5fa2b24de9ec6b6f06`（#75467）。
