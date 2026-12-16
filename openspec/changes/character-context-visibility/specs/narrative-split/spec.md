# Spec Delta

## ADDED Requirements

### Requirement: 拆章设定入库先于落章状态写入

AI 拆章逐章处理中，cleaner 产出且 `sufficient=true` 的设定条目（含新角色与称谓别名）SHALL 在 `import_split_commit` 落章之前经 `save_novel_settings` 入库，使落章同事务写入的 `chapter_memory.character_states` 与 `profile_clues` 能解析到本章新建角色并落库角色状态；技法入库因需要章节 ID SHALL 保持在落章之后。设定入库 SHALL 幂等（按正式名/唯一称谓别名合并），落章失败重试 MUST NOT 重复创建角色或设定条目。

#### Scenario: 首章新角色落章即带状态

- **WHEN** 第 1 章 cleaner 产出一条 sufficient=true 的新角色设定与包含该角色的 `chapter_memory.character_states`
- **THEN** director 先执行 `save_novel_settings` 再执行 `import_split_commit`，落章后该角色在 `character_states` 中有 active 状态行

#### Scenario: 落章失败重试不重复建档

- **WHEN** 设定入库成功但 `import_split_commit` 首次失败后重试
- **THEN** 重试按精确草稿重放，不重复新建角色或设定条目
