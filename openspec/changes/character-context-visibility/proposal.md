# Proposal

## Why

角色信息即使已经写入 `characters` 表，也不保证能进入 LLM 写作上下文，用户会遇到「角色明明落库了，LLM 还是找不到」：

1. `assembleSnapshot` 的 P1 活跃角色只收最新 `character_states.active=1` 的角色，而回退选取（主角优先/最多 8 人/1500 token）只在整本书没有任何活跃角色时才触发。只要书里已有任意一个有活跃状态的角色，没有 `character_states` 行的新角色（手动新建、设定入库新建、拆章新建）就永远进不了活跃角色段，也没有任何提示。
2. `assembleWriterSnapshot` 在章纲/focus 提到任意角色时，会把 `activeCharacters` 硬过滤为仅保留被提及角色，未提及的活跃角色连同描述、五维档案、位置/情绪/状态一起从快照消失。
3. 会话级系统注入段 `renderSnapshotSection` 只渲染活跃角色，不渲染全量角色白名单；全量白名单只在 `assemble_context_snapshot` 工具输出中出现，且每行只有名字与称谓、不含设定内容。
4. `context-source.ts` 的快照在会话中途更新时只输出一行「快照已更新，请调用 assemble_context_snapshot」通知，不重渲角色信息；刚落库的角色对当前会话不可见。
5. AI 拆章逐章流程先 `import_split_commit`（写章节记忆与角色状态）再 `save_novel_settings`（创建新角色），导致本章新角色在写状态时尚未建档而被跳过；下一章其他角色有状态后，这些新角色又被第 1 条门禁永久排除。

## What Changes

- **活跃角色并集模型**：`assembleSnapshot` 在已有 `active=1` 状态角色的同时，补充「从未有过任何 `character_states` 行的未退场角色」（主角优先、档案完整度、创建时间排序，受剩余 8 人 / 1500 token P1 预算约束）；全书无活跃状态时保持既有全量回退；最新状态明确为 `active=0` 的角色与已退场角色不因回退进入活跃列表。
- **章纲提及软优先**：`assembleWriterSnapshot` 不再硬删未被章纲/focus 提及的活跃角色，改为把被提及角色排到前面（预算裁剪时优先保留），其余活跃角色保留在后。
- **会话级注入角色白名单**：`renderSnapshotSection` 增加窄体「角色名单」段（正式名 + 称谓别名 + 活跃/章纲相关标记，过滤已退场角色），并提示完整设定可调用工具查询。
- **角色变化全量重渲**：`context-source` 的 `NovelContextValue` 增加角色签名（activeCharacters + 角色白名单 + 已退场角色），角色信息变化时 `renderUpdate` 全量重渲快照；仅非角色快照内容变化时维持增量通知。
- **拆章步骤顺序修正**：director 的 AI 拆章逐章流程改为「组章 → 清洗 → 设定入库（`save_novel_settings`）→ 落章（`import_split_commit` 携 `chapter_memory`）→ 技法入库（`save_chapter_techniques`）」，使落章事务内的 `character_states` 能解析到本章新角色；设定入库幂等可重入。

**非目标（Non-Goals）**：

- 不改变 `character_states` 的语义（`active=0` 即显式非活跃），不自动为已退场角色建立状态。
- 不把未解析的 `chapter_memory.character_states` 名字自动新建为角色（建档仍由 cleaner 设定/用户显式确认完成）。
- 不引入新的数据库表或迁移。
