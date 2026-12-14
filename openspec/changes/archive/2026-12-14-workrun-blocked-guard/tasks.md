# Tasks

## 1. 终结门禁与领取引导回归测试

- [x] 1.1 `packages/core/test/work-run.test.ts`：新增含受阻单元时 `complete` 拒绝终结、`claimNext` 不返回 `finish`、重置或显式跳过后可正常终结的回归用例
- [x] 1.2 `packages/core/test/tool-workrun.test.ts` 与 `work-run-context.test.ts`：补充工具层批量受阻后 `finish` 被拒、`pause` 正常挂起及上下文约束提示的用例

## 2. 状态机与提示词修复

- [x] 2.1 `packages/core/src/session/work-run.ts`：`complete` 将 `blocked` 纳入未终结检查，`claimNext` 区分「仍有受阻单元」与「全部完成/跳过」的允许动作
- [x] 2.2 `packages/core/src/tool/workrun.ts` 与 `packages/core/src/session/work-run-context.ts`：补充整体外部阻塞应 `pause` 挂起、禁止批量受阻后 `finish` 逃逸的说明与约束

## 3. 验证、数据修复与收尾

- [x] 3.1 在 `packages/core` 运行 workrun 相关聚焦测试与包内全量 `bun test`、`bun typecheck`，并在仓库根目录对改动文件运行 oxlint；自查无冗余、无用代码引入
- [x] 3.2 备份并修复本机《堕落天使之绿》被误终结的队列状态（`complete` → `paused`，seq 59–143 `blocked` → `pending`），核对已完成 58 章与游标不变
- [x] 3.3 收集实现提交写入 `## Implementation Commits`，运行 `openspec validate workrun-blocked-guard --strict` 并同步 `agent-work-continuation` 主规格

## Implementation Commits

- `fd16342e15` `fix(core): 收紧工作队列终结门禁并修正受阻恢复引导`

## Workflow follow-up

- 验证记录：workrun 相关 5 个测试文件 133/133 通过（含 3 个新增回归用例，修复前确定性变红），`packages/core` `bun typecheck` 通过，根目录 oxlint 0 error 且无新增 warning。
- 本机数据修复：已备份至 `%TEMP%/opennovel-verify/workrun-7e50912a-backup.json`，队列 `7e50912a-117c-44f7-9dc2-8ab869bc9765` 已恢复为 `paused`，seq 58–143 共 86 个单元重置为 `pending`（`done: 58 / pending: 86`），项目库 58 章正文未改动。
- 分支 `workrun-blocked-guard` 已 ff-only 合并至 `main`（`5063ce4894`）并推送，本地与远端功能分支已清理并 prune。
- GitHub Actions 已全部通过（`5063ce4894`）：`generate`（1m13s）、`typecheck`（3m20s）、`CodeQL`（3m43s）、`test`（`unit (windows)` 21m32s、`unit (linux)` 16m21s、`e2e (windows)` 13m47s、`e2e (linux)` 9m27s、`node-runtime` 51s）。
- `D:\AI\Codes\openNovel` 已从 `5c9d2cb681` ff-only 同步至最新 `main`，`bun install --frozen-lockfile`（Bun 1.3.14）与 `packages/core` `bun typecheck` 均通过。
- 流程记录：实现提交 → 记录提交 → `openspec validate workrun-blocked-guard --strict` → 同步主规格 → 归档 → ff-only 合并 main → 推送并确认 CI 全绿 → 清理功能分支并 prune → 同步 `D:\AI\Codes\openNovel` 至最新 main。
