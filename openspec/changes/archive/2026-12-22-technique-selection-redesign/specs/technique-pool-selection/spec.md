# Spec Delta

## Purpose

把写作时的技法选择升级为两级：先从全库抽样构建最多 50 条技法池（36 条高使用 + 9 条随机探索 + 最多 5 条内容相关保底），再按章节实际规划精挑 8–20 条并整合为按场景分组的写作要点；章节完成后按实际使用批量评分，提升被用技法的置信度与窗口化实战可用度。

## ADDED Requirements

### Requirement: 全库技法池抽样

注入开启、处于 draft/revise 阶段且该章节该用途尚无激活状态时，系统 SHALL 为本章构建「技法池」：从当前书籍技法库（沿用书级隔离、内容性质双闸门、停用/归档硬过滤）按槽位依次抽取最多 50 条——36 条「高使用」条目（按实战可用度 priority 排序）、9 条「极少或从未被使用」条目的确定性随机探索、最多 5 条「内容相关保底」条目（按当前章上下文统一检索、只取达到实质相关信号者）；可用技法不超过 50 条时 SHALL 全量返回。随机探索 MUST 使用与章节绑定的确定性随机（同一章节可复现）。高使用与探索名额 MUST NOT 以内容相关性作为前置过滤；内容相关保底槽 MUST NOT 用未达相关信号的条目凑数。池条目 SHALL 携带 id、名称、适用时机、问题标签、场景、置信度、一句可执行指令摘要与统计窗口内的实战战绩（实际使用次数、反馈数、平均分）。

#### Scenario: 全库三槽抽样

- **WHEN** 注入开启且当前书库可用技法多于 50 条
- **THEN** 技法池最多返回 50 条：36 条来自高使用排序、9 条来自全期 was_used=true 反馈数 ≤1 条目的确定性随机抽取、最多 5 条来自内容相关保底槽，三槽互斥去重

#### Scenario: 内容相关保底只取达标条目

- **WHEN** 未入池的剩余条目中达到实质相关信号的不足 5 条
- **THEN** 内容相关保底槽只补入达标条目（可少于 5 条），不用无相关信号的条目凑满 50

#### Scenario: 高使用排序含近期饱和度降权

- **WHEN** 某技法近 14 章被多次激活使用，而另一条战绩相近的技法近期未被使用
- **THEN** 高使用排序对前者施加饱和度降权（与统一检索同一常量口径），后者排在前面

#### Scenario: 库不足 50 条全量返回

- **WHEN** 当前书库可用技法不超过 50 条
- **THEN** 技法池返回全部可用技法

#### Scenario: 无战绩时退化

- **WHEN** 书库内所有技法都没有任何反馈战绩
- **THEN** 高使用槽按置信度（叠加饱和度降权）排序选取，其余按探索与相关保底规则补足

#### Scenario: 硬过滤沿用

- **WHEN** 书库内存在停用/归档技法或未通过内容性质闸门的受限技法
- **THEN** 它们不进入技法池

#### Scenario: 同章可复现

- **WHEN** 同一章节在无数据变动的情况下连续两次组装快照
- **THEN** 两次得到的技法池（含随机探索与相关保底槽位）一致

#### Scenario: 同章同用途池复用

- **WHEN** 同一章同一用途在上下文未变化（context_hash 一致）时再次进入池分支
- **THEN** 复用既有池记录（不重跑抽样、不重复记 technique.pool_sampled）；context_hash 变化时重建并覆盖

### Requirement: 规划后精挑 8–20 条并整合

拿到本章章纲与场景清单后，pipeline SHALL 经由专职「技法挑选」子代理在技法池内挑选 8–20 条相关技法，并产出按场景分组的整合写作要点：每条要点 SHALL 包含正文 text、来源技法 ids（非空且全部属于 selected_ids）与适用理由 reason；所有要点引用的 ids 并集 MUST 覆盖全部 selected_ids。挑选 MUST 只使用池内 id，总数 MUST 在 8–20（池内达到实质相关信号的候选不足 8 条时如实少给，不得凑数），关键场景若有合适技法 SHALL 至少入选 1 条；挑选结果与整合要点 SHALL 写入本章该用途的激活集合。子代理输出不满足校验（池外 id、超 20、要点引用非 selected_ids、遗漏入选技法、缺 reason 等）时 SHALL 重试一次，仍失败或子代理失败时 MUST 回退到算法兜底（以统一检索从全库按章纲相关度取 8–20 条并分组），写作流程 MUST NOT 中断。

