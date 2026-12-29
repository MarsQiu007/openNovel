# session-context-compaction Specification

## Purpose
为长会话提供稳定、可配置且可恢复的上下文压缩能力，使系统能够在 provider 拒绝请求前依据统一水位主动压缩，并让用户在会话中追踪排队、执行、完成、失败与中断的完整过程。

## Requirements

### Requirement: 上下文水位使用实测锚点与未测量后缀
系统 SHALL 使用与当前 provider、模型和变体匹配的最近一次 assistant usage 作为实测锚点，并叠加锚点之后尚未被 provider 计量的内容估算当前水位。系统 MUST NOT 跨不匹配模型复用实测锚点。

#### Scenario: 锚点后出现新工具结果
- **WHEN** 最近一次匹配 assistant 已记录 usage，且其后新增了工具结果或用户输入
- **THEN** 当前水位包含该 assistant 的输入、缓存、输出与推理 token，并包含后续内容的估算值
- **AND** 水位来源标记为实测与估算混合

#### Scenario: 会话切换模型
- **WHEN** 当前模型或变体与最近一条带 usage 的 assistant 不匹配
- **THEN** 系统不使用该 assistant 的实测值代表当前模型水位
- **AND** 系统重新估算当前完整请求，直到取得新的匹配锚点

#### Scenario: 请求上下文发生不兼容变化
- **WHEN** agent、系统上下文或工具定义变化使最近一次 usage 不再代表当前请求前缀
- **THEN** 该实测锚点失效
- **AND** 系统使用当前请求的保守估算

### Requirement: 无实测数据时采用保守估算

系统 SHALL 在没有可靠实测锚点时保守估算完整请求；对中文等非 ASCII 内容 MUST NOT 继续把统一的每 4 字符 1 token 作为唯一估算依据。该保守估算 SHALL 同时作用于自动压缩触发判定、后台候选计划水位、摘要请求超窗预检与溢出缩减阶梯，MUST NOT 仅在客户端水位展示中生效。

#### Scenario: 中文长会话尚无 assistant usage
- **WHEN** 一个接近配置阈值的中文会话首次准备请求 provider
- **THEN** 系统使用不会仅因中文字符密度而明显低估的估算水位
- **AND** 达到阈值时先执行压缩，而不是等待 provider 溢出

#### Scenario: 取得首个匹配实测锚点
- **WHEN** provider 返回当前模型的 assistant usage
- **THEN** 后续水位以该实测值替代旧估算锚点
- **AND** 只继续估算锚点之后的新增内容

#### Scenario: 中文长会话触发自动压缩而非带超窗请求继续

- **WHEN** 无实测锚点或实测锚点之后积累了大量中文正文与工具输出，保守估算已达到触发线
- **THEN** 自动压缩在发送下一次 provider 请求前触发，不因字符数除以 4 的低估而跳过压缩

### Requirement: 客户端与自动压缩共享同一水位

系统 SHALL 向自动压缩决策和客户端提供相同的派生水位、模型窗口、配置阈值与实际触发点，并支持初始读取、更新和重连恢复。自动压缩的阈值判定与后台候选计划 SHALL 复用同一实测锚点与未测量后缀派生结果；既有字符数估算仅可作为上界兜底参与比较，MUST NOT 在实测水位已达触发线时否决压缩。

#### Scenario: 客户端首次打开会话
- **WHEN** 客户端读取一个已有消息和 usage 的会话快照
- **THEN** 快照包含与后端自动压缩决策一致的当前水位和触发点
- **AND** 客户端无需自行推导另一套触发值

#### Scenario: 客户端断开后重新连接
- **WHEN** 客户端错过了若干水位刷新通知后重新读取会话
- **THEN** 系统根据当前会话状态返回最新水位
- **AND** 客户端不依赖补收全部瞬时通知才能恢复显示

#### Scenario: 模型上下文窗口未知
- **WHEN** 当前模型没有可用上下文窗口
- **THEN** 系统明确返回无法计算百分比阈值的状态
- **AND** 不伪造百分比或自动触发点

#### Scenario: 实测锚点已超触发线但字符估算未达线

- **WHEN** 最近一次匹配 assistant 的实测输入与缓存 token 叠加锚点后增量已达到触发线，而请求字符数除以 4 的估算仍低于触发线
- **THEN** 自动压缩按统一派生水位判定达到触发线并先执行压缩

