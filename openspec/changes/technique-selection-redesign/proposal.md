# Proposal

## Why

写作技巧在写作时的选择面过窄（自动预选 2–3 条、候选 ≤5 条），「自动预选」只看相关度不看实际使用战绩；同时拆章/学习/CLI 三条沉淀路径不一致（拆章只有同名合并，学习才有相似合并，CLI 直接新建），同类技法无法随更多章节的学习迭代。结果是：好技巧难以被反复复用，差技巧无法被淘汰，技巧库越学越碎。

## What Changes

- **统一沉淀与同类迭代**：拆章、对话学习、CLI 提取走同一条沉淀管线——按规范化名称与内容相似度查重，命中则合并为同一条目的一次「迭代」（证据累积、问题标签/场景并集、补齐适用时机、更完整的指令/原理替换），未命中才新建；迭代 MUST NOT 降低既有 status 与 confidence；CLI 导入不再绕过该管线。
- **两级选择（全库池 → 规划后精挑）**：快照不再自动预选 2–3 条，改为产出「技法池」：从当前书全库抽取 40–50 条（约 80% 按实战可用度排序的「高使用」条目 + 约 20% 极少/从未使用条目的随机探索，按章节确定性随机）；拿到章纲/场景清单后由专职「技法挑选」子代理从池内挑选 8–20 条并产出按场景分组的整合写作要点（每条要点括注来源技法 id）；子代理失败时走算法兜底。
- **激活集合扩容与整合要点持久化**：`activate_techniques` 上限 3→20，支持携带并按章节/用途持久化整合要点；快照已激活时输出整合要点 + 激活卡；预算从 1000 token 放宽到容纳 8–20 条的整合要点。
- **评分闭环与实战可用度**：auditor 通过批量反馈入口一次提交 8–20 条的 was_used/评分/评语；评分更新 confidence 并计算「实战可用度 utility」（实际使用率 × 平均评分），作为 80% 高使用池的排序依据；被用且高分上升、被选未用下降、无反馈保持中性（高使用名额不足时按置信度补位，否则只走随机探索）；不自动改变 `verified` 状态。

**非目标（Non-Goals）**：

- 不改审计 38 维、修订、审批等既有流程；不改 `technique-review-loop` 的评审/转正/固化语义；不改内容性质双闸门语义。
- 不新增 HTTP/协议字段（纯 plugin + novel-store 侧改动）；不改 UI。
- 不做跨书共享；不引入向量检索（相似匹配用确定性文本相似度）。

## Capabilities

### New Capabilities

- `technique-pool-selection`: 全库技法池抽样（80% 高使用 + 20% 随机探索）、规划后精挑 8–20 条并整合、批量评分与实战可用度。

### Modified Capabilities

- `technique-retrieval`: 移除「快照自动预选 2–3 条」，改为快照输出技法池或已激活指导；激活集合上限 3→20 并支持整合要点；同步其余 requirement 的旧「自动预选」措辞。
- `technique-injection`: 注入从「自动预选 2–3 条」改为「两级选择后的 8–20 条整合要点」，预算调整。
- `technique-library`: 新增统一沉淀与同类迭代要求；同名合并改为「不得降级、可取高」。
- `technique-shadow-loop`: 候选/激活/审计/注入统计相关 requirement 的「自动预选」旧措辞改为精挑激活口径，auditor 支持批量反馈。
- `technique-review-loop`: 自评报告「技法使用」汇总由「自动预选」改为「技法池抽样、精挑入选」。

## Impact

- `packages/plugin`：`technique-retrieval.ts`（池抽样/可用度）、`technique-store.ts`（反馈统计）、`technique-activation.ts`（上限 20、guidance 持久化）、`tools/context.ts` 与 `context.ts`（快照输出）、`tools/technique.ts`（activate 参数/批量反馈）、新增 `agents/technique-curator.ts`、`agents/pipeline.ts`/`writer.ts`/`reviser.ts`/`auditor.ts`/`permissions.ts`/`novel-writer-v2.ts`、`technique-learn.ts`（相似合并/迭代）、`cli.ts`（导入走统一管线）。
- `packages/novel-store`：`technique_activation_state` 增加可空 `guidance` 列 + 幂等迁移。
- 兼容性：旧本地库自动补列、旧激活状态 guidance 为空；旧 `record_technique_feedback` 与 `confirm_techniques` 兼容保留。
