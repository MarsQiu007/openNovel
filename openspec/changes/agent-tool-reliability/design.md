# Design

## Context

现状见 proposal.md。V1 曾通过 `fromPlugin` 集中门与 `requiresPluginToolAsk` 实现插件工具精确授权，但 V2 `PluginHost` 重写时只保留了物化期 `deny` 过滤，未恢复执行期闸门；同时 novel-writer 的多个 `*: allow` agent 虽在配置表中有 `ask`/`deny` 项，但插件工具不会自动进入权限断言，内部 `ctx.ask` 也会被通配 `allow` 吞掉。状态提交、设定 Schema、章节归属与评审枚举的问题集中在 `packages/plugin` 的工具边界。

## Goals / Non-Goals

**Goals:**

- 在 V2 插件边界恢复与既有 `plugin-tool-permission` 规格一致的集中审批语义，并使插件内部子操作审批同样要求精确授权。
- 以显式插件工具权限清单替代各写作 agent 在插件工具上的通配依赖；内置（非插件）工具权限语义保持不变。
- 让 `commit_observer_delta` 的结构、字段与章节归属问题在写库前暴露，返回可读且可定位的错误，不再出现空字符串外键失败或静默丢数据。
- 让 `save_novel_settings`、`submit_chapter_review`、`save_chapter_techniques` 的模型可见 Schema 能正确表达约束，并统一章节类工具的会话归属解析。

**Non-Goals:**

- 不改内置 `bash` / 文件读写 / 浏览器工具的权限或沙箱语义。
- 不调整章节字数上下限或增加容差，不改 `write_chapter` / `revise_chapter` 门禁。
- 不处理 `import_split_finalize` 尾文，不清理遗留工具或补全提示词可发现性。
- 不为 `commit_observer_delta` 改写全部事实类型的业务落库逻辑；只补齐输入结构、可验证字段、章节归属与静默跳过路径。

## Decisions

### D1：在 V2 插件宿主集中执行精确权限闸门

`PermissionV2.AssertInput` 增加可选 `exact` 标记。`PluginHost.wrapTool` 在调用任何插件工具前以 `spec.permission ?? toolName` 为 permission identity 调用 `permission.assert`，传入 `exact: true`、`resources: ["*"]`、`save: ["*"]` 与工具元数据。`PermissionV2` 在 `exact` 模式下要求 agent 规则或项目已保存规则中存在精确 `allow`（action 完全一致且 resource 匹配），否则直接进入人审 `ask`；通配 `allow` 不再满足精确授权，但精确 `deny`/`ask` 的优先级保持不变。保存的 always allow 以精确 action/resource 落入既有 `PermissionSaved`，后续调用无需重复确认。

插件工具通过 `toolCtx.ask` 发起的子操作权限请求也走同一 `exact: true` 断言，例如 `arc_rebuild`（按删除模式）与 `organize_settings.apply`。因此 `backfill_story_arcs` 的 replace 模式与 `organize_settings(action="apply")` 不再被 `*: allow` 静默吞掉。

**替代方案**：逐工具在 execute 开头手写 `ctx.ask`——需要改 109 个工具且必然遗漏；只依赖物化期 `deny` 过滤——无法实现 `ask`，也挡不住 `*: allow` 下的未声明工具。

### D2：writing agent 的插件工具权限采用显式矩阵

新增 `agents/permissions.ts`，维护当前已知的 novel-writer 插件工具全集（109 个写作工具加 V2 动态注册的 `tool_insight`），并提供权限表构造器：

- 基础保留 `"*": "allow"`，只用于不改动内置工具语义。
- 对每个已知插件工具写入显式 `allow` / `ask` / `deny` 项；所有条目都排在 `"*"` 之后，现有 `findLast` 语义不变。
- 限制型 agent（architect、auditor、librarian、observer、outliner、pipeline、reflector、reviser、writer）逐项声明 `plugins` 允许集与 `ask` 集，其余已知插件工具显式 `deny`；未列出的第三方插件工具仍由 D1 的精确闸门要求审批。
- director 显式列出全部已知插件工具，高影响工具为 `ask`，`generate_chapter_outline` 为 `deny`，其余为 `allow`；`tool_insight` 对 director 允许，对无该职责的受限 agent 拒绝。
- 新增同步测试，强制已知插件工具常量与注册表（含 `tool_insight`）一致；新增工具未经权限审查时测试失败。

这样只读/专职 agent 的插件工具在物化期即被过滤，不再看到或执行越权工具；同时内置工具无需逐一抄写，避免破坏既有工作流。

**替代方案**：把所有 agent 改为 `"*": "deny"`——会同时收回 `bash`、文件读写等内置工具，超出本变更范围且可能打断现有流程。

### D3：`commit_observer_delta` 采用结构化输入与单一运行时校验源

工具参数新增可选结构化 `delta` 数组（Effect Schema 暴露 `fact_type`、`action`、非空 `entity_id`、`data` 及常见字段说明），保留 `delta_json` 作为兼容输入，二者互斥且至少提供一个。`StateDeltaSchema` 继续作为领域校验的唯一事实源，并补充：

- `entity_id` 非空；
- `chapter_summary` 归属：commit 时以工具参数 `chapterId` 为权威，`data.chapter_id` 省略/空串回落，非空且不一致则整批拒绝；
- `tension` create/update 要求 0–10 的数值 `level`，删除动作按章删除；
- `timeline` 仅允许 create 且要求非空 `event`；
- 上述校验在打开事务前完成；错误使用 Zod 可读格式化并带条目索引与字段路径。提交逻辑不再在无效 `tension`/`timeline` 上 `break` 静默跳过。

