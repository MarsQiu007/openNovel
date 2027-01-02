# Proposal

## Why

`import-continuation-consistency` 已建立 `profile.extensions.aliases` 与统一解析 `resolveCharacterByNameOrAlias`，但全仓仍有若干读写入口按 `CharacterTable.name` 精确匹配，且角色抽取缺少命名契约；这些缺口会让「同一角色多个称呼」再次产生重复角色、错误关系、误报审计或把正式名覆盖成称谓：

- 高危：`commitState` 的 observer `relationship` delta 端点（`char_a_id/char_b_id`）从未经过别名/名字解析；`character` `update` 用别名命中真实角色后会把 `characters.name` 覆盖为别名；`setting-review-candidates` 的候选接受/合并/关系端点按精确名查重或直接插入，异名候选会重复建档；`create_relationship` 工具只认 UUID 或正式名。
- 中危：`plan_story_arc` / `record_arc_beat` / `arc-backfill` 只认正式名；`search_settings` / `list_settings` / `check_novel_settings` 不显眼或不支持别名；`detectKinshipEntityDrift` / `selectProtectedRelationships` / `findTicMissings` 只按正式名匹配；`manage_characters` 真正改名时不保留旧名为别名；`check_settings_consistency` / `lint_settings` 不检测共享别名、别名撞正式名、泛称角色名。
- 根因：AI 拆章 `cleaner`、`observer` 与快速拆章「单读三产出」子代理的提示词没有任何命名契约；`observer` 还要求 `name` 与原文逐字一致，导致「母亲」「老师」「掌柜」「那人」等裸泛称直接变成角色 `name`。
- 低危：`archive` 休眠角色查询、`baseline` 蒸馏提示词、删除角色时记忆事实回收未包含别名。

## What Changes

- **统一所有角色引用入口走别名解析**：observer relationship 端点、候选接受/合并/关系端点、`create_relationship`、弧光工具与回填统一使用 `resolveCharacterByNameOrAlias` / `resolveCharacterReference` / `buildCharacterNameAliasIndex`；`commitState` 的 character update 用别名命中时不得改正式名（仅真正新名才改名）；`manage_characters` 改名时自动把旧正式名写入 `aliases`。
- **命名契约与泛称守卫**：三处抽取提示词新增「本名/全名 > 代号/绰号 > 特定化称谓（如「大国母亲」「安老师」）；裸泛称（母亲、父亲、老师、掌柜、那人、女子、老人、少年等）不得作为角色正式名；能唯一归属既有角色则写 `aliases`，不能则不入正式角色（候选/待定）」；在 `save_novel_settings` / `manage_characters` / 候选接受与合并 / `commitState` 建档前增加确定性泛称守卫（已存在/唯一别名命中照常复用）。
- **工具可见性与审计别名感知**：`search_settings` 搜索命中 `profile.aliases`；`list_settings` 角色行展示称谓；`check_novel_settings` 单独渲染「称谓：…」；`detectKinshipEntityDrift`、`selectProtectedRelationships`、`findTicMissings` 识别别名；`arc-backfill` 名称索引纳入别名。
- **别名体检**：`check_settings_consistency` / `lint_settings` 报告泛称角色名、多角色共享同一别名、别名撞另一角色正式名（仅告警不自动修改）。
- **低危补齐**：`archive` 休眠角色查询与 `baseline` 蒸馏提示词包含别名；删除角色时 `memory_fact.entity_hint` 命中别名也一并 retired。

**非目标（Non-Goals）**：

- 不自动合并现有重复角色（合并仍须 `deduplicate_characters` 候选确认或收件箱 merge 草案确认）。
- 不新增数据库表/列，继续复用 `profile.extensions.aliases`。
- 不在本变更改造角色管理 UI（面板别名编辑作为后续独立 UI 变更）。
