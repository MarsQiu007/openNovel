# Design

## 1. 根因链复盘

- **事故现场**：`ses_d97a9dd29ffeVXr2qEcNkL3b7e` 的 `work_run`（`7e50912a-117c-44f7-9dc2-8ab869bc9765`）在 seq 0–57 完成（58/143 章，游标 160909）后，于 12-13 18:45 在旧代码客户端恢复。旧版 `workrun` schema 无 `pause` 动作（调用报 `Invalid tool input ... got "pause"`），且无 `import_split_*` 工具；模型在自动续跑压力下将 seq 59–143 全部 `block_item` 并 `finish`。
- **新版仍存在的漏洞**：虽然新版已补齐 `pause` 动作与连续受阻熔断，但 `SessionWorkRun.complete` 仍只检查 `pending` / `in_progress`，`claimNext` 仍在无 `pending` 时一律返回 `allowedActions: ["finish", "pause"]`。这意味着只要模型在触发熔断前将剩余单元标为 `blocked`，依然能合法地把未完成任务终结为不可逆的 `complete`。

## 2. 修复方案

### 2.1 `SessionWorkRun.complete`（`packages/core/src/session/work-run.ts`）

- 未终结单元判定由 `status === "pending" || status === "in_progress"` 收紧为 `status !== "done" && status !== "skipped"`（即 `pending` / `in_progress` / `blocked` 均视为未终结）。
- 当存在未终结单元时返回 `InvalidTransition`：
  - 若含 `blocked`：`reason` 指明待处理/进行中与受阻单元数量（如「还有 85 个未终结单元（含 85 个受阻单元），不能终结队列；请恢复受阻单元、确认跳过后再终结，或挂起队列等待外部条件恢复」），`allowedActions: ["reset_item", "skip_item", "pause"]`。
  - 若不含 `blocked`（仅 `pending` / `in_progress`）：保持既有 reason 与 `allowedActions: ["claim", "complete_item", "skip_item", "block_item"]`，并附带 `activeItem`。

### 2.2 `SessionWorkRun.claimNext`

- 无 `in_progress` 且无 `pending` 时，统计 `blocked` 单元数：
  - `blockedCount > 0`：返回 `code: "no_pending_item"`，`reason: `队列没有待处理单元，但仍有 ${blockedCount} 个受阻单元``，`allowedActions: ["reset_item", "skip_item", "pause"]`。
  - `blockedCount === 0`：保持既有 `reason: "队列没有待处理单元"`，`allowedActions: ["finish", "pause"]`。

### 2.3 提示词与参数说明

- `packages/core/src/tool/workrun.ts`：
  - `Input.reason` 描述更新为覆盖 `block_item / skip_item / pause`。
  - 工具 description 补充：当剩余工作因同一外部阻塞（如必需工具不可用）整体无法推进时，调用 `pause` 挂起队列并说明阻塞；never bulk-block remaining units and call `finish` to escape an active queue。
- `packages/core/src/session/work-run-context.ts`：在活动队列 baseline 中补充中文约束——存在不可绕开的整体外部阻塞（如必需工具缺失）时应直接 `workrun(action="pause")` 挂起队列并说明原因，MUST NOT 将剩余单元批量标为受阻后以 `finish` 终结队列。

## 3. 关键权衡

- **不改 `guardDecide` 状态语义**：既有规格「纯文本停机守卫」与 `session-runner.test.ts`（`blocked-only 队列守卫放行停机`）明确要求无可执行单元时放行停机且队列保持 `active`，以便模型/用户随后直接 `reset_item`。保持该语义可避免级联破坏。
- **`blocked` 仍保留单独 `skip_item` 出口**：若某章确实无法修复且用户明确放弃，模型/用户仍可将受阻单元显式 `skip_item`（附原因）后再 `finish`，不破坏「提前完成与吸收」等合法跳过路径。
- **不新增 Schema 字段**：复用既有 `unfinished_items` / `no_pending_item` 错误码与 `allowedActions`，前端与客户端契约零变更。

## 4. 测试设计

1. **`work-run.test.ts`**：
   - 含 `done` + `blocked`（无 `pending` / `in_progress`）时：`claimNext` 报 `no_pending_item` 且 `allowedActions` 不含 `finish`；`complete` 报 `unfinished_items`，队列保持 `active`；随后 `resetItem` 可恢复为 `pending` 并继续推进至 `complete`。
   - 含 `blocked` 时显式 `skipItem` 受阻单元后，`complete` 正常终结。
2. **`tool-workrun.test.ts`**：
   - 经工具层将剩余单元 `block_item` 后调用 `finish` 返回结构化错误（`code: "unfinished_items"`），调用 `pause` 成功转为 `paused`。
3. **`work-run-context.test.ts`**：
   - 断言活动队列 baseline 包含有界长度内的「禁止批量受阻后终结」约束。
4. **本机队列数据修复**：
   - 从 `~/.local/share/opennovel/opennovel.db` 导出目标 `work_run` 与全部 `work_run_item` 至临时 JSON 备份。
   - 单事务将 `work_run.status` 改为 `paused`（重置守卫计数），将 seq 59–143 的 `blocked` 改为 `pending` 并清空 `note`，追加进度笔记说明已从误终结恢复；校验 seq 0–57 保持 `done`、章节数仍为 58 章。
