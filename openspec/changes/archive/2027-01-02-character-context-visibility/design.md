# Design

## Context

角色进入 LLM 上下文有两条通道：`context-source.ts` 的会话级系统注入（`renderSnapshotSection(loadNovelSnapshot(...))`）和 `assemble_context_snapshot` 工具输出（`formatSnapshotToolOutput(assembleWriterSnapshot(...))`）。`assembleSnapshot` 负责 P1 活跃角色，`recall.ts` 负责按章纲/focus 过滤与排序，`budget.ts` 负责 P1 1500 token 裁剪。

## Decisions

### D1：活跃角色并集模型（`context.ts`）

- `assembleSnapshot` 遍历未退场角色时同时收集两类：最新状态 `active=1` 的进 `activeCharacters`；**从未有过任何 `character_states` 行**的进 `statelessCharacters` 候选。
- 若 `activeCharacters` 为空，沿用既有 `selectFallbackActiveCharacters(presentCharacters)` 全量回退（覆盖「状态全部非活跃」的书）。
- 若 `activeCharacters` 非空且存在 `statelessCharacters`，调用 `selectStatelessActiveCharacters(statelessCharacters, activeCharacters)`：按主角优先 → 档案完整度 → 创建时间 → ID 排序，在剩余人数（`FALLBACK_ACTIVE_CHARACTER_LIMIT - activeCharacters.length`）与剩余 P1 1500 token 预算内追加，位置/情绪/状态留空由渲染层省略。
- 有状态但最新 `active !== 1` 的角色不回退（尊重显式非活跃），已退场角色不参与。

### D2：章纲提及软优先（`recall.ts`）

- 原实现：`mentioned.characterIds.length > 0` 时 `raw.activeCharacters = raw.activeCharacters.filter(mentionedNames.has(name))`，未提及的活跃角色被硬删。
- 新实现：`[...mentionedActive, ...otherActive]`——被提及角色排前（后续 `applyBudget` 的 P1 截断按顺序保留），未提及的活跃角色仍保留在后。
- `mentioned.characterIds` 仍用于 P5 受保护关系选择与角色绑定视图（保持既有语义不变）。

### D3：系统注入段角色白名单（`tools/context-render.ts`）

- `renderSnapshotSection` 在【活跃角色】与【已退场角色】之后追加【角色名单】窄体段：每行 `- 角色名（称谓：…；章纲相关）`，过滤掉已退场角色（已有独立段）。
- 数据来自 `snapshot.characterBindingView.characters`（全量角色含称谓别名）。段尾附一行提示：完整描述/档案/状态请调用 `assemble_context_snapshot`。

### D4：角色变化全量重渲（`context-source.ts`）

- `NovelContextValue` 增加可选 `charactersKey: string`：由 `activeCharacters`（name/role/description/profile/aliases/location/mood/summary）+ `characterBindingView.characters`（name/aliases）+ `aliasBindings`/`ambiguousAliases` + `departedCharacters` 拼接生成；不含随章纲变化的 `outlineRelevant`/`active` 标记，避免章纲变更误触发全量重渲。
- `renderUpdate` 中：`mode/soul/novelId` 或 `charactersKey` 变化时全量重渲（计 full）；仅其他快照内容变化时维持一行 `SNAPSHOT_UPDATED_NOTICE`（计 incremental）。
- 现有埋点测试中两侧均无 `charactersKey`（undefined === undefined），行为保持，不破坏既有断言。

### D5：拆章设定入库先于落章（`agents/director.ts`）

- 现行步骤：a 组章 → b 清洗 → c 落章（`import_split_commit` + `chapter_memory`）→ d 设定/技法入库。
- 新步骤：a 组章 → b 清洗 → c 设定入库（`save_novel_settings`，sufficient=true）→ d 落章（`import_split_commit` 携 `chapter_memory`）→ e 技法入库（`save_chapter_techniques`）。
- 原因：`import_split_commit` 事务内 `persistChapterMemoryTx` 按角色名解析 `character_states`；角色先落库后，本章新角色就能写入 active=1 状态。设定入库本身按正式名/唯一别名合并、幂等可重入。

## Risks / Trade-offs

- [活跃角色段变大导致 P1 预算压力] → 无状态角色只在剩余预算内追加，`applyBudget` 仍做 1500 token 最终裁剪；活跃状态角色排前优先保留。
- [角色名单段增加系统注入 token] → 每角色仅一行名字+称谓，不含描述/档案，且段尾引导按需调用工具。
