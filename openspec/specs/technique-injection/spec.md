# 技法注入(technique-injection)

## Purpose

以项目级开关门控技法向 writer/reviser 的实际注入：缺省开启，开启时按两级选择（全库池摘要 → 规划后精挑 8–20 条整合要点）与 2000 token 预算交付写作技法指导；仅显式关闭时保持纯 shadow，同时保留检索日志、反馈与使用统计。

## Requirements

### Requirement: 注入开关缺省开启

技法注入开关 SHALL 为项目级配置，缺省值为开启：仅显式 boolean `false` 关闭注入；配置键缺失、JSON 损坏或值非法均按开启处理。开关 SHALL 由运行时读取项目配置解析，MUST NOT 由 agent 从提示词自行猜测；解析结果 MUST 在技法相关工具输出或上下文元数据中可见，并在开关切换后下一次上下文组装起生效。关闭时，写作流水线 MUST 保持在纯 shadow 行为：候选对 pipeline/auditor 可见、反馈可用，但 writer/reviser 的提示词与按需技法工具通道 MUST NOT 提供可用于写作的技法内容。

#### Scenario: 默认新项目

- **WHEN** 新建小说项目且未配置注入开关
- **THEN** 运行时按注入开启处理，场景匹配的技法可进入 writer 与 reviser 上下文

#### Scenario: 显式关闭保持 shadow

- **WHEN** 项目配置显式写入 boolean `technique_injection: false`
- **THEN** 流水线保持纯 shadow 模式，writer 与 reviser prompt 中无技法内容，其按需检索/读取/激活通道也不返回可用于写作的技法指导

#### Scenario: 配置损坏按缺省开启

- **WHEN** 项目配置文件损坏或 `technique_injection` 值非法（如字符串 `"false"`）
- **THEN** 运行时按开启处理，不静默降级为 shadow

#### Scenario: 开关切换下一次生效

- **WHEN** 用户将注入开关从开启切换为关闭或反向切换后运行下一次写作
- **THEN** 下一次组装上下文按新值决定是否生成推荐技法段，而不要求 agent 调用配置查询工具

### Requirement: 开启后按预算注入 writer prompt

注入开关开启且处于写作或修订阶段时，系统 SHALL 交付两级选择后的写作指导：先向 pipeline 提供最多 50 条全库技法池的摘要，再由规划后精挑出的 8–20 条激活集合及其整合写作要点注入 writer/reviser 上下文；整合要点 SHALL 按场景分组、每条括注来源技法 id 与适用理由（reason），预算上限 SHALL 为 2000 token（≈3000 字符）：curator 输出超限判非法并重试一次，仍超限走兜底并保留来源 id 说明；已激活时 SHALL 注入整合要点与激活 id/名称清单，MUST NOT 默认展开完整技法卡（细节经 `read_technique` 按需读取）；未激活的池条目 MUST NOT 作为正文指令；每条最终激活技法 MUST 在正文或修订成功落库时记录使用次数与最近使用时间。检索与激活 MUST NOT 按置信度或状态硬过滤 `unverified` 技法，仅对停用或归档条目硬排除。

#### Scenario: 开启注入后写作

- **WHEN** 注入开关开启且精挑得到 8–20 条激活技法
- **THEN** writer 与 reviser 收到整合写作要点与激活集合指导，章节正文或修订成功落库后激活技法的使用次数与最近使用时间被更新

#### Scenario: agent 确认后注入

- **WHEN** 注入开关开启且 pipeline 以精挑结果或调整后的集合替换激活集合
- **THEN** writer 与 reviser 收到最终激活集合与对应整合要点，未激活的池条目不作为写作技法指导注入

#### Scenario: 多轮召回后再确认

- **WHEN** 首轮精挑结果与章节规划不符
- **THEN** agent 可基于新章纲或反馈再次精挑并替换激活集合与整合要点

#### Scenario: 超预算裁剪

- **WHEN** 整合要点的预估 token 总量超过 2000（约 3000 字符）
- **THEN** curator 输出超限判非法并重试一次，仍超限才走兜底；兜底 guidance 仅保留相关度最高的要点进入写作指导，保留来源技法 id 的裁剪说明，不阻断写作

#### Scenario: 新提取技法不被置信度拦截

- **WHEN** 技法池包含刚入库的 `unverified`/0.5 技法
- **THEN** 该技法不被置信度或状态门槛拦截，可被选入精挑集合

#### Scenario: 流水线跳过确认仍保底

- **WHEN** 注入开启但 pipeline 未完成精挑（未调用激活工具，或挑选子代理不可用）
- **THEN** writer 自身快照以统一检索从全库选出 8–20 条（不足 8 如实少给）并生成整合要点，写作不空手

