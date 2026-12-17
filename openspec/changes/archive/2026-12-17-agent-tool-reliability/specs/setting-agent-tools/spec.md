# Spec Delta

## MODIFIED Requirements

### Requirement: 结构化批量设定写入

批量设定写入工具 SHALL 接受结构化设定数组，每项显式包含设定类型与数据对象，MUST NOT 要求调用方把数组序列化为 JSON 字符串。工具输入 Schema SHALL 按类型暴露 `data` 的已知字段，并把必填字段标记为必填：character.name、world_entry.category/title/content、plot_thread.title、foreshadowing.content、volume.title、relationship.type。工具 SHALL 在执行任何写入前完成结构与既有业务校验，错误 SHALL 指出具体数组项和字段路径。角色本地引用、关系解析、纯文本、分段、分类与影响面规则 MUST 保持既有行为。

#### Scenario: 合法结构化设定直接写入

- **WHEN** agent 提交包含角色与关系的结构化数组，角色引用和全部字段合法
- **THEN** 工具按既有顺序解析引用并保存，不要求额外 JSON 字符串编码

#### Scenario: 字段错误精确定位

- **WHEN** 数组中某一项的数据字段类型或结构无效
- **THEN** 工具返回该项索引、设定类型和字段路径，不执行该批写入

#### Scenario: 必填字段在模型可见 Schema 中声明

- **WHEN** 模型读取 `save_novel_settings` 的工具 Schema
- **THEN** 各设定类型的已知字段出现在对应 `data` Schema 中，且 character.name、world_entry.category/title/content、plot_thread.title、foreshadowing.content、volume.title、relationship.type 标记为必填

#### Scenario: 缺失必填字段在写入前拒绝

- **WHEN** 某条 world_entry 缺少 category、plot_thread 的 priority 类型错误，或 foreshadowing 把 content 放在 `data` 之外
- **THEN** 调用在写入前失败并定位到对应数组项和字段路径，数据库零写入

#### Scenario: 既有文本与引用保护不变

- **WHEN** 结构化设定包含 Markdown、超长单段、非法分类或无法解析的角色引用
- **THEN** 工具按既有规则拒绝或处理，不因参数结构化绕过业务校验

#### Scenario: 旧字符串参数明确拒绝

- **WHEN** 调用方仍只提供旧的字符串化设定参数
- **THEN** 工具返回明确契约错误且不修改数据，不尝试猜测或二次解析为另一套执行路径

## ADDED Requirements

### Requirement: 角色保护失败的正确恢复指引

当 `delete_setting` 因角色已在章节正文中出场或主角保护而拒绝删除时，失败文本 SHALL 指引调用 `manage_characters` 将状态设为 `departed`（或先调整角色定位再退场），MUST NOT 指引调用不支持 character 的 `update_setting`。指引 SHALL 同时说明退场保留历史章节提及、后续章节不再安排出场。

#### Scenario: 已出场角色不能硬删除

- **WHEN** agent 对已在章节正文出场的角色调用 `delete_setting`
- **THEN** 删除被拒绝，失败文本指引使用 `manage_characters` 的 `status=departed` 退场
- **AND** 失败文本不包含让调用方使用 `update_setting` 修改 character 的指引

#### Scenario: 主角退场保护

- **WHEN** agent 试图按主角保护路径退场或删除主角
- **THEN** 失败文本同样指引通过 `manage_characters` 调整角色定位或状态，不指向 `update_setting`
