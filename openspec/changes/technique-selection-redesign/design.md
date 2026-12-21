# Design

## Context

当前实现：`assemble_context_snapshot(purpose=draft/revise)` 走 `rankTechniques` 相关度排序 → `selectAutoRecommendedWithStats` 取 2–3 条自动激活 + 最多 5 条候选；`activate_techniques` 上限 3；auditor 逐条 `record_technique_feedback`。沉淀侧：`save_chapter_techniques`（拆章）与学习流程最终都走 `saveTechniqueTx`，但只有学习流程会先 `search_techniques` 并显式 `merge_target_id`；CLI 导入直接 `upsertTechnique` 新建 id。反馈只影响 `confidence`，`usage_count` 是“注入即 +1”，没有可用的“实战可用度”。

## Goals / Non-Goals

**Goals:**

- 形成「全库池 ≤50（36 高使用 + 9 随机探索 + ≤5 内容相关保底）→ 章纲驱动精挑 8–20 + 整合要点 → 章节后批量评分 → 窗口化可用度/置信度提升」的闭环。
- 拆章 / 学习 / CLI 沉淀统一，同类技法可迭代合并，并提供显式合并/新建确认通道。
- 激活上限 3→20 与整合要点持久化；已激活快照精简；auditor 批量反馈且只细评实际使用条目。

**Non-Goals:**

- 不改 38 维审计、修订、审批等既有流程；不改协议/HTTP/UI；不引入向量检索或新依赖。
- 不做自动因果推断（单章单版本无反事实对照）；不引入 embedding 相似度（后续可替换）。

## Decisions

### D1：实战可用度 utility（窗口化、饱和度降权、不惩罚未使用）

- 统计窗口：`UTILITY_WINDOW_CHAPTERS = 20`——当前章节号向前 20 章（含当前章）内的该技法反馈；`chapterOrder` 未知时退化为按创建时间最近 `UTILITY_WINDOW_FALLBACK_FEEDBACKS = 10` 条反馈。
- 窗口内统计：`feedbackCount`、`usedCount`（was_used=1 条数）、`avgScore`（was_used=1 条目的平均分，无则为 null）；`utility = avgScore`（0–1）；窗口内没有 was_used=1 反馈时 `null`（中性）。
- `was_used=false` 的反馈不计入 utility（8–20 条里 writer 只能落实少数，被选中但本轮没用到不能归罪于技法）；它仍按现有 `updateConfidenceFromFeedback` 的全量贝叶斯口径影响 `confidence`——轻微负面只由 confidence 承担。
- `usage_count` 是注入计数（写章成功即给本图激活集合全部 +1），**不**作为 utility 依据。
- 高使用池排序：`base = utility ?? confidence`；`saturationCount` 复用 `loadRetrievalSignals` 的近 14 章 `usage_ledger` 窗口；`saturationPenalty = min(0.25, saturationCount × 0.04)`（与 `rankTechniques` 同一组常量）；`priority = base − saturationPenalty`；按 priority 降序、窗口 usedCount 降序、confidence 降序、createdAt 升序、id 升序取「高使用」名额。
- 对照与因果边界：单章单版本无法构造反事实对照。随机探索槽（确定性随机、不受历史战绩影响）提供无偏对照样本，可与高使用槽的反馈表现对照观察；本提案不据此自动推断因果，`verified` 仍需作者确认；成对生成 A/B 验证留待后续。

### D2：全库技法池（第一级，三槽）

- 常量：`POOL_SIZE = 50`，`POOL_HIGH_USE_SLOTS = 36`，`POOL_EXPLORE_SLOTS = 9`，`POOL_RELEVANCE_SLOTS = 5`。
- 范围与顺序：当前书库 → 硬过滤（沿用书级隔离、内容性质双闸门、排除 archived/retired）→ 依次取三槽，槽间互斥去重：
  1. 高使用 36：按 D1 priority 排序取前 36。
  2. 随机探索 9：从剩余条目里筛「极少或从未被使用」（全期 was_used=1 反馈数 ≤ 1），用确定性随机（seed = hash(novelId + chapterNumber + purpose)）抽 9；合格不足 9 时从剩余条目用同一确定性随机补足。
  3. 内容相关保底 ≤5：对剩余（未入池）条目以当前章上下文（章纲、场景清单、场景类型；revise 加 focus/用户反馈与当前正文尾部）跑统一检索 `rankTechniques`，只取达到实质相关信号（`sceneExact` 或 `lexicalMatch ≥ 0.15` 或 `problemMatch ≥ 0.5`，与既有口径一致）的前 5；不足 5 条不凑数（池为 45–50 条）。
