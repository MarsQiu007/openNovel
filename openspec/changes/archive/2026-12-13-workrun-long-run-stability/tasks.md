# Tasks

## 1. 固定长队列停机与水位失真回归基线

- [x] 1.1 新增中文长上下文压缩回归测试：构造带同模型实测 usage 锚点（实测输入+缓存已超触发线，但 `chars/4` 低于触发线）及无锚点高密度中文工具输出的会话，验证旧 `thresholdExceeded` / `shouldAutoCompact` 漏判，并覆盖摘要 head 中文超窗时预缩减而非返回空计划。
- [x] 1.2 新增长队列工具输出与守卫回归测试：覆盖数百单元下 `workrun` 模型文本输出不含全量 `items` 但保留关键 seq、完成单元重置连续续跑计数、阀门挂起写入 `progress_note`、provider 失败结算将活动队列转为 `paused`，验证旧实现按预期失败。

## 2. 统一自动压缩水位与摘要预缩减

- [x] 2.1 抽取 `session/watermark-core.ts` 纯计算模块并由 `watermark.ts` 原样 re-export，为 `SessionCompaction.Input` 补齐 `agent` 与可选 `modelVariant` 并更新全部调用方；实现 `thresholdExceeded` 与 `plan.total` 取 `max(原字符估算, 实测锚点+CJK 增量水位)`。
- [x] 2.2 将 `estimateText` 保守估算接入摘要 prompt 超窗预检与 `shrinkHead`，实现 head 超预算时预缩减并保留省略注记；验证自动压缩、后台候选与溢出恢复测试全部通过。

## 3. 队列输出瘦身与守卫停机可解释性

- [x] 3.1 将 `workrun` 的 `toModelOutput` 改为紧凑摘要（计数、进度笔记、当前/下一/受阻关键单元及有界截断），保持 `Output` Schema 与 `structured` 完整单元清单不变；将 `work-run-context.ts` 状态注入改为计数与关键单元摘要，保持 `Value` codec 兼容。
- [x] 3.2 在单元完成/跳过时重置 `continuation_count`，在 `guardDecide` 续跑超限与无进展熔断时写入明确 `progress_note`，并在 `runner/llm.ts` 的 provider 失败结算路径将活动队列安全转为 `paused` 且记录原因（不自动重放请求）。

## 4. 消除上下文焦虑提示词与拆章编排约束

- [x] 4.1 更新 `work-run-context.ts` 注入与 `workrun.ts` 工具描述，明确上下文压缩与步数到限为正常续跑机制、禁止以此为由主动挂起；同步更新 `packages/plugin/src/novel-writer/agents/director.ts` 的 AI 拆章失败/恢复指令与相关提示词测试。

## 5. 验收与回归

- [x] 5.1 在隔离长队列夹具中验证「高水位及时压缩 → 跨压缩续跑 → 单元完成重置计数 → 模型输出有界 → provider 失败显式挂起并可恢复」端到端闭环，运行 `packages/core` 的 compaction、watermark、work-run、session-runner 聚焦测试与 `packages/plugin` 的 AI 拆章指令测试。
- [x] 5.2 在 `packages/core`、`packages/plugin` 目录运行 `bun typecheck` 与变更文件根目录 oxlint（0 error），确认公共 Protocol/Server HttpApi 零变化，运行 core 全量测试与 plugin 全量测试。
- [x] 5.3 检查并清理本 change 引入的重复估算逻辑、冗余导出与无用 import，运行 `openspec validate workrun-long-run-stability --strict` 并逐项核对规格场景与测试证据。

## Workflow follow-up

- 收集并记录带 `OpenSpec-Change: workrun-long-run-stability` 的实现提交（2 个实现提交，另有 1 个归档后收尾修复提交 `06b578e43c`）。
- 同步主 specs、归档 change、合并并推送 main，确认远端工作流全部通过后清理功能分支。

## Implementation Commits

- `c7d76d9f38` `fix(core): 统一长队列自动压缩水位并收敛守卫停机行为`
- `7f108571e6` `fix(plugin): 明确 AI 拆章跨压缩续跑纪律禁止焦虑挂起`

### 归档后收尾修复

- `06b578e43c` `test(opennovel): 修正中文压缩 e2e 夹具以匹配统一 CJK 水位`——原夹具 12 万中文字符按 chars/4 约 3 万 token、按真实 CJK 水位达 12 万 token（单条 user2 即超 4 万摘要窗口）；调整 keep 与两轮字数，让最新输入留在 recent、较早中文历史进入 head，第二轮仅凭 CJK 统一水位越过触发线。