### Requirement: 自动压缩阈值可配置且保留输出空间

系统 SHALL 支持按上下文窗口百分比配置自动压缩阈值，默认在约 85% 时触发；既有固定 token 预留配置 SHALL 保持有效，实际触发点 MUST 为模型输出保留足够空间。模型声明输出上限达到或超过窗口一半时，输出预留 SHALL 封顶为窗口的一半；实际安全触发点 SHALL 为 `window - max(configuredBuffer, min(outputLimit, window/2))`，客户端水位与自动压缩判定 MUST 使用同一触发点。

#### Scenario: 使用默认配置
- **WHEN** 用户未设置压缩预留且模型窗口已知
- **THEN** 系统在默认安全预留对应的约 85% 水位自动压缩
- **AND** 小窗口仍保留系统要求的安全余量

#### Scenario: 用户设置自定义百分比
- **WHEN** 用户将自动压缩阈值设置为指定百分比
- **THEN** 后续会话按该百分比与必要输出空间共同确定实际触发点
- **AND** 设置重新读取后保持同一语义

#### Scenario: 用户阈值接近窗口上限
- **WHEN** 用户配置的阈值无法同时容纳模型输出空间
- **THEN** 实际触发点提前到能够保留输出空间的位置
- **AND** 客户端能够区分配置阈值与实际安全触发点

#### Scenario: 读取既有固定预留配置
- **WHEN** 既有配置使用固定 token 数值表示压缩预留
- **THEN** 系统继续按固定 token 解释该值
- **AND** 不在升级后静默改写为百分比

#### Scenario: 输出上限等于窗口时触发点不归零

- **WHEN** 模型窗口为 1,048,576 token、声明的输出上限同为 1,048,576 token、配置预留为 20,000 token，且当前水位约 57,000 token
- **THEN** 实际安全触发点为 524,288 token，自动压缩 MUST NOT 被触发
- **AND** 客户端水位与自动压缩判定使用同一触发点

#### Scenario: 关闭自动压缩
- **WHEN** 用户关闭自动压缩
- **THEN** 达到阈值不会自动执行压缩
- **AND** 手动压缩仍然可用

### Requirement: 自动压缩在安全边界继续原始输入
系统 SHALL 在首次 provider 调用及每次 continuation 前检查水位，达到阈值时先压缩并重新加载压缩后的历史，再继续原始输入；系统 MUST NOT 截断半个 assistant 响应或重复接纳原始用户输入。

#### Scenario: 首次 provider 调用前达到阈值
- **WHEN** 一个 durable 用户输入已接纳且当前水位达到阈值
- **THEN** 系统先完成压缩，再基于压缩后的投影历史构建原始 provider 请求
- **AND** 原始用户消息只出现一次

#### Scenario: 工具调用后的 continuation 达到阈值
- **WHEN** 工具结果使下一次 continuation 的水位达到阈值
- **THEN** 系统在当前工具交换的安全边界后执行压缩
- **AND** 后续 continuation 使用包含该工具结果的新历史

#### Scenario: 自动压缩成功
- **WHEN** 压缩操作写入完成终态
- **THEN** 原始输入从压缩后的历史继续一次正常 provider turn
- **AND** 不重复调用压缩前已经完成的 provider turn

#### Scenario: 自动压缩失败
- **WHEN** 当前自动压缩进入失败终态
- **THEN** 本轮不继续发送已判定超过安全边界的原始请求
- **AND** 原始 durable 输入保持可追溯

### Requirement: 手动与自动压缩统一排队和去重
系统 SHALL 将手动压缩接入与自动压缩相同的 Session 安全边界；活跃会话中的手动请求 SHALL 排队，同一 Session 的重复活跃请求 SHALL 复用同一操作。

#### Scenario: 会话正在生成时请求手动压缩
- **WHEN** 用户在一个 assistant 响应仍在生成时执行手动压缩
- **THEN** 系统持久化一个排队操作并立即返回其标识
- **AND** 当前 assistant 响应不被半截改写，压缩在下一安全边界开始

#### Scenario: 会话空闲时请求手动压缩
- **WHEN** 用户在会话空闲时执行手动压缩
- **THEN** 系统接纳排队操作并唤醒该会话
- **AND** 无需等待新的用户 prompt 即可开始压缩

