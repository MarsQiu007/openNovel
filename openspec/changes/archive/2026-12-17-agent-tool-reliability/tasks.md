# Tasks

## 1. V2 插件权限闸门与写作 agent 权限面

- [x] 1.1 为 `PermissionV2.AssertInput` 增加精确授权语义（agent 与已保存规则均可提供精确 allow），验证通配 allow 在 exact 模式下仍触发询问、精确 allow 放行、精确 ask/deny 优先；更新并通过 `packages/core/test/permission.test.ts`。
- [x] 1.2 在 V2 `PluginHost` 的插件工具执行前接入集中精确权限断言，并让插件内部 `ctx.ask` 使用精确授权；更新 `packages/core/test/plugin/tool.test.ts`，覆盖通配 allow 询问、精确 allow 放行、always allow 记忆、拒绝不执行与插件子操作审批，运行对应聚焦测试。
- [x] 1.3 新增 novel-writer 已知插件工具清单与各写作 agent 显式 `allow`/`ask`/`deny` 权限表，保持内置工具权限语义不变；在 `packages/plugin/test/novel-writer/agent-permissions.test.ts` 增加工具面同步、只读 agent 无破坏性工具授权、高影响工具 `ask` 断言，并运行聚焦测试。
- [x] 1.4 检查 `agents/permissions.ts` 无未引用导出或死数据；在 `packages/core` 与 `packages/plugin` 分别运行 `bun typecheck`、`oxlint` 与第 1 组聚焦测试。

## 2. 状态 delta 提交可靠性

- [x] 2.1 为 `commit_observer_delta` 增加结构化 `delta` 数组输入、兼容 `delta_json`、可读的 Zod 路径错误，并更新 pipeline/observer 提示与工具描述，避免再次把数组序列化成字符串；补充结构化/旧字符串/错误路径测试并运行。
- [x] 2.2 在 `StateDeltaSchema` 与提交事务前校验中实现非空 `entity_id`、`tension.level` 0–10、`timeline` 仅 create 且必须有 `event`，移除 `tension`/`timeline` 静默跳过；实现 `chapter_summary` 使用工具参数 `chapterId` 回落并拒绝非空不一致值，更新受影响的回滚测试并新增/更新聚焦测试。
- [x] 2.3 检查状态提交路径无静默丢弃、无无用导出/import；在 `packages/plugin` 运行 `bun typecheck`、`oxlint` 与第 2 组聚焦测试。

## 3. 设定、章节归属、技法定位与评审枚举

- [x] 3.1 将 `save_novel_settings.settings` 改为 7 类判别联合的 Effect Schema，使用可扩展 `data` 结构暴露必填/已知字段，保留执行层业务校验；更新 `structured-tool-inputs.test.ts` 与 `save-settings.test.ts`，覆盖合法数组、缺失/错误字段路径与 Schema 必填字段，并运行聚焦测试。
- [x] 3.2 将 `delete_setting` 的描述、出场保护与主角保护失败文本改为指引 `manage_characters`（`status="departed"` 或先调整 role），并新增测试断言不再出现角色走 `update_setting` 的错误指引。
- [x] 3.3 将章节工具改为注入 `SessionDomain` 的工厂，统一 `update_chapter`、`read_chapter_content`、`read_chapter_outline`、`list_chapters` 的归属解析（显式 `novel_id` → 会话绑定/父链继承 → 单书兜底），保持跨书不命中与多书未绑定失败；更新 `update-chapter-addressing.test.ts`、`session-binding.test.ts` 及相关调用方测试并运行聚焦测试。
- [x] 3.4 将 `techniqueTools` 改为注入 `SessionDomain` 的工厂，为 `save_chapter_techniques` 增加可选 `chapter_number`、与 `chapter_id` 一致性校验和会话归属解析；更新 `structured-tool-inputs.test.ts` 与绑定场景测试并运行。
- [x] 3.5 将 `CONTINUITY_DIMENSIONS` 收窄为只读字面量元组，在 `submit_chapter_review` 的 `dimension` 使用该枚举；新增枚举 Schema、合法维度提交与非法维度零写入测试并运行。
- [x] 3.6 检查第 3 组无新增无用导出、重复实现或未消费查询通道；在 `packages/plugin` 运行 `bun typecheck`、`oxlint` 与第 3 组聚焦测试。

