# Proposal

## Why

正式版长队列（尤其是数百章的 AI 拆章）会在执行中途非预期停止，需要用户反复手动恢复。对本机正式版会话与数据库的只读排查（《堕落天使之绿》拆至 43/143 章暂停）确认了三层叠加根因：

1. **自动压缩水位严重低估中文 token**：自动压缩阈值判定仍使用 `JSON 字符数 / 4` 估算，未与客户端水位共享「实测 usage 锚点 + CJK 保守估算」。该会话暂停前系统估算约 221,707 tokens（低于 256K 窗口减去 20K 预留的 236,000 触发线，故未压缩），而 provider 实测上下文已达 **404,096 tokens**，模型在超长上下文下产生「上下文耗尽」判断并主动调用 `workrun(action="pause")` 挂起队列。
2. **队列工具与注入携带全量单元清单，放大上下文膨胀**：`workrun` 每次调用向模型返回全部单元明细（144 单元单次约 1.27 万字符，13 章累计约 53 万字符）；上下文 epoch 每次更新也写入全量状态串（`done / done / ...`）。
3. **停机阀门语义偏差与原因不可见**：单元完成仅重置无进展计数、不重置续跑计数，长书累计 100 次纯文本续跑即被强制挂起（规格原意为「连续守卫续跑次数」）；续跑超限、无进展熔断与 provider 失败时，队列要么静默挂起、要么停在 `active` 假死，均不向用户说明停机原因。

既有主规格 `session-context-compaction` 已要求「客户端与自动压缩共享同一水位」「中文等非 ASCII 内容 MUST NOT 继续把每 4 字符 1 token 作为唯一估算依据」，本变更补齐该契约在自动压缩链路的落地，并收敛长队列停机行为。

## What Changes

- **自动压缩与统一水位对齐**：自动压缩触发判定、后台候选计划水位、摘要 prompt 超窗预检与溢出缩减阶梯，统一采用「同 agent/模型/变体实测 usage 锚点 + 锚点后 CJK 保守增量估算」，并保留原字符估算作为上界兜底（宁早勿晚）；摘要 head 超窗时先按目标预算预缩减，而非直接放弃压缩。
- **队列模型输出与上下文注入瘦身**：`workrun` 工具返回给模型的文本改为紧凑摘要（目标、状态、进度笔记、各状态计数、当前进行中单元、下一待处理单元、受阻单元明细及截断提示）；活动队列 baseline 与进度更新注入同步改为计数摘要。工具的 `Output` Schema、`structured` 结构化结果（供 `code_mode` 与程序消费）、数据库表结构与 HTTP 协议保持不变。
- **消除「上下文焦虑」误停机**：在活动队列注入、工具描述与 AI 拆章编排指令中明确：上下文压缩与步数到限属系统正常续跑机制，游标与进度已持久化，MUST NOT 以上下文/token/步数接近上限为由主动挂起队列或停机等待用户；仅在确需用户在互斥方案间决策或存在不可绕开的外部阻塞时才允许主动挂起。
- **修正守卫阀门与停机可解释性**：单元完成/跳过时同步重置连续续跑计数；续跑超限与无进展熔断触发挂起时写入明确 `progress_note`；回合以 provider 失败结算时，若会话仍有活动队列，则安全转为 `paused` 并记录失败原因，杜绝停在 `active` 无人推进的假死状态。

## Non-Goals

- 不实现 provider 断流后的自动重试或自动续跑（避免重放工具副作用，留待独立变更设计）。
- 不改变进程重启后「对账转挂起、用户显式恢复」的安全默认，不新增重启自动开工开关。
- 不修改 `Run` / `WorkRun` 数据库表结构、公共 Protocol/HTTP 契约或前端面板组件，不迁移历史会话与历史工具输出。
- 不修改 i18n locale 文件。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `session-context-compaction`: 自动压缩决策与摘要缩减接入统一实测/CJK 保守水位，head 超窗预缩减。
- `agent-work-continuation`: 队列模型输出与注入摘要化、禁止上下文/步数焦虑挂起、连续续跑计数按单元推进重置、守卫与 provider 失败挂起原因可解释。
- `narrative-split`: AI 拆章编排明确长队列跨压缩续跑纪律，禁止以上下文/步数上限为由挂起队列。

## Dependencies

- 无前置未归档变更；基于当前 `main`（含 `ai-split-draft-protocol` 与 `structured-writing-tool-inputs`）实施。
- 复用既有 `SessionWatermark` 纯计算与 `SessionContextEpoch` 快照机制，不改动前序拆章草稿与结构化工具输入契约。

## Impact

- `packages/core`: 上下文压缩与水位计算、自动压缩 runner 接线、`workrun` 工具模型输出、活动队列上下文注入、WorkRun 守卫计数与 provider 失败挂起，及相关单测/集成测试。
- `packages/plugin`: director 的 AI 拆章编排提示词与对应提示词断言测试。
- `packages/schema`、`packages/protocol`、`packages/server`、`packages/client`、`packages/app`: 无公共契约或 UI 变更，无需重新生成 SDK。
- 本地数据兼容性：不新增/修改表或列；既有 `compaction` 与 `system` 历史消息、活动/挂起队列原样保留，升级后新回合自动按新水位与摘要格式运行。