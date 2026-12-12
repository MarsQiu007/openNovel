# Spec Delta

## MODIFIED Requirements

### Requirement: 整理计划必须先通过 dry run

系统 SHALL 提供 `organize_settings` 的 `dry_run` 动作，接受结构化、版本化的 `plan` 对象，MUST NOT 要求 agent 将计划序列化为字符串参数。版本 1 计划 SHALL 只允许针对 world_entry 执行 `update`、`merge` 和 `delete` 操作；每个操作 SHALL 指向已存在条目并附带原因。跨实体能力由版本 2 计划扩展。`dry_run` SHALL 校验操作类型、字段白名单、条目存在性、ID 冲突、分类白名单、纯文本与分段约束、merge 源目标关系，以及 merge 源与 delete 目标的活跃引用冲突。校验通过前 SHALL 不修改任何数据。既有持久化计划文档与序列化导出 SHALL 继续按相同版本格式可读。

#### Scenario: 校验合法整理计划

- **WHEN** 计划只包含有效的 world_entry 更新、合并或删除操作，且所有文本满足纯文本和分段规则
- **THEN** `dry_run` 返回通过状态、操作数量、受影响条目和每条操作的影响预览，不写入数据库

#### Scenario: 拒绝危险或无效计划

- **WHEN** 计划引用不存在的条目、重复使用同一 ID、merge 目标与源重叠、写入 Markdown、使用超长单段文本、merge 源仍被活跃引用，或删除仍被章节引用的条目
- **THEN** `dry_run` 返回失败状态和逐条错误，不写入数据库

#### Scenario: 旧字符串计划参数不再执行

- **WHEN** agent 只提供旧字符串计划参数而没有结构化计划对象
- **THEN** 工具返回契约错误且不修改数据，既有已保存计划文档仍可由对应读取路径使用

### Requirement: 跨实体计划使用版本化结构

跨实体整理计划 SHALL 使用版本 2 的结构化 `plan` 对象，每个操作 SHALL 显式声明实体类型。版本 1 计划 SHALL 继续按 world_entry 解析以保持兼容。`dry_run`、`stage`、`batch` 与 `apply` SHALL 使用同一结构化计划事实源，并校验实体类型、字段白名单、条目存在性、ID 冲突、merge 源目标关系、活跃引用冲突和文本格式；校验通过前 SHALL 不修改数据。计划文档序列化与反序列化 SHALL 保持版本 1/2 兼容。

#### Scenario: 校验版本 2 计划

- **WHEN** 计划包含显式 entity_type 的合法 update、merge 或 delete 操作
- **THEN** `dry_run` 返回跨实体影响预览和通过状态，不写入数据库

#### Scenario: 拒绝混合或未知实体类型

- **WHEN** 版本 2 操作缺少 entity_type、包含不支持的实体类型，或引用不属于目标小说的条目
- **THEN** `dry_run` 返回逐条错误，不写入数据库

#### Scenario: 继续兼容版本 1 计划

- **WHEN** agent 提交结构化旧版本 1 计划且没有声明其他实体类型
- **THEN** 系统按 world_entry 规则校验并保持原有行为

#### Scenario: 各动作共享同一计划校验

- **WHEN** 同一结构化计划依次用于 dry-run、stage、batch 或 apply
- **THEN** 各动作复用相同版本与业务校验结果语义，用户确认、白名单和暂存差异保持既有规定
