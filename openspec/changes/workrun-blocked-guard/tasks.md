# Tasks

## 1. 终结门禁与领取引导回归测试

- [ ] 1.1 `packages/core/test/work-run.test.ts`：新增含受阻单元时 `complete` 拒绝终结、`claimNext` 不返回 `finish`、重置或显式跳过后可正常终结的回归用例
- [ ] 1.2 `packages/core/test/tool-workrun.test.ts` 与 `work-run-context.test.ts`：补充工具层批量受阻后 `finish` 被拒、`pause` 正常挂起及上下文约束提示的用例

## 2. 状态机与提示词修复

- [ ] 2.1 `packages/core/src/session/work-run.ts`：`complete` 将 `blocked` 纳入未终结检查，`claimNext` 区分「仍有受阻单元」与「全部完成/跳过」的允许动作
- [ ] 2.2 `packages/core/src/tool/workrun.ts` 与 `packages/core/src/session/work-run-context.ts`：补充整体外部阻塞应 `pause` 挂起、禁止批量受阻后 `finish` 逃逸的说明与约束

## 3. 验证、数据修复与收尾

- [ ] 3.1 在 `packages/core` 运行 workrun 相关聚焦测试与包内全量 `bun test`、`bun typecheck`，并在仓库根目录对改动文件运行 oxlint；自查无冗余、无用代码引入
- [ ] 3.2 备份并修复本机《堕落天使之绿》被误终结的队列状态（`complete` → `paused`，seq 59–143 `blocked` → `pending`），核对已完成 58 章与游标不变
- [ ] 3.3 收集实现提交写入 `## Implementation Commits`，运行 `openspec validate workrun-blocked-guard --strict` 并同步 `agent-work-continuation` 主规格

## Workflow follow-up

- 分支 `workrun-blocked-guard`，提交带 `OpenSpec-Change: workrun-blocked-guard` trailer
- 实现提交 → 记录提交 → `openspec validate workrun-blocked-guard --strict` → 同步主规格 → 归档 → ff-only 合并 main → 推送并等待 CI 全绿 → 清理功能分支并 prune → 同步 `D:\AI\Codes\openNovel` 至最新 main
