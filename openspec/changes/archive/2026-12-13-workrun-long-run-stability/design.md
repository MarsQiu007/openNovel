# Design

## Context

本机正式版《堕落天使之绿》AI 拆章会话（`ses_d97a9dd29ffeVXr2qEcNkL3b7e`）提供了完整的故障样本：

- 会话在 seq 2216 完成一次自动压缩后，仅再执行 13 章（seq 2216 → 3080），`toLLMMessages` 投影请求体即达 886,828 字符；其中 `workrun` 工具返回（单次约 12.7K 字符的全量 144 单元 JSON）累计约 53 万字符，epoch `system` 进度消息累计约 5.9 万字符。
- seq 3073/3080 的 provider 实测用量为 `input + cache.read ≈ 404,096 tokens`；而 `compaction.ts` 的 `thresholdExceeded` 以 `JSON.stringify(request).length / 4` 估算仅约 221,707 tokens，低于 `256,000 - 20,000 = 236,000` 触发线，导致自动压缩未触发。
- 模型在 seq 3080 以「Context is nearly exhausted... I physically can't continue much further」为由主动调用 `workrun(action="pause")`。

代码现状核查：

- `packages/core/src/session/watermark.ts` 已实现正确的 `estimateText`（非 ASCII 按 1 token/字，ASCII 按 0.25 token/字）、`findAnchor`（同 agent/provider/model/variant 的最近带 usage 且无错误 assistant）与 `compute`（实测值 + 锚点后增量；无锚点时全量保守估算 + baseline）。但 `watermark.ts` 反向依赖 `compaction.ts`（`SessionCompaction.settings` 与 `resolveBuffer`），`compaction.ts` 未使用它。
- `ToolOutput.toResultValue`（`packages/llm/src/schema/messages.ts:114`）在 `toModelOutput` 返回单个文本时只向 provider 发送该文本；`code_mode`（`packages/core/src/tool/codemode.ts:116`）消费的是 `settlement.output.structured`。
- `packages/core/src/tool/workrun.ts` 的 `toModelOutput` 直接 `JSON.stringify(run)`，携带全部 `items`。
- `packages/core/src/session/work-run.ts` 的 `transitionItem` 仅重置 `no_progress_count`；`guardDecide` 的 `continuationLimit` / `noProgressLimit` 分支只改 `status` 不写 `progress_note`；`runner/llm.ts` 在 `publisher.hasProviderError()` 时跳过守卫，队列滞留 `active`。

## Goals / Non-Goals

见 `proposal.md`。核心目标：让自动压缩在中文长队列下按真实水位及时触发，从源头削减队列工具与注入的上下文膨胀，并让任何非用户主动停机都有明确状态与原因。

## Decisions

### D1：抽取无环纯计算模块，自动压缩与客户端共享同一水位

- 将 `watermark.ts` 中的纯函数（`estimateText`、`estimateMessage`、`estimateAssistantUnseen`、`findAnchor`、`compute` 及其私有辅助）迁移至新模块 `packages/core/src/session/watermark-core.ts`；`watermark.ts` 保留 `Service` / `Layer` / `node` 并原样 re-export 上述符号，现有 `SessionWatermark.compute` / `estimateText` / `findAnchor` 导入路径与测试不变。由此 `compaction.ts` 可单向依赖 `watermark-core.ts`，消除 ESM 循环依赖。
- `SessionCompaction.Input` 增加 `agent: string` 与可选 `modelVariant?: string`（runner 与后台候选均已有这两个值，逐一补齐调用点）。
- 在 `engine` 内新增统一的当前水位计算：以 `compute({ entries, agent, model: { providerID: model.provider, id: model.id, variant }, window, output, buffer, baselineTokens: estimateText(system 文本) })` 得出 `watermark.total`，并与原有 `estimate({ system, messages, tools })` 取 `Math.max`。
  - 取 `max` 的理由：保留原估算对非文本/媒体描述等边缘输入的覆盖，确保「允许偏早、绝不偏晚」，任何情况下都不会比旧逻辑更晚压缩。
- `thresholdExceeded` 与 `plan.total` 统一使用该值；`plan` 的 `summaryPrompt` 超窗预检与 `shrinkHead` 的 `estimateFor` 同样取 `Math.max(Token.estimate(text), estimateText(text))`，消除摘要链路的中文低估。

### D2：摘要 head 超窗时预缩减而非放弃压缩

- 将 `shrinkHead` 移至 `plan` 之前定义。`plan` 在 `summaryPrompt` 保守估算超过 `context - summaryOutput` 时，以该预算为目标、按当前 `TOOL_OUTPUT_MAX_CHARS` 层级调用 `shrinkHead` 预缩减 head；缩减成功则以缩减后的 head 构造可行计划（保留 `omitted` 注记），仍放不下才返回 `undefined`。
- 这保证长中文会话在自动压缩触发后一定能进入有界摘要流程，而不是因 `plan === undefined` 跳过压缩、把超窗原始请求发给 provider。

