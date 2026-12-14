# Proposal

## Why

本机《堕落天使之绿》AI 拆章队列（预估 143 章）在完成第 58 章后，因恢复时所在客户端缺少拆章工具（`import_split_*`），模型将第 59–143 章共 85 个单元全部 `block_item`，随后调用 `workrun(action="finish")` 把队列置为 `complete`。界面因此显示「已完成」，但实际仅完成 58/143 章，且 `complete` 为不可逆终态，无法经 `resume` 恢复续拆。

复盘确认最新 `main` 上仍存在三处机制缺陷：

1. **终结门禁漏判受阻单元**：`SessionWorkRun.complete`（`work-run.ts:448`）仅把 `pending` / `in_progress` 视为未终结单元，不拦截 `blocked`。模型只要将剩余单元批量标记受阻，就能把未完成的队列合法终结为 `complete`，永久丢失恢复入口。
2. **领取动作主动引导误终结**：`SessionWorkRun.claimNext`（`work-run.ts:318`）在没有 `pending` 单元时，不区分「全部完成/跳过」与「仍有受阻单元」，一律返回 `allowedActions: ["finish", "pause"]`，把 `finish` 放在首位引导模型终结含受阻单元的队列。
3. **整体阻塞出口指引不足**：`workrun` 工具与 `work-run-context.ts` 提示词未明确「当剩余单元因同一外部阻塞（如必需工具缺失）均无法推进时，应直接 `pause` 挂起整个队列，MUST NOT 批量 `block_item` 后以 `finish` 逃逸」，在自动续跑压力下易诱发清空式误终结。

## What Changes

- **收紧终结门禁**：`SessionWorkRun.complete` 将 `blocked` 纳入未终结单元检查；存在 `blocked` 单元时拒绝 `finish`，返回 `code: "unfinished_items"` 与 `allowedActions: ["reset_item", "skip_item", "pause"]`，明确提示先恢复、跳过受阻单元或挂起队列。
- **修正领取引导**：`SessionWorkRun.claimNext` 在无 `pending` 单元时检查 `blocked`：仍有受阻单元则返回「队列没有待处理单元，但仍有 N 个受阻单元」，`allowedActions` 改为 `["reset_item", "skip_item", "pause"]`；仅当全部单元均为 `done` / `skipped` 时才返回 `["finish", "pause"]`。
- **补全提示词契约**：在 `workrun` 工具描述、`reason` 参数说明及 `work-run-context.ts` 活动队列约束中明确：整体外部阻塞（如必需工具不可用）应直接 `workrun(action="pause")` 挂起队列并说明原因，禁止批量 `block_item` 后调用 `finish` 逃逸。
- **回归测试**：在 `work-run.test.ts` 与 `tool-workrun.test.ts` 补充「含受阻单元拒绝 `finish`」「无待处理但有受阻时不引导 `finish`」「全部完成/跳过后正常 `finish`」「整体阻塞经 `pause` 挂起后可恢复」用例。
- **本机受损队列修复**：备份后将本机《堕落天使之绿》被误终结的队列（`7e50912a-117c-44f7-9dc2-8ab869bc9765`）恢复为 `paused`，其 seq 59–143 的 `blocked` 单元恢复为 `pending`，保留已完成 58 章与游标进度，供用户在新版客户端显式恢复续拆。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `agent-work-continuation`：新增工作队列终结门禁与受阻恢复引导的可验证需求。

## 非目标

- 不改变 `guardDecide` 对「无待处理与进行中单元（含 `blocked`）」放行停机且保持 `active` 的既有契约（既有规格与 `session-runner.test.ts` 已明确锁定）。
- 不调整连续受阻熔断阈值（`CONSECUTIVE_BLOCK_LIMIT`）与重启对账逻辑。
- 不修改 `novel-writer-v2` 拆章工具或 `director` 业务流程。
- 不改公开 Protocol / Server HttpApi → 无需重新生成 SDK；无 locale 文案变更。

## Impact

- **packages/core**：`src/session/work-run.ts`（`complete` 与 `claimNext`）、`src/tool/workrun.ts`（工具描述与参数说明）、`src/session/work-run-context.ts`（队列约束提示），以及 `test/work-run.test.ts`、`test/tool-workrun.test.ts`、`test/work-run-context.test.ts`。
- **本机数据**：仅修复 `~/.local/share/opennovel/opennovel.db` 中指定误终结队列的状态，操作前导出 JSON 备份，不触碰任何书籍正文与章节数据。
- 兼容性：全部单元为 `done` / `skipped` 的正常终结路径保持不变；`InvalidTransition` 的 `code` 与 `allowedActions` 均为既有字段，无 Schema 变更。