## 4. 集成验证

- [x] 4.1 运行 `openspec validate agent-tool-reliability --strict`，修复全部错误与警告。
- [x] 4.2 运行 `packages/core` 权限/插件宿主聚焦测试与 `packages/plugin` 工具可靠性聚焦测试，确认跨工具链路（权限、delta、Schema、会话归属）集成通过，并记录验证输出。

### 集成验证与人工冒烟记录

- `openspec validate agent-tool-reliability --strict`：通过。
- 真实 V2 会话级人工冒烟（`SessionV2` + `PluginHost` + `novel-writer-v2` + 假 LLM + SQLite）5/5 通过、73 个断言：覆盖插件权限提示与 always allow、精确 deny、`arc_rebuild` / `organize_settings.apply` 子操作审批、observer 结构化 delta 与章节回填、多书会话绑定与章节序号技法入库、设定 Schema 与删除指引、评审维度枚举。
- 聚焦回归：`test/permission.test.ts`、`test/plugin/tool.test.ts` 38 项通过；插件 19 个聚焦测试文件 210 项通过；均为 0 失败。
- 全量回归：仓库根 `bun turbo typecheck` 31/31 成功；`packages/core` 1507 通过、7 跳过、0 失败；`packages/plugin` 1616 通过、0 失败；仓库根 `bunx oxlint packages/core packages/plugin` 0 error（1860 条既有风格 warning）。
- Bun 1.3.14（CI 同版本）复核：`bun turbo typecheck --concurrency=1` 31/31 成功；`bun turbo test` 12/12 任务成功（core 1500 通过/14 跳过、novel-store 370 通过、app 单测 1091 通过 + 浏览器测试 47 通过、client 16 通过、session-ui 102 通过、ui 12 通过、opennovel 4 个分片全通过；0 失败）；`bun ./script/generate.ts` 与 `packages/client` `check:generated` 无差异。
- 附加门禁：`packages/opennovel` `test:httpapi` 三模式通过（coverage 348/348、effect 348/348、auth 链成功）；`test:technique-e2e` 3/3；Node runtime 8/8；`packages/app` Windows Playwright e2e 150 通过/1 跳过（4 workers，含 `session-pagination-integrity.spec.ts`）。
- 环境说明：本地 Bun 1.4.3 跑全仓 `bun turbo test` 会在未改动的 `packages/ui` 复现既有 `solid-js` `jsxDEV` 解析报错；Bun 1.3.14 下全仓通过。

## Implementation Commits

- `baa907b028` `fix(core): 恢复 V2 插件工具精确权限闸门`
- `3ed5b15211` `fix(plugin): 加强写作工具输入契约与归属解析`

## Workflow follow-up

- [x] 完成真实 V2 会话级人工冒烟与全量回归（验证记录见上）。
- 已执行 `openspec validate agent-tool-reliability --strict` → 同步主 specs → 归档至 `openspec/changes/archive/2026-12-17-agent-tool-reliability` → ff-only 合并 `main` 并推送。
- 已 ff-only 合并至 `main`（`31edd87bdd`）并推送 `origin`；远端不存在功能分支，本地 `tool-reliability` 分支已删除，`git fetch --prune` / `git worktree prune` 后工作树干净。
- GitHub Actions 在 `31edd87bdd` 全部通过：`generate`（[50007468267](https://github.com/MarsQiu007/openNovel/actions/runs/50007468267)）、`typecheck`（[50007468239](https://github.com/MarsQiu007/openNovel/actions/runs/50007468239)）、`CodeQL`（[50007461546](https://github.com/MarsQiu007/openNovel/actions/runs/50007461546)）、`test`（[50007468269](https://github.com/MarsQiu007/openNovel/actions/runs/50007468269)，attempt 2 全绿；5 个 jobs 均成功）。
- 首轮 `test` 唯一失败为 Windows `e2e` 的 `session-pagination-integrity.spec.ts:175` 60s 整页超时（同批 6 个 flaky 用例，浏览器日志含 GPU `ContextResult::kTransientFailure`）；该用例及相关代码未改动，本机 Windows 4-worker 全量已通过，单次 `--failed` 重跑后全绿。