- 高使用与探索名额 MUST NOT 以内容相关性为前置过滤；内容相关保底只作补充槽。可用技法 ≤50 条全取。
- 随机必须确定性（同章两次快照一致，便于测试与可复现）。
- 池卡输出：`[id] 名称｜场景｜适用｜问题标签｜近20章：用N次·评M次·均分X｜置信度｜指令摘要`（战绩为窗口统计，无已使用反馈时均分显示「—」）。
- 池抽样沿用 shadow log 记录（小说/章节/场景摘要/池 id 与名称）。
- 既有 `rankTechniques` 的 `unverified` 曝光位（2 条）仍只服务搜索与兜底候选；写作路径的探索由池的随机探索槽承担，不再另加曝光位。

### D3：第二级：专职「技法挑选」子代理 + 全库算法兜底

- 新 agent `technique-curator`（subagent，`hidden: true` 不出现在用户可选列表）：输入由 pipeline 的 prompt 给出（章纲全文/场景清单/用户反馈/池卡原文），只允许 `read_technique` 可选查看详情，无写工具。
- 输出 JSON：`{"selected_ids": [...], "sections": [{"title": "场景1 · …", "points": [{"text": "…", "ids": ["…"], "reason": "为何适合本章场景/剧情需求"}]}]}`；要求 8–20 条、只选池内 id、每关键场景至少 1 条（若有合适）、按场景分组、每条要点括注来源技法 id 并给出 reason。
- pipeline 校验（全部通过才激活；任一不通过 → 兜底）：
  - `selected_ids` 去重后 ⊆ 池内 id，数量 ≤20；少于 8 仅在池内达到实质相关信号的候选不足 8 时合法；
  - sections 非空、标题非空；每条 point 的 text、reason 非空；每条 point 的 ids 非空且 ⊆ `selected_ids`；
  - 所有 point 的 ids 并集 MUST 覆盖 `selected_ids`（每个入选技法至少被一条要点引用）；
  - 渲染后的 guidance ≤3000 字符。
- 渲染格式：按 section 标题分组，每条要点渲染为 `- {text}（来源：{ids}｜理由：{reason}）`（由 pipeline 确定性渲染，不信任子代理的自由文本格式）。
- 校验通过 → `activate_techniques(purpose="draft", mode="replace", ids=selected_ids, guidance=渲染文本)`；失败 → 机械兜底并 `activate_techniques(..., fallback: true)`。
- 算法兜底（非法/失败/保底）：用统一检索 `rankTechniques` 以章纲上下文在**全库**（不限于池内）排序，只取达到实质相关信号的前 20 条（不足 8 如实少给，不凑数），机械按场景分组渲染 guidance 并激活（channel=auto_fallback）。
- 快照已激活时输出 guidance + 激活 id/名称清单（不展开完整卡，见 D4）；未激活时输出技法池（供 pipeline 交给 curator）。`outline/audit` 与 shadow 模式保持只读候选（≤5）。
- **保底**：`ctx.agent` 为 writer/reviser 且该章节用途尚无激活状态时（pipeline 未走 2.5 或子代理失败），快照 MUST 走同一全库算法兜底取 8–20 条并写入激活集合（channel=auto_fallback）与机械分组要点；pipeline 等编排方调用则只返回池（不激活）。`outline`/`audit` 与 shadow 模式仍只读候选（≤5）。
- revise 阶段（pipeline 步骤 5）同样走「`assemble_context_snapshot(purpose="revise", focus=审计问题/用户反馈)` → curator → `activate_techniques(purpose="revise", replace, ids, guidance)` → reviser」。

### D4：激活上限、guidance 持久化与快照精简

- `activate_techniques` / `activateTechniqueSet` 上限 3→20（`ACTIVATION_LIMIT = 20`）；`add` 合并后 ≤20。
- `technique_activation_state` 新增可空 `guidance text` 列；replace 空列表时清空。迁移放在 `migrateTechniqueRetrieval`（幂等 ALTER）。
- `assemble_context_snapshot` 读状态时一并读 guidance 并放入输出/metadata。
- 移除 `activateTechniqueSet` 里对激活卡片的 1000-token `trimTechniquesToBudget` 裁剪（条数上限 8–20 已由挑选约束；否则 20 条会被砍回 ~10 条）；预算常量改为 `GUIDANCE_BUDGET_TOKENS = 2000`，只约束整合要点文本；`guidance` 字符上限 3000 字符（≈2000 token，超限截断）。
- `add` 模式不改动既有 guidance（仅替换 ids）；需要新要点时由调用方以 `replace` 重传。
- 已激活时 writer/reviser 快照只输出「整合要点 + 激活 id/名称清单」，MUST NOT 默认展开 8–20 张完整技法卡（不输出逐条 instruction/whenToUse 全文），需要细节用 `read_technique` 按需读取；auditor 评估输入的待评估技法仍带原始 instruction（不是 guidance 的转述）。