#### Scenario: 重复请求与自动触发同时出现
- **WHEN** 同一 Session 已存在排队或运行中操作时又收到手动或自动请求
- **THEN** 系统复用现有操作
- **AND** 不生成第二份摘要或重复改写历史

#### Scenario: 排队请求落在执行退出窗口
- **WHEN** 排队事件提交时会话 drain 正在退出
- **THEN** 持久化排队操作仍会被后续唤醒处理
- **AND** 不会因瞬时唤醒丢失而永久停留在排队中

### Requirement: 后台摘要只暂存候选且可安全回退
系统 SHALL 支持在接近阈值时预生成并暂存候选摘要；候选 MUST NOT 提前改写会话历史，只有达到压缩条件且候选仍有效时才能应用，否则 SHALL 回退到有界前台压缩。

#### Scenario: 水位接近但尚未达到阈值
- **WHEN** 自动压缩和后台摘要均开启且存在可用的同模型实测锚点
- **THEN** 系统可在后台生成一个候选摘要
- **AND** 当前会话继续运行且可见历史保持不变

#### Scenario: 候选仍然有效
- **WHEN** 达到阈值时候选的消息边界、模型和配置仍匹配且新增尾部在允许预算内
- **THEN** 系统等待或应用该候选
- **AND** 不重复生成同一份摘要

#### Scenario: 候选已经失效
- **WHEN** 会话起点、保留边界、模型、配置或新增尾部使候选不再满足应用条件
- **THEN** 系统丢弃或停止该候选
- **AND** 使用当前历史执行一次有界前台压缩

#### Scenario: 后台摘要关闭
- **WHEN** 用户关闭后台摘要但保留自动压缩
- **THEN** 系统不启动提前摘要请求
- **AND** 达到阈值时仍执行自动压缩

#### Scenario: 后台连续失败
- **WHEN** 同一压缩周期的后台摘要连续失败达到系统上限
- **THEN** 系统停止该周期内新的后台尝试
- **AND** 达到阈值时仍允许一次有界前台压缩

#### Scenario: 候选最终未使用
- **WHEN** 一个后台摘要已经产生 provider usage 但因失效而未应用
- **THEN** 该 usage 仍计入会话成本
- **AND** 系统不创建虚假的压缩完成记录

### Requirement: 压缩生命周期持久化且兼容历史消息
系统 SHALL 持久化排队、运行、完成、失败和中断状态及其转换；实时摘要增量 MAY 为瞬时数据，但刷新或重连后 MUST 恢复真实生命周期。历史无状态压缩消息 SHALL 按完成态兼容读取。

#### Scenario: 完整生命周期后刷新
- **WHEN** 压缩依次经过排队、运行和完成
- **THEN** 每个状态转换都有可追溯记录
- **AND** 刷新后显示完成态及其摘要，而不是重新排队

#### Scenario: 运行中重连
- **WHEN** 客户端在压缩运行中断开并重新连接
- **THEN** 客户端恢复运行中状态
- **AND** 即使瞬时摘要增量无法补收，也不会把该操作伪装成完成

#### Scenario: 失败操作被重试
- **WHEN** 用户从一个失败操作发起重试
- **THEN** 系统创建关联到原失败操作的新排队操作
- **AND** 原失败记录保持可追踪

#### Scenario: 读取旧版本压缩消息
- **WHEN** 历史事件或消息只有旧版完成摘要而没有生命周期状态
- **THEN** 系统将其解码为完成态
- **AND** 不要求批量改写既有本地数据

### Requirement: Provider 溢出识别与恢复有明确边界
系统 SHALL 识别已知 provider 的上下文溢出响应并在 assistant 尚未开始时尝试压缩恢复；系统 MUST NOT 在已有 assistant 输出后原样重发被拒绝的请求，也 MUST NOT 把限流或配额错误当作上下文溢出。

#### Scenario: DashScope 返回输入长度错误
- **WHEN** 自动压缩开启且 DashScope 返回包含 `Range of input length should be` 的 HTTP 400
- **THEN** 系统将该失败分类为上下文溢出
- **AND** assistant 尚未开始时进入一次压缩恢复

#### Scenario: Z.ai 返回提示词过长
- **WHEN** Z.ai 返回 `Prompt too long` 或 `Prompt 超长`
- **THEN** 系统将该失败分类为上下文溢出
- **AND** 按相同安全边界处理恢复