#### Scenario: 章纲驱动精挑

- **WHEN** 技法池有 45 条且章纲包含多个关键场景
- **THEN** 挑选子代理在池内选出 8–20 条并产出按场景分组的整合要点，每条要点括注来源技法 id 并给出适用理由

#### Scenario: 只允许池内 id

- **WHEN** 子代理输出包含不在技法池内的 id
- **THEN** 该输出被视为非法：pipeline 重派 curator 重试一次，仍非法才走算法兜底，不激活池外技法

#### Scenario: 要点引用必须属于入选集

- **WHEN** 子代理输出的某条要点引用了不在 selected_ids 内的 id 或其 ids 为空
- **THEN** 该输出被视为非法：pipeline 重派 curator 重试一次，仍非法才走算法兜底，不激活该批结果

#### Scenario: 入选技法必须被要点覆盖

- **WHEN** 子代理输出的 selected_ids 中有技法未被任何要点引用
- **THEN** 该输出被视为非法：pipeline 重派 curator 重试一次，仍非法才走算法兜底，确保整合要点覆盖全部入选技法

#### Scenario: 相关不足不凑数

- **WHEN** 池内与本章规划相关的技法不足 8 条
- **THEN** 激活集合如实少于 8 条（可为 0），不凑入无关技法；selected_ids 为空且无相关候选时 sections 可为空

#### Scenario: 子代理失败走算法兜底

- **WHEN** 挑选子代理不可用，或返回非法结构且重试一次后仍非法
- **THEN** 系统以统一检索从全库（不受池内限制）按章纲相关度取 8–20 条并机械分组为整合要点，激活集合与写作流程不受阻

#### Scenario: 整合要点与激活集合共享

- **WHEN** pipeline 写入精挑结果与整合要点
- **THEN** writer、reviser 与 auditor 使用同一激活集合，快照可读出整合要点

### Requirement: 池记录与池复用

系统 SHALL 在该章该用途构建技法池时，把 `pool_ids`、达到实质相关信号的 `relevant_ids` 与上下文指纹 `context_hash`（章纲/场景清单/标题/focus/content_nature 的指纹）持久化到 `technique_pool_state`，并提供只读工具 `read_technique_pool(chapter_id, purpose)` 还原池卡（`assemble_context_snapshot` 的池分支只输出池摘要，不展开全部卡片）。`context_hash` 未变时系统 SHALL 直接复用池记录，不重抽、不重复记 `technique.pool_sampled`。

#### Scenario: 池记录供精挑校验

- **WHEN** 系统为某章某用途构建技法池
- **THEN** 池的 id 集合、池内达到实质相关信号的 id 集合与 context_hash 写入该章该用途的 `technique_pool_state` 记录；上下文未变时复用该记录

#### Scenario: 池卡由只读工具还原

- **WHEN** curator 需要查看技法池详情
- **THEN** 其调用只读工具 `read_technique_pool(chapter_id, purpose)` 获得池卡；快照池分支只含池摘要（计数与 id 列表），不展开 50 张卡

### Requirement: 精挑校验与失败重试

精挑校验 MUST 由确定性工具代码在写入激活集合前执行（`activate_techniques` 的 `sections` 分支），工具据此判定 id ⊆ 池与「少于 8 条合法性」；校验失败 MUST 返回结构化错误、不写入激活状态并记 `technique.curation.invalid`，pipeline SHALL 携带错误原因重派 curator 重试一次（最多 1 次），仍失败或子代理不可用时才以 `fallback: true` 走全库算法兜底。

#### Scenario: 工具确定性校验拒绝非法精挑

- **WHEN** 提交的 sections 引用池外 id、要点 ids 越界或未覆盖 selected_ids、缺少 reason，或渲染后超过 3000 字符
- **THEN** 工具在写入激活状态前拒绝并返回结构化错误与原因、记 technique.curation.invalid；pipeline 重派 curator 重试一次，仍失败才以 `fallback: true` 由工具执行全库算法兜底

### Requirement: 章节级批量评分

