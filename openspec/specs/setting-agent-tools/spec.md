# setting-agent-tools Specification

## Purpose

补全设定的 agent 工具：AI 可读取单条设定全文、按关键词搜索设定内容，消除盲改设定和无法定位设定内容的能力缺口。

## Requirements

### Requirement: AI 可读取单条设定全文

系统 SHALL 提供 read_setting 工具，接受 novel_id、entity_type 和 entity_id，返回该条目的完整字段内容（包括 content/description 等长文本字段）。覆盖 character / world_entry / plot_thread / foreshadowing / volume / relationship 六种类型。

#### Scenario: 读取世界观条目全文

- **WHEN** AI 调用 read_setting 并传入有效的 novel_id、entity_type=world_entry、entity_id
- **THEN** 工具返回该条目的 category、title 和完整 content

#### Scenario: 读取不存在的条目

- **WHEN** AI 调用 read_setting 并传入不存在的 entity_id
- **THEN** 工具返回明确的错误信息（"记录不存在"），不抛出异常

#### Scenario: 传入不支持的实体类型

- **WHEN** AI 调用 read_setting 并传入不支持的 entity_type 值
- **THEN** 工具返回类型不支持错误，列出支持的类型列表

### Requirement: AI 可按关键词搜索设定内容

系统 SHALL 提供 search_settings 工具，接受 novel_id、query（关键词）和可选的 entity_type 过滤，返回标题或内容匹配关键词的条目列表（含条目 ID、类型、标题和上下文片段）。

#### Scenario: 搜索世界观条目内容

- **WHEN** AI 调用 search_settings 传入 novel_id 和 query="爵位"
- **THEN** 工具返回所有 title 或 content 中包含"爵位"的条目，每条附带条目 ID、分类、标题和关键词出现的上下文片段（前后各 50 字符）

#### Scenario: 按类型过滤搜索

- **WHEN** AI 调用 search_settings 传入 entity_type=character 和 query
- **THEN** 工具仅在 character 表中搜索 name 和 description 字段

#### Scenario: 无匹配结果

- **WHEN** AI 调用 search_settings 但没有条目匹配关键词
- **THEN** 工具返回空结果列表和提示信息，不报错

#### Scenario: 空关键词

- **WHEN** AI 调用 search_settings 传入空字符串或仅含空白的 query
- **THEN** 工具返回参数校验错误，提示 query 不能为空

### Requirement: 分析设定路由包含确定性扫描

当用户请求"分析设定"时，director SHALL 同时调用 lint_settings 获取机器检测的结构化问题清单（非标准分类、空字段、跨分类同标题），并调用 check_novel_settings 拉取全量设定概览供 LLM 评析。最终报告 SHALL 区分两类来源。

#### Scenario: 分析设定同时运行两个扫描

- **WHEN** 用户说"分析设定"
- **THEN** director 先调用 lint_settings 获取结构问题，再调用 check_novel_settings 拉取全量概览
- **THEN** 合并两者的发现，标注每个问题的来源（结构扫描 / LLM 评析）

#### Scenario: 结构问题可直接修复

- **WHEN** 分析报告中 lint_settings 检出的结构问题被用户确认需要修改
- **THEN** director 可用 rename_world_category 批量归类或 update_setting / delete_setting 精修，无需额外扫描

#### Scenario: LLM 评析问题需进一步确认

- **WHEN** 分析报告中 LLM 评析发现的问题不在 lint_settings 的问题列表中
- **THEN** director 在报告中标注该问题为"内容判断，未经结构扫描验证"

### Requirement: AI 可创建和跟踪设定批注

系统 SHALL 提供目标参数化的统一批注工具 `annotate`、`list_annotations`、`resolve_annotation` 和 `report_annotation_execution`，设定批注通过目标类型 world_entry 操作。AI 创建批注 SHALL 只使用真实 world_entry ID 和真实原文锚点；列表 SHALL 返回状态、锚点、引用文本和评论；解决 SHALL 只允许 open、resolved、wontfix、applied；执行回填 SHALL 校验轮次存在。工具描述和 director 提示词 SHALL 禁止虚构 ID、绕过执行轮次、自动删除设定或写入 Markdown。

#### Scenario: AI 创建设定批注

- **WHEN** AI 调用 `annotate` 并传入目标类型 world_entry、真实条目 ID、锚点和评论
- **THEN** 系统保存 source=ai 的 open 批注并返回批注 ID

#### Scenario: AI 查询批注

- **WHEN** AI 调用 `list_annotations` 按 world_entry 目标与状态过滤
- **THEN** 工具返回匹配批注的 ID、段落索引、偏移量、引用文本、评论、替换建议和状态

#### Scenario: AI 标记批注状态

- **WHEN** AI 调用 `resolve_annotation` 把批注标记为 wontfix
- **THEN** 系统更新状态并返回新状态

#### Scenario: AI 回填执行结果

- **WHEN** AI 调用 `report_annotation_execution` 传入有效轮次、completed 或 failed 状态和结果摘要
- **THEN** 系统更新轮次并返回回填结果

#### Scenario: 拒绝虚构批注或轮次

- **WHEN** AI 使用不存在的 world_entry ID、批注 ID 或执行轮次 ID
- **THEN** 工具返回明确错误，不创建或修改数据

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

### Requirement: 角色保护失败的正确恢复指引

当 `delete_setting` 因角色已在章节正文中出场或主角保护而拒绝删除时，失败文本 SHALL 指引调用 `manage_characters` 将状态设为 `departed`（或先调整角色定位再退场），MUST NOT 指引调用不支持 character 的 `update_setting`。指引 SHALL 同时说明退场保留历史章节提及、后续章节不再安排出场。

#### Scenario: 已出场角色不能硬删除

- **WHEN** agent 对已在章节正文出场的角色调用 `delete_setting`
- **THEN** 删除被拒绝，失败文本指引使用 `manage_characters` 的 `status=departed` 退场
- **AND** 失败文本不包含让调用方使用 `update_setting` 修改 character 的指引

#### Scenario: 主角退场保护

- **WHEN** agent 试图按主角保护路径退场或删除主角
- **THEN** 失败文本同样指引通过 `manage_characters` 调整角色定位或状态，不指向 `update_setting`