#### Scenario: assistant 已经开始输出
- **WHEN** 一个流式请求已经产生 assistant 输出后失败
- **THEN** 系统不原样重发该 provider 请求
- **AND** 保留已有输出与失败状态

#### Scenario: 限流或配额错误
- **WHEN** provider 返回限流、余额或配额错误
- **THEN** 系统不将其分类为可通过压缩修复的上下文溢出

#### Scenario: 自动压缩关闭时发生溢出
- **WHEN** 自动压缩关闭且 provider 拒绝超长请求
- **THEN** 系统不自动执行溢出压缩
- **AND** 用户仍可显式发起手动压缩

### Requirement: 摘要请求缩减与格式重试必须有界

系统 SHALL 在摘要请求自身溢出时逐级缩小输入，并在摘要为空或不符合要求时进行有限纠错；达到重试上限后 MUST 进入失败终态，不得无限重试。首次摘要回复为空正文或缺少约定结构时，系统 SHALL 先发出一次补正请求；补正后仍没有可用摘要 MUST 将压缩标记为失败，且 MUST NOT 用空摘要替换历史。摘要 head 在发送前被判定超出可用窗口时，SHALL 先按同一保守估算缩减至可用预算内再发起摘要，MUST NOT 仅因原始 head 超窗而放弃本次压缩。

#### Scenario: 摘要请求连续溢出
- **WHEN** 摘要请求被 provider 判定为上下文溢出
- **THEN** 系统按既定阶梯逐级缩小摘要输入并重试
- **AND** 每次重试的请求规模都不大于前一级

#### Scenario: 所有缩减级别仍失败
- **WHEN** 摘要请求已达到最小缩减级别仍无法成功
- **THEN** 系统将当前压缩标记为失败并返回可操作的失败原因
- **AND** 不在同一原始 turn 中重新启动无限自动压缩

#### Scenario: 摘要结构不符合要求
- **WHEN** provider 返回非空摘要但缺少约定结构
- **THEN** 系统最多要求补正一次
- **AND** 再次不符合要求时将压缩标记为失败

#### Scenario: 首次摘要为空后补正成功
- **WHEN** provider 首次返回空摘要，一次补正请求返回符合约定结构的摘要
- **THEN** 系统接受补正结果完成压缩
- **AND** 不将空摘要写入历史

#### Scenario: 摘要为空
- **WHEN** provider 首次没有产生可用摘要，且一次补正后仍为空正文
- **THEN** 系统将压缩标记为失败
- **AND** 不用空摘要替换现有历史

#### Scenario: 大量中文历史在发送前预缩减

- **WHEN** 待摘要 head 按保守估算超出摘要可用窗口
- **THEN** 系统先按预算缩减 head 并保留省略注记后发起摘要，而非跳过压缩直接发送原始长上下文

### Requirement: 压缩失败提供脱敏原因且不会形成恢复死循环
系统 SHALL 为失败操作记录用户可理解且不含敏感请求数据的原因，并提供显式重试入口；一次原始 turn MUST 只进行有界自动恢复。

#### Scenario: Provider 拒绝摘要请求
- **WHEN** 摘要生成因 provider 错误进入失败终态
- **THEN** 用户能够看到失败类别和安全错误说明
- **AND** 原始响应体、请求头及凭据不会进入压缩消息

#### Scenario: 自动恢复失败后仍有新活动
- **WHEN** 一次自动压缩失败且用户随后显式重试或发送新输入
- **THEN** 系统依据当时水位创建新的有界操作
- **AND** 不自动重复上一轮已经失败的无限循环

### Requirement: 取消压缩不破坏原始输入或活跃助手输出
系统 SHALL 支持撤销排队操作和停止运行中操作；取消 MUST 保留原始 durable 输入和已完成消息，且不得在取消后继续发送已知超过安全边界的原始请求。

#### Scenario: 撤销排队的手动操作
- **WHEN** 当前会话正在执行其他工作且用户撤销排队压缩
- **THEN** 该压缩操作进入中断态
- **AND** 当前 assistant 工作不因撤销排队压缩而被取消

#### Scenario: 停止运行中的压缩
- **WHEN** 用户停止正在生成摘要的压缩
- **THEN** 该操作进入中断态
- **AND** 原始 durable 输入和已有消息保持有效
- **AND** 系统不紧接着发送已判定超过安全边界的原始请求