### D5：批量反馈与审计质量

- 指标：新增 `technique.pool_sampled`（池构建时记池大小）、`technique.curated`（`activate_techniques` 成功时按最终激活数记）、`technique.fallback`（writer/reviser 兜底快照或 pipeline 以 `fallback: true` 激活时 +1）；`technique.auto_selected` 随 `selectAutoRecommendedWithStats` 删除；`technique.retrieved` 仅由 shadow/outline 候选检索与兜底候选产生。自评报告「技法使用」小节的四段行改为「技法池抽样 · 精挑入选 · 按需搜索 · 空结果」。
- 新增工具 `record_technique_feedback_batch`：`{chapter_id, items: [{technique_id, was_used, score?, comment?}]}`，items 1–20 条；逐条走与单条相同的校验（章节属于当前书、注入模式要求激活、score 归一到 0–1）、写 feedback、更新 confidence、记指标；`was_used=true` 时 score 必填（缺失该条判非法），`was_used=false` 时 score/comment 可省略（落库 score 记 0）。单条 `record_technique_feedback` 保留。
- 审计 prompt：auditor 先判定每条技法是否实际使用；只对实际使用的条目给出 0–1 评分与评语；未使用条目只需 `was_used=false` 一次批量提交，避免 8–20 条一次性细评导致质量打折。

### D6：统一沉淀与同类迭代

- `saveTechniqueTx`（三条路径共用）增加「相似匹配」：先规范化同名（完全一致即合并）；否则计算候选与同书现有条目的文本相似度——沿用检索去重口径：指令 bigram Jaccard ≥ 0.92 且 名称 bigram ≥ 0.5 → 取最高分条目合并；不满足 → 新建。查重/相似匹配 MUST 跳过 archived/retired 条目（不得把新学技法合并进已停用条目）。常量为命名常量，补误合并边界测试。
- 迭代合并（`mergeTechniqueEvidenceTx` 扩展）：证据去重追加；`problem_tags` 并集；`scene_types` 并集；`when_to_use` 空则补；`instruction`/`principle` 以更长（更完整）文本替换；status 与 confidence 不降级；刷新 FTS。
- CLI `importTechniquesFromJson` 改走 `saveTechniqueTx`（保留 seed 的 verified/0.8 语义：通过选项传入）。
- 合并时 status 不降级、可取高（`verified` 优先于 `unverified`），confidence 取较高值；这样种子导入（verified/0.8）命中已有 unverified 条目时提升为 verified，同时满足“不得降级”。
- 显式确认通道（防误合/漏合）：
  - `merge_target_id` 保留：显式指定时直接合并到该条目（优先于自动相似匹配，不受相似阈值限制）；
  - `save_technique` / `save_chapter_techniques` 新增可选 `force_new`：跳过自动相似合并直接新建（显式拒绝误合）；
  - 自动相似合并的返回结果 SHALL 区分命中方式（`matched_by: "name" | "similarity"`）并带 `similarity` 分数，写入工具输出便于审计；
  - 未达合并阈值但进入提示区的相近候选（指令 bigram Jaccard ≥ 0.70 且名称 bigram ≥ 0.40 为提示阈值）在返回中最多提示 3 条 `similar_candidates`（id/名称/相似度），调用方确认后可带 `merge_target_id` 显式合并（漏合通道）。
- embedding 语义相似度不引入，留待后续（非目标）。

## Risks / Trade-offs

- 池 50 含 36 高使用 + 9 探索 + ≤5 相关保底：相关保底不足时池会小于 50，靠 curator 语义筛选；兜底不受池内限制（全库统一检索）。
- curator 额外 LLM 调用：每章 +1 次；失败或校验不通过走全库算法兜底。
- 阈值过松会把不同技法合错：除保守阈值外，提供 `merge_target_id` / `force_new` 显式通道、返回 `matched_by`/`similarity` 与 `similar_candidates` 提示；embedding 留后续。
- utility 是单臂自评派生，不等于因果：20 章窗口与随机探索对照只能降低偏差，`verified` 仍需作者确认。
- guidance 引入新的持久化列：旧库需要幂等迁移；空 guidance 对旧行为兼容。
