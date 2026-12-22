# 技法评审闭环(technique-review-loop)

## Purpose

把技法被使用、被评价的结果接回作者的评审与验证：通过对话查看评价依据并给出建议、作者明确确认后转正、把已验证技法固化为写作规范，并让评价与验证过程可观测。

## Requirements

### Requirement: 技法评审对话入口

当作者在对话中表达查看技法库、了解哪些技法有用或询问技法效果等评审意图时，主对话 agent SHALL 通过技法检索与详情读取工具汇总当前书籍的技法及其置信度、使用统计与反馈摘要（实际使用次数、平均评分），并可给出可考虑转正或建议归档的建议；agent MUST NOT 在未获作者明确确认时改变技法状态。

#### Scenario: 汇总技法评价

- **WHEN** 作者说“看看我的技法库，哪些技法有用”
- **THEN** agent 检索当前书籍的技法并读取重点条目详情，按状态、置信度、使用次数与反馈摘要向作者汇报

#### Scenario: 只建议不转正

- **WHEN** 某条 unverified 技法置信度高、反馈好，但作者没有明确确认
- **THEN** agent 只给出可转正的建议，不调用转正工具，技法状态保持 unverified

### Requirement: 作者确认转正

当作者明确确认某条 `unverified` 技法时，主对话 agent SHALL 先定位到唯一技法，再调用转正入口把该技法状态变为 `verified`，并告知转正后的效果（参与统一检索的排序权重）；目标无法唯一确定时 MUST 先向作者澄清；对非 `unverified` 状态的转正请求 MUST 拒绝并说明原因。

#### Scenario: 确认后转正

- **WHEN** 作者明确确认某条 unverified 技法并要求转正
- **THEN** 该技法状态变为 verified，置信度与此前反馈结果保持不变

#### Scenario: 指向不明先澄清

- **WHEN** 作者只说“把这条转正”但无法唯一确定是哪条技法
- **THEN** agent 先列出候选请作者选择，不改变任何技法状态

#### Scenario: 非 unverified 拒绝转正

- **WHEN** 对已 verified、已归档或已退役的技法请求转正
- **THEN** 返回状态冲突并说明原因，技法状态不变

### Requirement: 技法固化为写作规范

当作者明确要求把某条已验证技法固化进写作规范时，主对话 agent SHALL 调用固化入口把该技法写入指定的分层规范文件（全书层或卷层）并将该技法状态置为 `retired`；对未 `verified` 的技法 MUST 拒绝并提示先经作者确认转正。

#### Scenario: 固化成功

- **WHEN** 作者明确要求固化一条 verified 技法到全书规范
- **THEN** 该技法内容追加写入全书规范文件，技法状态变为 retired，不再进入技法候选检索

#### Scenario: 未转正拒绝固化

- **WHEN** 对 unverified 技法请求固化
- **THEN** 返回状态冲突并提示需先经作者确认转正

### Requirement: 评价与验证可观测

系统 SHALL 在每次 auditor 反馈记录时累计 `technique.feedback.recorded` 指标，在结构化精挑校验失败时累计 `technique.curation.invalid`，在转正成功时累计 `technique.verified`，在固化成功时累计 `technique.promoted`；自评报告的创作复盘 SHALL 汇总窗口内的技法使用情况：技法池抽样、精挑入选、校验失败、兜底选择、按需搜索、空结果、注入、反馈条数、实际使用条数及使用率、转正数、固化数；窗口内没有任何技法指标时 SHALL 以暂无数据占位而不是省略该小节。

#### Scenario: 使用率可算

- **WHEN** 窗口内记录了 4 条技法反馈，其中 3 条标记为实际使用
- **THEN** 自评报告的「技法使用」小节显示使用率 75%

#### Scenario: 无数据占位

- **WHEN** 窗口内没有任何技法相关指标
- **THEN** 自评报告仍输出「技法使用」小节并显示暂无数据