工具描述与 pipeline 提示词改为直接传 `delta` 数组；`observer` 提示词说明 `chapter_summary.data.chapter_id` 可省略并由提交端回填。`persistStateDelta` 旧入口不传 `data.chapter_id` 时也走同一回落逻辑。

**替代方案**：把全部 delta 组合结构直接搬进工具 Schema 的 10 路判别联合——会与现有 Zod 领域模型重复且维护成本高；仅优化错误文案而保留裸字符串——无法阻止模型再次把对象当数组或字符串化。

### D4：`save_novel_settings` 用判别联合暴露字段级 Schema

将 `settings` 数组项改为 7 类设定的 Effect `Schema.Union`，每类 `data` 使用 `Schema.StructWithRest`：已知字段进入模型可见 JSON Schema，必填字段标记为必填（character.name；world_entry.category/title/content；plot_thread.title；foreshadowing.content；volume.title；relationship.type），仍允许扩展字段。执行层保留 `validateSettingStructures` 与 `settingTextFormatError`，继续提供中文业务错误、分类白名单与纯文本/分段校验。字段类型错误在宿主解码期即被拦截并携带路径；直接调用 execute 仍走原有业务校验。

**替代方案**：继续使用开放 `Record`——模型看不到必填字段，近期 11 类结构错误会持续；完全关闭扩展字段——可能拒绝既有 profile/档案扩展与未来字段。

### D5：角色保护失败指引统一到 `manage_characters`

仅修正 `delete_setting` 的描述与两条保护失败文本，指向 `manage_characters`（`status="departed"`，主角先调整 role 再退场），不新增专用退场工具。`update_setting` 支持类型保持不变，避免扩大旧 API 的职责。

### D6：章节类工具接入会话绑定归属解析

`chapterTools`、`outlineTools` 中相关工具统一使用已有的 `resolveSessionNovel`（自有绑定 → 单书懒绑定 → 父链继承）：

- 解析顺序：显式 `novel_id` 优先，其次 `resolveSessionNovel`；
- 仍无法解析时返回带 `list_novels`/绑定指引的 `param_error`，不猜测；
- `update_chapter`、`read_chapter_content`、`read_chapter_outline`、`list_chapters` 的 `novel_id` 改为可选；按 `chapter_id` 查询时必须同时限定解析出的 `novel_id`，跨书返回 `chapter_not_found`；
- 章节工具改为工厂 `createChapterTools(deps)` 以注入 `SessionDomain`，与 outline/review/arcs 等既有 V2 工具一致。

**替代方案**：仅凭全局唯一 `chapter_id` 直接查询——会破坏“跨小说章节标识视为不存在”的归属边界；让 director 提示词强行传 `novel_id`——无法覆盖子代理与用户直接工具调用。

### D7：`save_chapter_techniques` 支持章节序号寻址

该工具新增可选 `chapter_number`（`IntegerInput`），要求与 `chapter_id` 至少提供其一；同时提供时必须指向同一章。小说归属沿用 D6 的显式 → 会话绑定 → 单书顺序。`techniqueTools` 改为工厂注入 `SessionDomain`，以使用父链继承；错误文本继续引导 `list_chapters` 与 `import_split_commit`，并补充可用 `chapter_number` 的提示。

### D8：评审维度枚举与共享常量对齐

`CONTINUITY_DIMENSIONS` 保持唯一来源并收窄为只读字面量元组；`submit_chapter_review` 的 `dimension` 使用该枚举生成 Effect Schema 枚举。运行时白名单检查保留用于直接 execute 调用，但正常工具链路在解码期拒绝自造维度且 JSON Schema 直接展示合法值。

## Risks / Trade-offs

- [给限制型 agent 新增大量显式 `deny` 规则导致维护成本] → 用共享工具全集 + 同步测试保证新增工具必须显式审查；`allow`/`ask` 集按 agent 集中声明。
- [精确权限闸门会让自定义 agent 的 `*: allow` 不再静默调用未知插件工具] → 这是既有规格要求的安全默认；可通过精确规则或 always allow 批准。
- [类型化 Schema 将部分错误提前到宿主解码阶段，错误文案与旧 `param_error` 不同] → 保留执行层校验并测试两层路径；两者都在写入前失败且带字段路径。
- [整批拒绝单个无效 delta 会减少部分成功] → 状态提交必须原子且不静默丢数据；错误一次列出全部问题，便于模型一次修正。
- [将章节/技法工具改为工厂涉及装配点] → 与既有 review/outline 工厂一致；通过会话绑定、跨书与旧调用方测试覆盖。
- [权限清单可能与工具注册表漂移] → 增加常量与 `createNovelWriterTools` + `tool_insight` 的集合断言，并覆盖每类 agent 的关键权限断言。

## Migration Plan

无数据库表结构或持久化格式迁移；既有小说、章节、设定与技法数据保持不变。旧 `delta_json` 输入与不带 `chapter_number` 的技法调用保持兼容。上线前按受影响包运行聚焦测试、`bun typecheck` 与 oxlint；用户人工冒烟通过后再执行全量回归、OpenSpec 归档与合并。回滚时 revert 代码提交即可，不涉及数据回滚。