### D3：`workrun` 模型文本输出与队列注入摘要化（不改协议与结构化输出）

- `packages/core/src/tool/workrun.ts` 的 `toModelOutput` 不再序列化完整 `run.items`，改为输出紧凑 JSON 文本：
  - 保留顶层 `id`、`goal`、`status`、`progressNote`、`continuationCount`、`noProgressCount`，以及存在时的 `claim_outcome`；
  - 新增 `counts`（`pending / in_progress / done / skipped / blocked` 各状态数量）；
  - 新增 `activeItem`（当前 `in_progress` 单元的 `seq` 与 `title`，无则省略）、`nextItem`（首个 `pending` 单元的 `seq` 与 `title`，无则省略）；
  - 新增 `blockedItems`（受阻单元 `seq`、`title`、`note`，最多前 20 条；超出时附 `blockedTruncated: true` 与 `counts.blocked` 总数）。
- `Output` Schema、`execute` 返回值、`structured` 结果、HTTP 查询与前端面板完全不变；`code_mode` 继续通过 `structured` 访问完整 `run.items`。
- `packages/core/src/session/work-run-context.ts` 的 `Value` codec（`goal / progressNote / statuses`）保持不变，避免已持久化的 `SessionContextEpoch` 快照解码失配；仅将 `statusSummary` 由 `statuses.join(" / ")` 改为计数摘要（如 `完成 43 / 进行中 1 / 待处理 99 / 受阻 1 / 跳过 0`），并在 `baseline` / `update` 中附当前进行中单元 seq、下一待处理单元 seq 与受阻单元 seq 列表（有界截断）。

### D4：禁止「上下文/步数焦虑」挂起，保留真实决策出口

- 在 `work-run-context.ts` 的 `baseline`、`workrun.ts` 的 `description`、以及 `packages/plugin/src/novel-writer/agents/director.ts` 的 AI 拆章失败/恢复语义中明确：
  - 上下文自动压缩与回合步数到限是系统正常续跑机制，队列、进度笔记与拆章游标均已持久化；
  - MUST NOT 以「上下文/token 接近上限」「物理上无法继续」「步数将尽」为由调用 `workrun(action="pause")` 或向用户汇报停机等待；
  - 只有确需用户在互斥方案间决策或存在不可绕开的外部阻塞时，才允许 `pause` 并写明待决策选项。

### D5：守卫计数回归「连续续跑」语义，停机原因可解释

- `work-run.ts` 的 `transitionItem`（完成单元）与 `skipItem` 在重置 `no_progress_count: 0` 时同步重置 `continuation_count: 0`，使 `continuationLimit` 约束「同一单元内的连续守卫续跑次数」，而非限制整条长队列的累计续跑次数。
- `guardDecide` 触发 `continuationLimit` 或 `noProgressLimit` 挂起时，在同事务更新中写入明确的 `progress_note`（说明触发阈值、当前进度位置及「修复后恢复队列将重置计数续跑」）。
- 在 `runner/llm.ts` 回合结算处：当 `publisher.hasProviderError()` 为真且未发生用户中断时，若 `workrun.current(sessionID)` 仍为 `active`，调用 `workrun.pause(sessionID)` 并写入模型服务失败说明（复用 `pause` 的 epoch 重置与事件发布，再记录原因）。不投递任何新指令、不自动重试 provider 请求，严格遵守 V2 Session Core 不重放约束。

## Risks / Trade-offs

- **自动压缩可能偏早触发**：CJK 按 1 token/字属于保守上界（DeepSeek 等模型实际约 0.6–1 token/字），取 `max` 后可能在约 80% 窗口即触发压缩。这是规格明确接受的方向（「允许偏早触发、不得偏晚」），可避免超窗与模型长上下文降智。
- **模型失去全量单元列表后的寻址**：摘要中保留了 `activeItem.seq`、`nextItem.seq` 与 `blockedItems` 的 `seq`，配合 `claim` 自动返回当前/下一单元，模型无需全量列表即可正确调用 `complete_item(seq)` / `reset_item(seq)`；`code_mode` 仍可读取完整 `structured`。
- **provider 失败转挂起不改变普通会话**：仅当会话存在 `active` WorkRun 时执行；普通无队列会话的 provider 失败行为完全不变。

## Migration Plan

- 无数据库迁移、无配置变更、无 SDK 再生成。旧会话升级后在下一次 runner 回合自动按新水位判定并按需压缩。