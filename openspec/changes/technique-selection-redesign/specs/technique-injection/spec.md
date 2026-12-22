# Spec Delta

## MODIFIED Requirements

### Requirement: 开启后按预算注入 writer prompt

注入开关开启且处于写作或修订阶段时，系统 SHALL 交付两级选择后的写作指导：先向 pipeline 提供最多 50 条全库技法池的摘要（36 高使用 + 9 随机探索 + ≤5 内容相关保底；池卡由 curator 经 `read_technique_pool` 读取），再由规划后精挑出的 8–20 条激活集合及其整合写作要点注入 writer/reviser 上下文；整合要点 SHALL 按场景分组、每条括注来源技法 id 与适用理由（reason），预算上限 SHALL 为 2000 token（≈3000 字符）：curator 结构化输出渲染后超限判非法并重试一次，仍超限才走兜底，兜底 guidance 按相关度裁剪要点并保留来源 id 说明；已激活时注入给 writer/reviser 的 SHALL 是整合要点与激活 id/名称清单，MUST NOT 默认展开 8–20 张完整技法卡（完整指令经 `read_technique` 按需读取）；未激活的池条目 MUST NOT 作为正文指令；每条最终激活技法 MUST 在章节正文成功落库或修订落库时记录使用次数与最近使用时间。检索与激活 MUST NOT 按置信度或状态硬过滤 `unverified` 技法，仅对停用或归档条目硬排除。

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
