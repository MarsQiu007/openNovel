# Tasks

## 1. 共享快照 Schema 与活跃工作采集

- [x] 1.1 在 `packages/schema/src/session-compaction-work.ts` 定义 `SubagentEntry` / `BackgroundEntry` 共享 Schema（含 id、agent、title、running/idle 状态与 shell 类型），供事件 data 与核心渲染共用；补合法、缺省、非法形状的编解码测试，并在 `packages/schema` 运行 `bun typecheck`。
- [x] 1.2 新增 `packages/core/src/session/compaction-live-work.ts`：上限常量、`collect` 与纯渲染函数；把 `render` 放进不依赖 `SessionStore` / `BackgroundJob` / `SessionExecution` 的纯叶子模块（或仅 type import），供 `watermark-core` 单独引用。`collect` 用 `SessionStore.list` 取直接未归档子会话，用 `SessionExecution.active` 或 running `BackgroundJob.runningBackground` recovery（含嵌套 subagent 的 `parentSessionID` / `childSessionID` 与 shell 的 `sessionID`）判 running；按记录 `time.updated` 降序、idle 最多 10、总 20；本会话非 subagent 后台作业最多 20 条且命令截断 200 字符。写测试覆盖直接执行中的子会话、嵌套子代理/shell、归档与孙级排除、上限、空列表与截断，运行通过。
- [x] 1.3 确认 `SessionRunner` 层可读取 `SessionExecution.Service.active`（与同层 `SubagentArchive` 的既有依赖方式一致），并核对 `time.updated` 只是记录更新时间；若层装配失败，改为由更高层注入 active 查询函数并记录方案变更。
 
## 2. 落定采集与 durable 持久化

- [x] 2.1 给 `SessionCompaction.make` 的依赖加入由 runner 注入的采集函数；在 `SessionRunner` 层注入 `SessionStore`、`BackgroundJob` 与 `SessionExecution.active`（补齐相应 node deps）。前台 `compactAfterOverflow` 与 `applyCandidate` 都在发布 `Compaction.Ended` 前以落定当时状态采集；在 `packages/core/test/session-compaction.test.ts` 覆盖候选生成后才新建 subagent 的应用时刷新，运行聚焦测试。
- [x] 2.2 在 `packages/schema/src/session-event.ts` 的 `Compaction.Ended` data 增加可选 `subagents` / `background` 字段（durable payload），compaction 发布时填写，不得只放在 `publish` 的 options.metadata（它不进入 durable log）。在 `packages/core/src/session/compaction-state.ts` 的 completed 分支把事件 data 的两字段合并进消息 metadata，不覆盖其他键，终态幂等。
- [x] 2.3 补 durable 回路测试：从 durable event log 的 `readAggregate` / replay（必要时含 workspace history 同步）读回后，消息 metadata 与 provider 检查点仍含列表；旧 Ended 与旧消息无字段时行为不变。检查 metadata 大小受上限约束、不含作业输出或对话正文；完成无用代码自检（新增导出是否被引用、只服务死代码的 import 等），并说明现有 `shell` Recovery 分支为何保留。确认不新增 job 类型或工具。
- [x] 2.4 因 `SessionEvent` 是共享契约，按仓库规则在 `packages/client` 执行 `bun run generate` 并核对 `check:generated` 与 `packages/protocol/openapi.json` 等生成差异（若有），记录是否提交生成物。

## 3. 检查点投影、水位与验证

- [x] 3.1 在 `packages/core/src/session/runner/to-llm-message.ts` 的 compaction 分支中，于 `<summary>…</summary>` 之后、最近原生消息之前追加 `<subagents>` 与 `<background-work>` 块及“列表比摘要新”的固定说明；只在有合法 metadata 列表时追加，解码失败按无列表处理；不新增 `Message.system` 或额外回合。用 `to-llm-message` 单测覆盖渲染顺序、说明文本、旧检查点逐字不变与 `recentStartID` 顺序。
- [x] 3.2 在 `packages/core/src/session/watermark-core.ts` 的 `estimateMessage` 的 compaction 分支，用与投影相同的渲染文本把活跃工作列表计入 `estimateText`；补“客户端水位包含列表”“客户端水位与自动压缩阈值的列表估算一致（保留 legacy 上界兜底）”的测试，并确认 `recentStartID` 的原生尾部没有被重复计入。
- [x] 3.3 运行 `packages/core` 的 compaction、message-updater、to-llm-message、watermark 聚焦测试与集成测试；确认 provider 请求只在检查点内追加一个列表块（随检查点出现在后续请求直到下一次压缩），消息数与工具调用数不变。
- [x] 3.4 运行 `openspec validate compaction-live-work --strict`，在 `packages/schema` 与 `packages/core` 运行 `bun typecheck`、oxlint（含包级）与无用代码自检，确认全部通过。

## Implementation Commits

- `edced31728` `feat(core): 压缩检查点保留活跃工作快照`

## Workflow follow-up

- 实现提交的 message body 记录 `Ported-from: c9afad62068201f61c4d12ddac5cedbfe7e33808` 与 `Ported-from: fc932c8cc17b4fe9120c5d5fa2b24de9ec6b6f06`，footer 记录 `OpenSpec-Change: compaction-live-work`。
- 完成人工冒烟后按仓库规则做全量回归、归档并合并。
