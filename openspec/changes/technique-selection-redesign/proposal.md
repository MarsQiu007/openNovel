# Proposal

## Why

写作技巧在写作时的选择面过窄（自动预选 2–3 条、候选 ≤5 条），「自动预选」只看相关度不看实际使用战绩；同时拆章/学习/CLI 三条沉淀路径不一致（拆章只有同名合并，学习才有相似合并，CLI 直接新建），同类技法无法随更多章节的学习迭代。结果是：好技巧难以被反复复用，差技巧无法被淘汰，技巧库越学越碎。

## What Changes

- **统一沉淀与同类迭代**：拆章、对话学习、CLI 提取与种子导入走同一条沉淀管线——按规范化名称与内容相似度查重，命中则合并为同一条目的一次「迭代」（证据累积、问题标签/场景并集、补齐适用时机、更完整的指令/原理替换），未命中才新建；迭代 MUST NOT 降低既有 status 与 confidence；CLI 导入不再绕过该管线。自动相似合并返回命中方式与相似度，保留 `merge_target_id` 显式合并与 `force_new` 显式新建通道，相近未达阈值的候选以 similar_candidates 提示。
- **两级选择（全库池 → 规划后精挑）**：快照不再自动预选 2–3 条，改为产出「技法池」：从当前书全库抽取最多 50 条——36 条按实战可用度排序的「高使用」条目 + 9 条极少/从未使用条目的确定性随机探索 + 最多 5 条按当前章上下文检索的内容相关保底条目；拿到章纲/场景清单后由专职「技法挑选」子代理从池内挑选 8–20 条并产出按场景分组的整合写作要点（每条含正文、来源技法 id 与适用理由）。子代理输出的结构化 sections 由 `activate_techniques` 工具代码校验（池内 id、要点 ids ⊆ selected_ids 且覆盖全部入选、含 reason、≤3000 字符）；校验失败或子代理失败时以 `fallback: true` 由工具从全库统一检索兜底（不限于池内）；激活成功后 pipeline 重新取已激活快照再交付 writer/reviser。
- **激活集合扩容与整合要点持久化**：`activate_techniques` 上限 3→20，支持携带并按章节/用途持久化整合要点；已激活时快照向 writer/reviser 输出整合要点与激活 id/名称清单（不展开 8–20 张完整技法卡，完整指令按需 `read_technique`），快照 metadata 另带 `active_technique_briefs` 供 pipeline 组装 auditor 的原始 instruction；预算从 1000 token 放宽到容纳 8–20 条的整合要点。
- **评分闭环与实战可用度**：auditor 批量反馈时只对实际使用条目给出评分与评语（未使用条目统一 `was_used=false` 即可）；评分更新 confidence；「实战可用度 utility」取最近 20 章窗口内 `source=active` 且 was_used=true 反馈的平均分（`was_used=false` 不惩罚，旧战绩随窗口淡出），并叠加近期饱和度降权作为高使用池排序依据；不自动改变 `verified` 状态。
- **反馈口径与成本优化**：`technique_feedback` 增 `source`（active/shadow_candidate）与 `(technique_id, chapter_id)` 幂等唯一键，utility 只统计 active 反馈；批量反馈逐条返回 saved/rejected；同章同用途池记录按 `context_hash` 复用，池卡由 curator 用只读 `read_technique_pool` 自取（快照池分支只给摘要，不双份进上下文）；curator 校验失败带错误原因重试 1 次后再兜底，并记 `technique.curation.invalid`。

**非目标（Non-Goals）**：

- 不改审计 38 维、修订、审批等既有流程；不改 `technique-review-loop` 的评审/转正/固化语义；不改内容性质双闸门语义。
- 不新增 HTTP/协议字段（纯 plugin + novel-store 侧改动）；不改 UI。
- 不做跨书共享；不引入向量/embedding 相似度（相似匹配用确定性文本相似度，后续可替换为 embedding）。
- 不做单臂评分推导因果（随机探索槽仅作无偏对照观测，`verified` 仍由作者确认；成对生成 A/B 验证留待后续）。

## Capabilities

### New Capabilities

- `technique-pool-selection`: 全库技法池三槽抽样（36 高使用 + 9 随机探索 + ≤5 内容相关保底）、规划后精挑 8–20 条并整合校验、批量评分与窗口化实战可用度。

### Modified Capabilities

- `technique-retrieval`: 移除「快照自动预选 2–3 条」，改为快照输出技法池或已激活指导；激活集合上限 3→20 并支持整合要点；已激活快照不展开原始卡；兜底检索走全库；同步其余 requirement 的旧「自动预选」措辞。
- `technique-injection`: 注入从「自动预选 2–3 条」改为「两级选择后的 8–20 条整合要点」，预算调整；已激活注入不展开原始技法卡。
- `technique-library`: 新增统一沉淀与同类迭代要求；同名合并改为「不得降级、可取高」；增加显式合并/新建确认通道与相似候选提示。
- `technique-shadow-loop`: 候选/激活/审计/注入统计相关 requirement 的「自动预选」旧措辞改为精挑激活口径，auditor 支持批量反馈并对照原始 instruction。
- `technique-review-loop`: 自评报告「技法使用」汇总由「自动预选」改为「技法池抽样、精挑入选」。

## Impact

- `packages/plugin`：`technique-retrieval.ts`（池抽样/窗口化 utility/饱和度）、`technique-store.ts`（窗口反馈统计）、`technique-activation.ts`（上限 20、guidance 持久化）、`tools/context.ts` 与 `context.ts`（快照输出/已激活精简）、`tools/technique.ts`（activate 参数/批量反馈/显式合并通道）、新增 `agents/technique-curator.ts`、`agents/pipeline.ts`/`writer.ts`/`reviser.ts`/`auditor.ts`/`permissions.ts`/`novel-writer-v2.ts`、`technique-learn.ts`（相似合并/迭代）、`cli.ts`（导入走统一管线）。
- `packages/novel-store`：`technique_activation_state` 增加可空 `guidance` 列 + 幂等迁移；新增 `technique_pool_state` 表（`pool_ids` / `relevant_ids` / `context_hash`）；`technique_feedback` 增 `source` 列与 `(technique_id, chapter_id)` 唯一索引（迁移先去重）。
- 兼容性：旧本地库自动补列、旧激活状态 guidance 为空、旧反馈行回填 source=active；旧 `record_technique_feedback` 与 `confirm_techniques` 兼容保留。
- 新增工具：`record_technique_feedback_batch`、`read_technique_pool`（工具清单及工具数断言同步）。