#### Scenario: 池快照不得作为写作指导

- **WHEN** pipeline 在步骤 2 拿到技法池快照后经精挑或兜底完成激活
- **THEN** 传给 writer/reviser 的是激活后快照（或工具返回）的整合要点与 id/名称清单，步骤 2 的池快照不进入 writer/reviser 的写作技法指导

#### Scenario: 已激活不展开原始技法卡

- **WHEN** 精挑后 12 条技法被激活且 writer 组装快照
- **THEN** 注入内容为整合要点与激活 id/名称清单，不含这 12 条各自的完整指令卡，需要时用 `read_technique` 读取

### Requirement: 开关关闭立即回退 shadow

注入开关从开启切回关闭后,下一次组装上下文起,系统 MUST 不再注入技法,且 shadow 检索与反馈闭环照常运行。

#### Scenario: 切回关闭

- **WHEN** 注入开关由开转关后运行流水线
- **THEN** writer prompt 无技法内容,shadow log 仍正常记录

### Requirement: general 场景查询按跨场景召回

召回评估的场景查询为 `general`（章节场景无法从标题、大纲或场景线索推断、按跨场景处理）时，系统 SHALL NOT 按场景标签过滤候选：通过书级隔离与内容性质过滤后的全部候选按统一相关性参与排序与未验证曝光位竞争。带具体场景标签的查询 SHALL 命中该场景标签的技法以及通用身份技法；通用身份 MUST 包含空交集历史标签和显式 `general` 标签，MUST NOT 将 `["general"]` 误作仅匹配 `general` 查询的精确标签。

#### Scenario: 推断场景为 general 的章节召回非空

- **WHEN** 章节标题与大纲未命中任何场景关键词，推断场景为 `general`，且技法库内技法均携带具体场景标签（无一含 `general`）
- **THEN** 召回返回多于 0 条候选，包含相关性排序前列的技法与未验证新品曝光位条目

#### Scenario: 具体场景查询行为不变

- **WHEN** 章节上下文命中具体场景 `description`，库中同时存在标注 `["description"]`、`["dialogue"]` 与 `["general"]` 的技法
- **THEN** `description` 与 `general` 技法进入候选，`["dialogue"]` 技法被过滤，具体规范标签仍保持精确匹配语义

#### Scenario: 显式 general 标签命中具体场景

- **WHEN** 技法标签为 `["general"]` 且本章查询场景为 `dialogue`
- **THEN** 该技法作为通用身份进入候选，而不是被具体场景过滤排除

### Requirement: 召回先场景过滤后取数

统一检索 SHALL 先应用书级隔离、内容性质、停用状态与场景匹配等硬过滤，再按相关性、场景、历史反馈、置信度与近期饱和度排序取 `limit` 条；MUST NOT 先按数据库条数截断后再在内存过滤场景。排序并列时 MUST 使用入库时间、条目 id 等确定性键决胜；匹配项不足 `limit` 时返回实际匹配数量。

#### Scenario: 同置信匹配项多于 limit 时不截断

- **WHEN** 库中存在多于 `limit` 条相同置信度且场景匹配的技法，同时存在场景不匹配的技法
- **THEN** 返回的 `limit` 条全部场景匹配，不匹配技法不占用名额，且不再只按置信度决定名额

#### Scenario: 匹配项不足 limit 时按实际数量返回

- **WHEN** 场景匹配技法数量少于 `limit`
- **THEN** 召回返回全部匹配项，条数少于 `limit`，不产生虚构候选

### Requirement: 流水线注入指引与缺省配置一致

写作流水线的技法召回评估指引 SHALL 与运行时配置解析保持一致：未配置或配置缺失时按注入开启处理，仅显式配置关闭时才进入纯 shadow 模式；指引 MUST NOT 将 shadow 模式表述为默认行为。用户在编排会话中直接请求续写章节时，流水线 SHALL 同样执行候选评估与确认步骤，仅将确认后的技法注入 writer，MUST NOT 因未显式提及技法开关而跳过确认注入。

#### Scenario: 缺省配置下续写完成技法确认

- **WHEN** 项目未配置技法注入开关，用户在会话中直接要求续写下一章且快照返回技法候选
- **THEN** 流水线按注入开启执行评估，将确认的相关技法作为写作技法指导传入 writer，而非仅打印 shadow 报告

#### Scenario: 显式关闭时不注入

- **WHEN** 项目显式配置关闭技法注入，用户请求续写下一章
- **THEN** 流水线输出候选报告但不向 writer 注入技法内容
