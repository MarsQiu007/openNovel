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

### 集成验证记录

- `openspec validate agent-tool-reliability --strict`：通过。
- `packages/core`：`bun typecheck` 通过；`test/permission.test.ts`、`test/plugin/tool.test.ts` 共 38 项通过、0 失败。
- `packages/plugin`：`bun typecheck` 通过；权限、状态提交、设定 Schema、章节归属、技法、评审与 arc-rebuild gate 等 19 个聚焦测试文件共 210 项通过、0 失败。
- 仓库根 `bunx oxlint`（全部改动 TypeScript 文件）：0 error、338 条 warning（多为既有 Drizzle/any 风格告警）。

## Workflow follow-up

- 等待用户完成人工冒烟验收：权限提示与 always allow、observer delta 提交、多书项目会话绑定读取/更新、设定 Schema 错误提示、章节序号技法入库与评审维度校验。
- 人工验收通过后执行全量回归：仓库根 `bun turbo typecheck`、受影响包全量 `bun test`、oxlint。
- 汇总 `OpenSpec-Change: agent-tool-reliability` 实现提交，写入 `## Implementation Commits`，运行 validate → sync specs → archive，ff-only 合并 `main`、推送并确认 GitHub Actions（generate / typecheck / test）全绿，最后清理分支与工作树。