### Requirement: 进程恢复只结算遗留操作而不自动重放
系统 SHALL 在进程恢复后将上次遗留的排队或运行中操作幂等结算为中断；系统 MUST NOT 因结算而自动重放摘要或原始 provider 请求。

#### Scenario: 进程在压缩运行中退出
- **WHEN** 新进程发现一个上次运行遗留的运行中操作
- **THEN** 该操作被结算为进程中断
- **AND** 不自动启动新的摘要请求

#### Scenario: 进程在排队操作执行前退出
- **WHEN** 新进程发现一个上次运行遗留的排队操作
- **THEN** 该操作被结算为进程中断
- **AND** 用户可显式重试

#### Scenario: 完成事件已在退出前提交
- **WHEN** 新进程发现压缩完成终态已经持久化
- **THEN** 该操作保持完成且历史从压缩投影继续有效
- **AND** 恢复过程不重复执行压缩

#### Scenario: 重复执行恢复结算
- **WHEN** 同一遗留操作被恢复逻辑再次检查
- **THEN** 不追加重复中断记录或重复压缩消息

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

#### Scenario: 完成压缩后没有新消息

- **WHEN** 最新完成压缩之后只有原生重放消息或压缩操作消息，没有任何新的普通消息
- **THEN** 系统不把同一批原生尾部再次视为新增可压缩内容，不发起重复摘要请求
- **AND** 被压缩打断的原始回合仍可继续，后续排队操作按既有无可压缩内容语义结算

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

### Requirement: 上下文窗口按上游官方压缩点校准收紧

系统 SHALL 按上游 #69198 / #70839 校准的规则收紧模型目录中过大的上下文窗口，并让 ContextWatermark、自动压缩与后台候选读取收紧后的窗口。有效输入窗口 MUST 定义为 `limit.input` 与 `limit.context` 中已知值的较小者；Claude 家族按 `family` 跨 provider 判定：`limit.context` MUST 收紧为 `Math.min(原 limit.context, 432,000)`（当 `limit.input` 已声明时再与 `limit.input + limit.output` 取较小值），并保留原 `limit.input`。未命中规则、原窗口已较小或用户显式模型配置覆盖时 MUST 保持既有值；模型 ID、价格与输出上限 MUST NOT 改变。

#### Scenario: Claude 1M 模型被收紧并用于水位

- **WHEN** 任意 provider 上一个上下文窗口为 1,000,000、有效输入窗口大于 432,000 的 Claude 家族模型进入目录
- **THEN** 其上下文窗口变为 432,000
- **AND** 输出上限、价格与模型 ID 保持不变
- **AND** ContextWatermark 与自动压缩按 432,000 计算窗口

#### Scenario: 小窗口 Claude 保持原值

- **WHEN** Claude 家族模型的窗口为 200,000
- **THEN** 其上下文窗口保持 200,000

#### Scenario: 已声明较小输入窗口的 Claude 同步收紧上下文窗口

- **WHEN** Claude 家族模型 `limit.context` 为 1,000,000、`limit.input` 为 400,000、`limit.output` 为 64,000
- **THEN** 其 `limit.context` 收紧为 432,000，`limit.input` 保持 400,000，`limit.output` 保持 64,000
- **AND** ContextWatermark 与自动压缩按 432,000 窗口计算（触发线低于 400,000 输入上限）

#### Scenario: 输入上限大于上下文窗口时不放大窗口

- **WHEN** Claude 家族模型上下文窗口为 400,000，`limit.input` 为 500,000
- **THEN** 其上下文窗口保持 400,000
- **AND** 收紧规则不会把窗口放大

#### Scenario: 重复应用结果不变

- **WHEN** 目录变换对同一模型重复执行
- **THEN** 最终窗口与只执行一次相同

#### Scenario: 未命中规则的非目标模型保持原值

- **WHEN** 模型既非 Claude 家族也不是 GPT 模型（例如 Gemini）
- **THEN** 其上下文窗口保持目录原值

#### Scenario: 用户显式配置覆盖最终生效

- **WHEN** 用户显式模型配置为命中规则的模型设置了自己的 `limit.context`
- **THEN** 该配置按既有优先级覆盖自动收紧的结果

### Requirement: 官方 OpenAI provider 的登录与 Sol/Terra 规则