auditor SHALL 先判定每条被传入技法在本章正文中是否实际使用：对实际使用的条目逐条给出 0–1 评分与评语，对未使用的条目 MUST 以 was_used=false 提交且 MUST NOT 被要求评分或评语（分数缺省按 0 落库）；所有条目 SHALL 在单次工具调用内批量提交（items 数组）。批量条目 MUST 逐条执行与单条反馈相同的归属与状态校验；was_used=true 的条目缺少评分 MUST 被判非法。反馈 SHALL 带来源标记（注入模式 `active`、shadow 模式 `shadow_candidate`）并以 `(technique_id, chapter_id)` 幂等：同章同技法重复提交覆盖为最新一条；批量调用 SHALL 逐条返回结果——校验失败条目进 `rejected`（含原因），其余合法条目照常落库（章节不存在等结构性错误整批失败）；utility 只统计 `active` 来源反馈。每条反馈 SHALL 更新该技法的置信度；评分 MUST NOT 自动改变技法状态（`verified` 仍需作者确认）。

#### Scenario: 批量提交全部激活技法

- **WHEN** 本章激活 12 条技法，auditor 一次提交 12 条 items
- **THEN** 12 条反馈全部落库并逐条应用校验、评分与统计（实际使用的带评分评语，未使用的仅 was_used=false）

#### Scenario: 只对实际使用条目细评

- **WHEN** 12 条激活技法中只有 3 条实际使用
- **THEN** 这 3 条给出 0–1 评分与评语，其余 9 条只以 was_used=false 提交且无需评分与评语

#### Scenario: 未使用不提升也不拉低可用度

- **WHEN** auditor 将某条激活技法标记为 was_used=false
- **THEN** 该条不计入实战可用度（utility 不变），仅 confidence 按既有贝叶斯口径更新

#### Scenario: 评分不自动转正

- **WHEN** 某条 unverified 技法获得高分反馈
- **THEN** 其状态保持 unverified，仍等待作者确认转正

### Requirement: 实战可用度

系统 SHALL 依据 auditor 反馈计算每条技法的「实战可用度 utility」：统计窗口为最近 20 章（含当前章；当前章号未知时退化为按创建时间最近 10 条反馈），只统计 `source=active` 的反馈，同章同技法以 `(technique_id, chapter_id)` 唯一去重（最新一条）；`utility` SHALL 等于窗口内 `was_used=true` 反馈的平均评分（0–1）；窗口内没有任何 `was_used=true` 反馈时 `utility` SHALL 为 null（中性，不视为低分）。`was_used=false` 的反馈 MUST NOT 计入 utility（不因「被选中但本章未用到」而惩罚），其对 confidence 的轻度影响仍由既有贝叶斯更新承担。旧战绩 SHALL 随窗口滚动淡出；实战可用度 MUST NOT 越过内容性质或停用硬过滤，也 MUST NOT 自动改变技法状态；随机探索槽作为无偏对照样本保留，但系统 MUST NOT 由单臂评分自动推断因果。

#### Scenario: 被选未用不降低可用度

- **WHEN** 某技法被激活但 auditor 判为 was_used=false
- **THEN** 其 utility 不变（仍按窗口内已使用反馈计算），仅 confidence 按既有口径轻微下调

#### Scenario: 窗口滚动导致旧战绩淡出

- **WHEN** 某技法最近一次 was_used=true 反馈已落在 20 章窗口之外
- **THEN** 该反馈不再参与 utility；窗口内若没有已使用反馈则 utility 为 null，按 confidence 参与高使用排序

#### Scenario: 无已使用反馈保持中性

- **WHEN** 技法没有任何 was_used=true 反馈
- **THEN** utility 为 null，按 confidence（叠加饱和度降权）参与高使用排序，不因缺战绩被当作低分

### Requirement: 高使用池排序分

高使用技法池槽位 SHALL 按 `priority = (utility ?? confidence) − min(0.25, 近 14 章饱和度 × 0.04)` 降序取前 36 条；饱和度为该技法在近 14 章 usage_ledger 中的激活/使用次数，与统一检索 `rankTechniques` 使用同一组常量。priority 并列时依次按窗口内 usedCount、confidence、createdAt、id 排序；被实际使用且评分高的技法 SHALL 更靠前，评分低或近期已高频使用的 SHALL 靠后。

#### Scenario: 使用且高分提升可用度

- **WHEN** 技法被激活并被判 was_used=true 且评分高
- **THEN** 其实战可用度上升，下一次池抽样中在高使用排序里更靠前

#### Scenario: 评分低降低可用度

- **WHEN** 技法被实际使用但 auditor 给出低评分
- **THEN** 其实战可用度下降，下一次池抽样中高使用排序后移
