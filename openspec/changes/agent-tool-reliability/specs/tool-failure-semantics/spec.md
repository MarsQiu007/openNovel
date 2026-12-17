# Spec Delta

## MODIFIED Requirements

### Requirement: 章节更新支持序号寻址与归属限定

update_chapter SHALL 支持章节标识与章节序号二选一寻址（与章节内容读取工具一致）；章节查询 SHALL 限定当前小说归属，跨小说的章节标识 MUST 视为不存在。小说归属按显式 novel_id → 会话绑定书籍（含父会话链继承）→ 单书兜底解析；无法唯一解析归属时 SHALL 以失败返回并指引提供 novel_id 或绑定书籍。

#### Scenario: 按序号更新章节

- **WHEN** 库内仅一书，调用 update_chapter 只提供章节序号与要更新的字段
- **THEN** 对应序号的章节被更新

#### Scenario: 会话已绑定书籍时按序号更新

- **WHEN** 书库存在多本小说且调用会话已绑定其中一本，调用 update_chapter 未传 novel_id 但提供章节序号
- **THEN** 工具在会话绑定的书籍内按序号更新章节

#### Scenario: 跨小说章节标识不命中

- **WHEN** 调用 update_chapter 传入属于同库其他小说的章节标识
- **THEN** 返回章节不存在的失败结果，不误改他书章节

#### Scenario: 多书项目未提供小说标识

- **WHEN** 书库存在多本小说、调用会话未绑定书籍且调用 update_chapter 未提供 novel_id
- **THEN** 返回失败结果，失败文本指引提供 novel_id、绑定书籍或先列举小说

## ADDED Requirements

### Requirement: 章节读取与列举工具共享会话归属解析

`list_chapters`、`read_chapter_content` 与 `read_chapter_outline` SHALL 将 `novel_id` 作为可选参数，并按显式 `novel_id` → 会话绑定书籍（含父链继承）→ 单书兜底的同一顺序解析归属。无法唯一解析时 MUST 失败并给出绑定或传参指引；章节查询 SHALL 限定在解析出的书籍内，跨小说章节标识 MUST 视为不存在。

#### Scenario: 会话绑定后省略 novel_id 读取正文

- **WHEN** 多书项目的会话已绑定书籍，agent 调用 `read_chapter_content` 只提供 `chapter_number`
- **THEN** 工具在该绑定书籍内定位并返回章节正文

#### Scenario: 省略 novel_id 读取章纲与列举章节

- **WHEN** 单书项目或已绑定会话调用 `read_chapter_outline` 或 `list_chapters` 且不传 `novel_id`
- **THEN** 工具在解析出的当前书籍内返回章纲或章节列表

#### Scenario: 多书且会话未绑定

- **WHEN** 项目含多本书、会话未绑定书籍且调用方未传 `novel_id`
- **THEN** 工具返回可操作的归属解析失败，指引提供 `novel_id` 或绑定书籍，不误读其他书

#### Scenario: 显式 novel_id 限定归属

- **WHEN** 调用方显式传入 `novel_id` 与属于另一本书的 `chapter_id`
- **THEN** 工具按章节不存在失败，不返回他书正文或章纲