在 provider ID 为 `openai` 的官方 provider 上，ChatGPT/Codex OAuth 登录时系统 SHALL 按上游 cap 规则收紧：GPT-6.1 及之后的模型输入上限为 500,000，Astra 与 GPT-6.1 之前的模型为 272,000。该 provider 上 API ID 匹配 `gpt-<主版本>[.<次版本>]-(sol|terra)` 的模型即使未登录也 SHALL 按同一 cap 规则收紧，MUST NOT 要求存在 `apiKey` 凭据。其他 provider（包括登录后的 OpenRouter 等） MUST NOT 应用此 OAuth/Sol/Terra 规则。

#### Scenario: 官方 OpenAI provider 登录后的 GPT-6.1+

- **WHEN** 用户以 ChatGPT 或 Codex OAuth 登录官方 OpenAI provider 并选择一个 GPT-6.1 及之后的模型
- **THEN** 其有效输入上限为 500,000
- **AND** 其上下文窗口为原 context 与 500,000 加 output 的较小值
- **AND** ContextWatermark 与自动压缩使用该收紧后的窗口

#### Scenario: 官方 OpenAI provider 登录后的 Astra 与旧模型

- **WHEN** 用户以 ChatGPT 或 Codex OAuth 登录官方 OpenAI provider 并选择 Astra 或 GPT-6.1 之前的模型
- **THEN** 其有效输入上限为 272,000

#### Scenario: 官方 OpenAI provider 的 Sol/Terra 不要求登录

- **WHEN** 官方 OpenAI provider 上的模型 API ID 匹配 gpt-版本-Sol/Terra（或 gpt-版本.次版本-Sol/Terra），且没有任何 OAuth 登录
- **THEN** 系统仍按上游 cap 规则收紧该模型的输入与上下文窗口

#### Scenario: 凭据读取异常时按未登录处理且不阻断目录

- **WHEN** 计算官方 OpenAI 目录变换时凭据读取发生异常（非取消中断）
- **THEN** 该次目录变换按未登录处理并正常完成，不阻断模型目录提交
- **AND** Sol/Terra 等不依赖登录的规则仍正常生效

#### Scenario: 单次目录刷新失败后仍响应后续登录变更

- **WHEN** `ConnectionUpdated` 触发的某次目录 reload 发生异常（非取消中断）
- **THEN** 后续 `ConnectionUpdated` 事件仍会继续触发目录 reload

#### Scenario: 其他 provider 不走官方登录规则

- **WHEN** 用户登录 ChatGPT 后经 OpenRouter 或其他非 openai provider 使用 GPT 模型
- **THEN** 该模型不按 500,000 / 272,000 的官方登录规则收紧
- **AND** 如需收紧则只按目录价格档位规则处理

### Requirement: 其他 GPT 模型按所有涨价档位的最小值收紧

对未命中官方 OpenAI 登录与 Sol/Terra 规则的 GPT 模型（`family` 匹配 `^gpt(?:-|$)`，或模型 ID / `api.id` 匹配 `(^|[/.])gpt-` 片段），系统 SHALL 取目录 `cost` 中所有相对 base 档上涨（`input` / `output` / `cache.read` / `cache.write` 任一上涨）且 `tier.size > 0` 的档位，以其中最小的 `tier.size` 作为输入上限；没有涨价档位时 MUST 保持原值。MUST NOT 依赖价格档位在数组中的顺序。模型 API ID 匹配上限规则时 MUST 使用 `api.id`，而不是可能带 mode 后缀的展示 ID。

#### Scenario: 乱序价格档位取最小

- **WHEN** 一个 GPT 模型的目录价格档位按 [500,000、272,000、128,000] 的乱序排列，其中 500,000 与 272,000 档相对 base 涨价，128,000 档相对 base 更便宜
- **THEN** 输入上限取 272,000 而不是数组中的第一个
- **AND** 上下文窗口取原 context 与输入上限加 output 的较小值

#### Scenario: 更便宜的大档位不命中

- **WHEN** 某个更大 tier.size 的价格相对 base 更便宜，而更小档位才上涨
- **THEN** 只取上涨档位中的最小 tier.size

#### Scenario: 无价格档位的 GPT 模型保持原值

- **WHEN** 在未命中官方 OpenAI OAuth 与 Sol/Terra 规则时，目录中的 GPT 模型没有相对 base 涨价的价格档位（例如 GPT-4.1）
- **THEN** 其窗口保持目录原值

