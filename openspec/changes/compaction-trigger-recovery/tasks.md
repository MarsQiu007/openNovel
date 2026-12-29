# Tasks

## 1. 统一安全触发点计算

- [x] 1.1 在 `packages/core/src/session/watermark-core.ts` 抽出共享触发点计算，将输出预留封顶为窗口一半，并让 `compute` 与 `compaction.thresholdExceeded` 共用；在 `packages/core/test/session-watermark.test.ts` 覆盖 `output == context` 时触发点不为 0、常规模型结果不变，并运行 `bun test test/session-watermark.test.ts` 通过。
- [x] 1.2 在 `packages/core/test/session-compaction.test.ts` 覆盖 `context == output == 1,048,576` 且水位远低于窗口时 `thresholdExceeded` / `shouldAutoCompact` 为 false；运行 `bun test test/session-compaction.test.ts` 通过。

## 2. 空摘要一次有界补正

- [x] 2.1 修改 `packages/core/src/session/compaction.ts` 的 `attempt`：首回复为空与结构不符一样只补正一次，补正后仍空保持 `empty` 终态、非空但不合规保持 `invalid`；将 `packages/core/test/session-compaction.test.ts` 的空摘要用例更新为「空回复补正成功」与「补正后仍空失败」，运行聚焦测试通过。

## 3. 自动压缩失败挂起活动工作队列

- [x] 3.1 将工作队列失败挂起入口改为中性命名并让 runner 在自动压缩 `failed` 分支调用，写入脱敏失败原因且不发送原请求；在 `packages/core/test/session-runner.test.ts` 增加「自动压缩失败后活动队列为 paused、有原因文本、未自动重放」用例，运行聚焦测试通过。

## 4. 集成验证

- [x] 4.1 在 `packages/core` 运行 `bun test test/session-compaction.test.ts test/session-watermark.test.ts test/session-runner.test.ts`、`bun typecheck`，并对改动文件运行 `bun run lint --`，确认全部通过。

## Implementation Commits

- `6fa5860bf9` `fix(core): 防止输出上限压零压缩阈值并补正空摘要`

## Workflow follow-up

- 用户人工重跑拆章并确认不再提前触发压缩、队列可推进后，执行受影响的完整包回归。
- 同步 delta 规格、补记 Implementation Commits、校验并归档 `compaction-trigger-recovery`。
- 合并至 `main`、推送并按仓库规则清理分支。
