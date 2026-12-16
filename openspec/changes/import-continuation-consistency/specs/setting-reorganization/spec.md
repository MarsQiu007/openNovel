# Spec Delta

## MODIFIED Requirements

### Requirement: 角色与关系合并复用安全策略

character merge SHALL 复用与 `deduplicate_characters` 显式合并一致的单事务合并：非破坏合并描述与五维档案（保留目标非空维度与代表台词）、把源角色正式名及其原别名写入目标 `profile.extensions.aliases`、迁移角色状态（同章冲突保留目标行）、人物关系（清理合并产生的自环与重复边）、弧光目标、地图图钉（同图冲突保留目标图钉）、实体引用、待更新项、记忆事实、描述历史、候选设定与整理草案引用，随后删除源条目并返回保留与删除 ID。character merge SHALL 允许异名同指合并；异名合并 SHALL 携带非空身份依据（reason 说明同指关系），且 SHALL 仅经用户确认（收件箱审阅或 apply 运行时确认）后执行，MUST NOT 自动合并。relationship merge SHALL 只允许合并相同角色对和关系类型的条目。显式提供的目标描述短于任一原始描述时 SHALL 拒绝执行；主角不得作为被删除源；已出场角色 SHALL 允许作为合并源（引用全量迁移）。

#### Scenario: 合并重复角色

- **WHEN** 两个同名 character 的描述包含互补段落，计划指定其中一个为目标
- **THEN** `apply` 合并独立段落、重定向关系和引用，删除源角色并返回结果

#### Scenario: 异名同指角色经确认合并

- **WHEN** 「大国母亲」「安老师」已出场且与「安香茹」同指，计划以「安香茹」为目标、reason 说明同指依据，草案经用户在收件箱批准
- **THEN** 源角色的状态、关系、弧光目标与图钉迁移至「安香茹」，其正式名写入目标 aliases，源角色行被删除

#### Scenario: 合并重复关系

- **WHEN** 两条 relationship 的角色对和类型相同，计划指定目标和源
- **THEN** `apply` 合并描述、删除源关系并返回保留与删除 ID

#### Scenario: 拒绝不同身份的合并

- **WHEN** character 目标与源名称不同且 reason 为空，或 relationship 目标与源的角色对、类型不同
- **THEN** `dry_run` 和 `apply` 都拒绝该操作

#### Scenario: 保护已出场角色

- **WHEN** merge 源或 delete 目标是主角，或 delete 目标仍被章节正文引用、已出场
- **THEN** `dry_run` 返回保护或引用冲突，`apply` 不删除该条目；已出场的非主角 character 作为 merge 源时允许合并并全量迁移引用