#### Scenario: mode 变体使用 API ID 匹配

- **WHEN** 一个带 mode 后缀的模型变体（例如 `gpt-6.2-sol-fast`）拥有规范 `api.id` 为 `gpt-6.2-sol`
- **THEN** 上限匹配使用 `api.id` 并识别为 Sol 模型

### Requirement: 收紧后的窗口只影响水位计算

在用户未显式覆盖的前提下，收紧后的 `limit.context` SHALL 是 ContextWatermark、自动压缩与后台候选的唯一窗口来源；系统 MUST NOT 继续使用未收紧的目录原值或复制另一套官方上限判定。未命中收紧规则的模型 MUST 保持现行水位语义，尤其 `limit.input` 小于 `limit.context` 时不得因此改变原有窗口。

#### Scenario: 客户端水位与自动压缩看到同一窗口

- **WHEN** 一个被收紧的模型处于会话中
- **THEN** ContextWatermark 与自动压缩使用同一个收紧后的 `limit.context` 和触发点

#### Scenario: 未命中规则的模型水位不变

- **WHEN** 一个未命中收紧规则的模型只有 `limit.input` 小于 `limit.context`
- **THEN** 其 ContextWatermark 与自动压缩仍按既有 `limit.context` 公式计算

### Requirement: 压缩检查点记录落定时的活跃工作

压缩进入完成态时，系统 SHALL 以落定当时的状态把本会话直接、未归档且非内部用途的 subagent 会话清单和本会话仍在运行的非 subagent 后台作业清单写入该压缩检查点持久化的 metadata；后台候选被应用时 MUST 使用应用时的状态而非候选生成时的状态。列表 MUST 有界：subagent 最多 20 个（idle 最多 10 个按会话记录更新时间取最近），后台作业最多 20 个，shell 命令最多 200 字符，标题最多 120 字符。

#### Scenario: 压缩列出直接子代理

- **WHEN** 一个会话有多个未归档的直接 subagent 子会话并完成压缩
- **THEN** 检查点 metadata 列出这些子会话的 ID、agent、标题与 running 或 idle 状态
- **AND** running 的子会话排在 idle 之前
- **AND** 已归档子会话、内部用途会话（如工具归因后台会话）与孙级会话不出现在列表中

#### Scenario: 后台候选应用时刷新列表

- **WHEN** 后台摘要候选生成之后、被应用之前新建了一个 subagent
- **THEN** 应用候选产生的完成检查点包含这个新建的 subagent

#### Scenario: 无活跃工作时省略列表

- **WHEN** 会话完成压缩时没有直接 subagent 也没有运行中的后台作业
- **THEN** metadata 不写入空的活跃工作列表
- **AND** 压缩消息与既有输出保持一致

#### Scenario: 只列本会话的后台作业

- **WHEN** 本会话与某个 subagent 各自有运行中的后台作业
- **THEN** 检查点的后台作业列表只包含本会话直接持有的作业
- **AND** subagent 作业只通过 subagent 列表出现
- **AND** 超长 shell 命令被截断到上限

#### Scenario: 列表有界

- **WHEN** 一个会话完成压缩时拥有超过 20 个直接 subagent 或超过 20 个后台作业
- **THEN** 持久化列表分别不超过各自上限

#### Scenario: 回放与会话同步仍恢复列表

- **WHEN** 一条带活跃工作列表的完成压缩事件经 durable event log 的 readAggregate 或 replay 重新投影
- **THEN** 得到的完成态压缩消息 metadata 仍包含相同的 subagent 与后台作业列表
- **AND** 后续 provider 检查点文本仍包含它们

### Requirement: 子代理运行状态依据活跃执行与后台作业

系统 SHALL 在快照把直接子会话标为 running，当且仅当它在本进程有活跃执行、是某个运行中的后台 subagent，或仍持有自身运行中的后台作业（含嵌套 subagent 或 shell）；其余为 idle。系统 MUST NOT 因已结束或仅被归档的作业误标 running。

#### Scenario: 直接执行中的子会话

- **WHEN** 一个直接子会话被直接 prompt 而正在本进程执行，且没有对应的 BackgroundJob recovery
- **THEN** 快照把它标为 running

#### Scenario: 子会话持有嵌套后台作业

