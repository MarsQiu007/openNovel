# session-context-compaction Delta

## Purpose

确保压缩后的模型历史保留最近原文与工具交互结构，同时不把历史工具操作伪装成可模仿的普通文本调用格式。

## ADDED Requirements

### Requirement: 压缩历史使用原生最近消息

系统 SHALL 在完成压缩时保留最近原文尾部的可定位边界，并在后续 provider 请求中按「压缩摘要、原生最近消息、压缩后新消息」的顺序提供历史。原生最近消息中的工具交互 MUST 保持结构化 `tool-call` / `tool-result` 形式，系统 MUST NOT 把序列化工具调用尾部作为普通 user 文本注入 provider 请求。

#### Scenario: 新压缩后的首个 provider 请求

- **WHEN** 一次前台压缩或后台候选压缩完成且最近原文尾部边界有效
- **THEN** 后续 provider 请求先包含压缩摘要，再按原顺序包含最近消息，最后包含压缩后的新消息
- **AND** 最近消息中的工具调用和结果保持原生结构，而不是 `[Assistant tool call]: ...` 等普通文本

#### Scenario: 没有尾部起点的旧压缩记录

- **WHEN** 当前有效压缩记录来自不支持尾部边界的旧版本
- **THEN** provider 请求包含该记录的摘要与压缩后的新消息
- **AND** 系统不注入旧记录中的序列化尾部，也不因缺少边界而使历史加载失败

#### Scenario: 尾部起点或消息无法解析

- **WHEN** 压缩记录保存的尾部起点不存在、越界、不能定位到当前会话的原始消息，或尾部中存在无法按当前 Schema 解码的消息
- **THEN** 系统安全降级为仅摘要与压缩后新消息
- **AND** 系统不反序列化文本伪调用、不重复消息且不阻断会话

#### Scenario: 压缩前的系统上下文更新

- **WHEN** 原生最近消息范围内存在已被新 Context Epoch 取代的压缩前系统上下文更新
- **THEN** 这些旧系统消息不随原生尾部重新进入 provider 请求
- **AND** 其他符合条件的用户、助手与工具消息仍按原顺序重放

#### Scenario: 用户读取公共消息时间线

- **WHEN** 用户或客户端经公共消息接口读取压缩后的会话
- **THEN** 消息时间线与既有行为一致
- **AND** runner 的原生尾部重放不向公共时间线添加重复消息或改变分页顺序

#### Scenario: 最近消息包含大型工具结果

- **WHEN** 最近消息的序列化摘要文本较小，但原生工具结果、附件或结构化内容体积较大
- **THEN** 尾部选择按原生消息的保守体积应用既有尾部 token 预算，而不是按截断后的摘要文本低估
- **AND** 超出预算的最近消息留在摘要输入中，不通过原生重放使压缩后的请求立即再次超窗

### Requirement: 原生重放历史的上下文水位

系统 SHALL 把完成压缩视为实测用量锚点边界。原生重放的压缩前 assistant usage MUST NOT 代表压缩后的请求前缀；压缩摘要与原生最近消息 MUST 按 provider 实际可见内容恰好估算一次。

#### Scenario: 压缩后尚无新 assistant usage

- **WHEN** 原生尾部中包含带历史 usage 的压缩前 assistant，但压缩后尚未取得新的匹配 assistant usage
- **THEN** 系统不使用该历史 usage 作为实测锚点
- **AND** 当前水位按压缩摘要、实际重放的最近消息和后续新内容保守估算，不重复计入序列化尾部

#### Scenario: 压缩后取得新 assistant usage

- **WHEN** 压缩后已取得与当前 provider、模型和变体匹配的新 assistant usage
- **THEN** 系统按既有规则使用该实测锚点
- **AND** 只继续估算锚点之后尚未被 provider 计量的内容

#### Scenario: 最新完成压缩之后存在未完成操作

- **WHEN** 最新完成压缩之后又出现 queued、running、failed 或 interrupted 压缩操作消息
- **THEN** 这些未完成操作不作为实测锚点边界
- **AND** 系统仍按最新完成压缩之后的有效 assistant usage 与后续内容计算水位

