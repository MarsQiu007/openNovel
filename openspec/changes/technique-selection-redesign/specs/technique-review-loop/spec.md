# Spec Delta

## MODIFIED Requirements

### Requirement: 评价与验证可观测

系统 SHALL 在每次 auditor 反馈记录时累计 `technique.feedback.recorded` 指标，在结构化精挑校验失败时累计 `technique.curation.invalid`，在转正成功时累计 `technique.verified`，在固化成功时累计 `technique.promoted`；自评报告的创作复盘 SHALL 汇总窗口内的技法使用情况：技法池抽样、精挑入选、校验失败、兜底选择、按需搜索、空结果、注入、反馈条数、实际使用条数及使用率、转正数、固化数；窗口内没有任何技法指标时 SHALL 以暂无数据占位而不是省略该小节。

#### Scenario: 使用率可算

- **WHEN** 窗口内记录了 4 条技法反馈，其中 3 条标记为实际使用
- **THEN** 自评报告的「技法使用」小节显示使用率 75%

#### Scenario: 无数据占位

- **WHEN** 窗口内没有任何技法相关指标
- **THEN** 自评报告仍输出「技法使用」小节并显示暂无数据
