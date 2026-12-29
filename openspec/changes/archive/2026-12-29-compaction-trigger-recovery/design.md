# Design

## Context

触发线目前在两处各自计算：`watermark-core.ts` 的 `compute`（客户端与快照）与 `compaction.ts` 的 `thresholdExceeded`（runner），两处都使用 `context - max(outputLimit, buffer)`。当模型目录把 `outputLimit` 报成等于或大于 `context` 时，触发线会落到 0 或远低于合理水位。

摘要的 `attempt` 只对「非空但结构不符合」的回复做一次 nudge，空正文提前返回 `empty`；空正文 nudge 后仍为空则应保留为 `empty` 终态。自动压缩失败时 runner 提前返回且没有走 provider 失败的工作队列挂起分支，活动队列与进行中单元会无执行者悬挂。

复验时第 11 章后上下文到 526,088 token，恰好超过新触发线 524,288；自动摘要仍为空。对照验证：把摘要预算由 4,096 提到 16,384 仍只得到 reasoning 后 `finish=stop`（content=0），说明不是预算耗尽；同一份 405,055 prompt token 的历史在末尾追加最终输出指令后，返回 9,551 字符完整摘要，completion 10,396 token（含 6,003 思考），说明 4,096 又会截断思考+正文。摘要是单次 LLM 请求，nudge 不能补上缺失的收尾指令。

约束：

- `buffer` 既有数值（token）与百分比两种配置语义不变。
- 模型输出上限来自目录或请求 `maxTokens`，不能按模型名写特例。
- 工作队列恢复必须保持用户显式操作，不在失败后自动重放 provider 请求。

## Goals / Non-Goals

**Goals:**

- 任何模型下触发点都为输入保留可用空间，且客户端水位、自动压缩、后台候选使用同一结果。
- 空摘要先做一次有界补正，再按终态失败；保持历史不被空摘要替换。
- 待摘要历史之后显式要求最终摘要，避免始终推理模型停在分析段。
- 自动压缩失败结束回合时，活动工作队列安全挂起并给出脱敏原因。

**Non-Goals:**

- 不改默认 `buffer` 数值/百分比或模板结构；只调整摘要输出预算并在历史后补一条通用收尾指令。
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

### D4：摘要输出预算覆盖推理 token

把摘要输出上限常量从 4,096 提高到 16,384，并在 `plan` 中按窗口收敛：

`summaryOutput = min(outputLimit || 16,384, 16,384, max(4,096, floor(context / 4)))`

`budget = context - summaryOutput` 同步扣减，后续 pre-shrink 与防退化逻辑继续使用该预算。1M 窗口的始终推理模型得到 16,384 输出预算；50,000 窗口且 output=4,096、以及 8,192 窗口 output=8,192 时仍为 4,096，不向小窗口放大。

备选：

- 只在空摘要后继续 nudge：nudge 没有改变 4,096 上限，也没有补上历史后的最终输出要求；不采用。
- 只扩大预算、不追加收尾指令：16,384 预算下模型仍只返回 reasoning 后 stop；不采用。
- 按 provider 降 reasoning effort：实测 `reasoning_effort=low` 仍只能得到 reasoning（335 completion tokens）；也不符合跨协议通用的要求；不采用。
- 固定提高到 32,768 或更高：会让小窗口模型的摘要输入预算过小，且并无必要；选择窗口四分之一与 16,384 双封顶。

### D5：摘要提示词以最终输出指令收尾

`buildPrompt` 保留开头说明与模板，把待摘要历史展开在中间，最后追加 `SUMMARY_COMPLETION_CUE`，要求模型把完整 Markdown 摘要作为最终答复输出、不得停在分析段。该 cue 位于 `buildPrompt` 输出末尾，`promptFor`、`shrinkHead`、`templateOverhead` 与 nudge 请求都自动复用。对同一 40.5 万 token 历史，追加 cue 后返回 9,551 字符摘要；仅在开头/system prompt 强调仍为空。

备选：在 system prompt 中加强指令（实测仍空）；只依赖空摘要后 nudge（同样没有尾部指令）；均不采用。

## Risks / Trade-offs

- [输出预留减半会让长输出模型比旧逻辑更早压缩] → 保留一半窗口给输入，且客户端水位与 runner 用同一触发点；正常模型不受影响，阈值可被用户 buffer 配置进一步控制。
- [空摘要补正多一次请求] → 有界为仅一次，且仅针对首回复为空；仍不写空摘要、不进入逐级重试循环。
- [摘要输出预算提高到 16,384 会少留少量输入空间] → 从摘要输入预算同步扣减，并由窗口四分之一封顶保护小窗口；正常模型输出上限低于 4,096 时保持上限。
- [极长思考仍可能耗尽 16,384] → 仍有一次有界 nudge 和脱敏失败挂起，绝不写空摘要、不进入无限自动重试；必要时用户可恢复或换模型。
- [长历史后的收尾指令增加少量 prompt token] → 几十 token，相对窗口可忽略；换来了稳定的最终答复约束。
- [挂起后需要用户恢复] → 与 provider 失败一致，队列面板显示脱敏原因；用户恢复后从持久化单元断点续跑，不丢失已完成单元。

## Migration Plan

无数据迁移或配置变更。部署后新回合计入新触发点；历史压缩失败消息保持原样。失败会话需用户显式恢复队列或发送新输入后，按当时水位重新判定；不自动重放历史 provider 请求。

## Open Questions

（无）