- **WHEN** 一个直接子会话自己启动了仍在运行的嵌套后台 subagent 或 shell
- **THEN** 快照把该直接子会话标为 running
- **AND** 该嵌套作业不出现在父会话的后台作业列表中

#### Scenario: 已结束或已归档

- **WHEN** 一个直接子会话没有活跃执行也没有运行中的 recovery，或其会话已归档
- **THEN** 它被标为 idle 或从列表排除，而不是 running

### Requirement: 压缩检查点向模型呈现最新活跃工作

完成态压缩检查点的 provider 文本 SHALL 在摘要之后追加该检查点的活跃工作列表，并说明列表取自压缩落定时、与摘要不一致时以列表为准；列表 MUST NOT 作为指令消息注入，MUST NOT 触发新工具调用或额外模型回合。旧检查点没有列表时 MUST 保持原文本不变。

#### Scenario: 压缩后首个 provider 请求

- **WHEN** 一次完成压缩带有 subagent 或后台作业列表
- **THEN** 后续 provider 请求的检查点文本在摘要之后包含对应列表
- **AND** 列表说明自身比摘要更新

#### Scenario: 旧检查点保持原样

- **WHEN** 完成压缩消息没有活跃工作 metadata
- **THEN** provider 请求中的检查点文本与现有版本逐字相同

#### Scenario: 列表不改变回合数

- **WHEN** 压缩后系统把活跃工作列表加入检查点
- **THEN** 系统不因列表额外发起模型回合或工具调用

### Requirement: 活跃工作列表计入上下文水位

系统 SHALL 把与 provider 实际可见检查点文本相同的活跃工作列表文本计入上下文水位估算；客户端水位与自动压缩阈值的列表估算 MUST 使用同一渲染文本，自动压缩既有的 legacy 上界兜底语义保持不变。列表只在其所属压缩检查点被投影时计一次。

#### Scenario: 压缩后客户端水位包含列表

- **WHEN** 一个带活跃工作列表的完成检查点被写入并计算会话水位
- **THEN** 水位估算包含与 provider 检查点相同的列表文本
- **AND** 客户端水位与自动压缩阈值的列表部分使用同一估算，自动压缩既有的 legacy 上界兜底仍保留

#### Scenario: 没有列表的旧检查点

- **WHEN** 完成检查点没有活跃工作列表
- **THEN** 水位估算与既有行为一致，不增加额外估算

### Requirement: 摘要输出预算覆盖推理 token

系统 SHALL 为摘要请求按摘要可用输出上限分配输出预算，该预算 MUST 覆盖模型的思考 token 与最终摘要正文，且 MUST 不超过模型输出上限、`16,384` 与 `max(4,096, floor(窗口 / 4))` 三者中的最小值。摘要输入预算 SHALL 为窗口减去该输出预算，预检缩减 MUST 使用扣减后的输入预算。

#### Scenario: 大窗口始终推理模型获得扩展摘要预算

- **WHEN** 模型窗口为 1,048,576、声明的输出上限为 1,048,576，且摘要规划得到有效 head
- **THEN** 摘要请求的 `maxTokens` 为 16,384
- **AND** 摘要输入预算为 1,032,192

#### Scenario: 小窗口与有限输出上限保持原预算

- **WHEN** 模型窗口为 8,192、输出上限为 8,192，或窗口为 50,000、输出上限为 4,096
- **THEN** 摘要输出预算为 4,096，不被放大
- **AND** 摘要输入预算为窗口减去该输出预算

### Requirement: 摘要历史之后以最终输出指令收尾

系统 SHALL 在摘要 prompt 的全部待摘要历史之后追加明确的最终输出指令，要求模型以最终答复返回完整摘要模板，不得只输出分析；该指令 MUST 位于历史内容之后，并在 head 缩减或空摘要补正后仍然保留。

#### Scenario: 长历史摘要以最终输出指令结束

- **WHEN** 摘要 head 为长历史并构成摘要 prompt 的主体
- **THEN** 摘要 prompt 的末尾是要求直接返回完整 Markdown 摘要的收尾指令
- **AND** 收尾指令位于全部待摘要历史之后

#### Scenario: 空摘要补正仍遵守收尾指令

- **WHEN** 首次摘要为空并进入一次补正
- **THEN** 补正请求仍包含位于历史之后的最终输出指令
- **AND** 补正后仍为空时按既定终态失败，不写入空摘要
