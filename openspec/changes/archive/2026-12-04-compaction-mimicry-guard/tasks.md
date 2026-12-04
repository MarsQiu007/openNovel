# Tasks

## 1. 压缩记录与原生尾部预算

- [x] 1.1 先补充失败测试，验证可选尾部起点在前台压缩、后台候选与状态转换中保留、旧事件兼容，以及大型原生工具结果按原生体积受尾部预算约束；在 `packages/core` 运行相关 compaction 测试并确认新用例按预期失败。
- [x] 1.2 在 `packages/schema` 的压缩完成事件与消息中增加可选 `recentStartID`，在 `packages/core` 完成事件发布、状态转换和原生体积预算/候选 `tailTokens` 接线；运行 1.1 测试确认通过且既有压缩用例不回归。

## 2. 原生历史重放与安全降级

- [x] 2.1 先补充失败测试，覆盖摘要 → 原生最近消息 → 新消息的顺序、结构化工具调用/结果、旧 system 消息排除、旧记录/无效起点/recent 解码失败仅摘要降级、无序列化伪调用注入及公共消息时间线不变；在 `packages/core` 运行 history 与 runner-message 测试并确认新用例按预期失败。
- [x] 2.2 实现 runner 历史按有效 `recentStartID` 查询并插入原生最近消息，checkpoint 改为仅摘要投影，所有异常起点统一安全降级，并阻止无新消息时重复压缩原生尾部；运行 2.1 测试与 runner 集成测试确认通过且公共消息分页用例不回归。

## 3. 上下文水位边界

- [x] 3.1 先补充失败测试，验证原生重放的压缩前 assistant usage 不再作为锚点、摘要与原生最近消息不双算、新 assistant usage 恢复正常实测锚点、未完成压缩操作不误切锚点；在 `packages/core` 运行 `bun test test/session-watermark.test.ts` 并确认新用例按预期失败。
- [x] 3.2 将完成压缩加入水位锚点边界并按实际 provider 投影调整摘要/recent 估算；运行 3.1 测试及 compaction 候选测试确认水位与后台启动条件一致。

## 4. 契约生成与聚焦验收

- [x] 4.1 在 `packages/client` 运行 `bun run generate`，再按仓库约定运行 `packages/sdk/js/script/build.ts` 重新生成 legacy JavaScript SDK；检查生成 diff 仅包含本次可选压缩字段及其派生契约，不手改生成目录。
- [x] 4.2 在 `packages/core` 运行 compaction、history、runner-message、watermark 相关聚焦测试与 `bun typecheck`，在仓库根对全部手写变更 TypeScript 文件运行 oxlint，全部通过且无生成物误改。
- [x] 4.3 穷举核查 `recent`、`recentStartID`、`keepStartID`、`entriesForRunner`、`toLLMMessages`、水位与公共消息调用方，确认前后台路径一致、无重复查询通道、无用导出或死代码；在 `openspec/changes/compaction-mimicry-guard/design.md` 记录最终验证结果并完成一次 diff 自审。

## Workflow follow-up

- 重启桌面端加载新 core 代码，人工观察下一次自动压缩后的队列推进与真实工具调用；确认没有文本伪调用、章节/设定真实落库。
- 人工冒烟通过后运行受影响包全量测试与仓库根 `bun turbo typecheck`，再提交、推送并检查 GitHub Actions。
- 收集 `OpenSpec-Change: compaction-mimicry-guard` 实现提交到 `Implementation Commits`，随后验证、同步主 specs 并按仓库流程归档。

## Implementation Commits

- f6269cefc7 docs(openspec): 建立 compaction-mimicry-guard 提案
- 37b06c3603 docs(openspec): 完善 compaction-mimicry-guard 设计与验收记录
- 9b62d58196 fix(schema): 压缩记录增加原生尾部起点
- 83062b22f9 fix(core): 压缩后原生重放最近消息
- 1d565a517a chore(client): 重新生成原生尾部起点契约
- abaf215122 chore(sdk): 同步原生尾部起点类型
