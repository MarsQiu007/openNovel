# Design

## Context

触发线目前在两处各自计算：`watermark-core.ts` 的 `compute`（客户端与快照）与 `compaction.ts` 的 `thresholdExceeded`（runner），两处都使用 `context - max(outputLimit, buffer)`。当模型目录把 `outputLimit` 报成等于或大于 `context` 时，触发线会落到 0 或远低于合理水位。

摘要的 `attempt` 只对「非空但结构不符合」的回复做一次 nudge，空正文提前返回 `empty`；空正文 nudge 后仍为空则应保留为 `empty` 终态。自动压缩失败时 runner 提前返回且没有走 provider 失败的工作队列挂起分支，活动队列与进行中单元会无执行者悬挂。

约束：

- `buffer` 既有数值（token）与百分比两种配置语义不变。
- 模型输出上限来自目录或请求 `maxTokens`，不能按模型名写特例。
- 工作队列恢复必须保持用户显式操作，不在失败后自动重放 provider 请求。

## Goals / Non-Goals

**Goals:**

- 任何模型下触发点都为输入保留可用空间，且客户端水位、自动压缩、后台候选使用同一结果。
- 空摘要先做一次有界补正，再按终态失败；保持历史不被空摘要替换。
- 自动压缩失败结束回合时，活动工作队列安全挂起并给出脱敏原因。

**Non-Goals:**

- 不改默认 `buffer` 数值/百分比、摘要模板或摘要预算。
- 不把「输出上限」修改成别的目录字段，也不通过模型名识别特例。
- 不为失败摘要增加无限重试；不在失败后自动唤醒会话或重放原 provider 请求。

## Decisions

### D1：统一触发点并把输出预留封顶为窗口一半

`watermark-core.ts` 导出 `resolveTrigger(window, output, buffer)`：

`trigger = window - max(resolveBuffer(buffer, window), min(outputLimit, floor(window / 2)))`

`compute` 与 `thresholdExceeded` 都调用它。输出预留至多占窗口一半，至少留一半窗口给输入，因此 `output == context` 时触发点是窗口的一半而不是 0。正常模型（输出上限远小于窗口一半）结果不变；固定的 20,000 buffer、15% 百分比 buffer 语义也不变。

备选：

- 只在 `output >= context` 时忽略输出预留：会把最坏情况的触发点推到窗口 - buffer（约 98% / 85%），对超大输出模型缺少可解释的输入下限，且条件分支更难测试；不采用。
- 按模型名过滤：目录数据会变、用户会换模型，不可维护；不采用。

### D2：空摘要复用一次结构补正

把 `attempt` 改为：首回复为空正文或结构不符都进入同一单次 nudge。补正后结构合格即完成；仍为空返回 `empty`（最终错误仍为「摘要为空，已中止压缩」），非空但不合格返回 `invalid`。每次摘要最多两次 provider 请求，与既有结构 nudge 共用同一上限；不扩展溢出缩减阶梯。

### D3：自动压缩失败时挂起活动工作队列

`drainQueuedCompactions` 返回 `failed` 时，调用工作队列的失败挂起方法并把提示写为脱敏的「上下文压缩失败……请恢复队列后从当前进度续跑」，然后仍按现有语义不发送超过安全边界的原始请求。复用 provider 失败相同的挂起路径（重置上下文 epoch、发布队列更新、不自动续跑），只把方法命名为更中性的 `suspendForFailure`。

## Risks / Trade-offs

- [输出预留减半会让长输出模型比旧逻辑更早压缩] → 保留一半窗口给输入，且客户端水位与 runner 用同一触发点；正常模型不受影响，阈值可被用户 buffer 配置进一步控制。
- [空摘要补正多一次请求] → 有界为仅一次，且仅针对首回复为空；仍不写空摘要、不进入逐级重试循环。
- [挂起后需要用户恢复] → 与 provider 失败一致，队列面板显示脱敏原因；用户恢复后从持久化单元断点续跑，不丢失已完成单元。

## Migration Plan

无数据迁移或配置变更。部署后新回合计入新触发点；历史压缩失败消息保持原样。失败会话需用户显式恢复队列或发送新输入后，按当时水位重新判定；不自动重放历史 provider 请求。

## Open Questions

（无）
