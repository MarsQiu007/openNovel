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
- 窗口内统计（仅 `source=active` 反馈）：`feedbackCount`、`usedCount`（was_used=1 条数）、`avgScore`（was_used=1 条目的平均分，无则为 null）；`utility = avgScore`（0–1）；窗口内没有 was_used=1 反馈时 `null`（中性）。shadow 候选反馈（`source=shadow_candidate`）不参与 utility（confidence 仍沿用既有全量贝叶斯口径）。
- 反馈去重：`technique_feedback` 以 `(technique_id, chapter_id)` 唯一（迁移先按该键去重保留最新、旧行回填 `active`）；同章同技法重复提交幂等覆盖为最新一条（score/was_used/comment/created_at），窗口统计不会同章重复加权。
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
- 池记录：抽样时将 `pool_ids`、`relevant_ids`（按同章上下文与 `hasSubstantiveSignal` 口径判定的池内条目）与上下文指纹 `context_hash`（章纲/场景清单/标题/focus/content_nature 的 hash）写入 `technique_pool_state`（`novel_id` + `chapter_id` + `purpose` 主键），供结构化精挑校验、「少于 8 条合法性」判定与池复用；章节删除时级联清理。
- 池复用：同章同用途再次进入池分支且 `context_hash` 一致时直接复用既有池记录（不重跑 `rankTechniques` 全库、不重复记 `technique.pool_sampled`）；`context_hash` 变化或记录缺失时重抽并覆盖。
- 池卡不双份进上下文：池卡由只读工具 `read_technique_pool(chapter_id, purpose)` 从池记录还原（按 `pool_ids` 取条目格式化）；`assemble_context_snapshot` 的池分支只输出池摘要（计数 + id 列表），不展开 50 张卡。
- 既有 `rankTechniques` 的 `unverified` 曝光位（2 条）仍只服务搜索/按需检索候选；池与兜底候选按「实质相关信号」筛选，不额外加曝光位。写作路径的探索由池的随机探索槽承担。

### D3：第二级：专职「技法挑选」子代理 + 工具内校验 + 全库算法兜底

- 新 agent `technique-curator`（subagent，`hidden: true` 不出现在用户可选列表）：输入由 pipeline 的 prompt 给出（章纲全文/场景清单/用户反馈），池卡由 curator 调用只读工具 `read_technique_pool(chapter_id, purpose)` 自取；只允许 `read_technique_pool` / `read_technique`，无写工具。
- 输出 JSON：`{"selected_ids": [...], "sections": [{"title": "场景1 · …", "points": [{"text": "…", "ids": ["…"], "reason": "为何适合本章场景/剧情需求"}]}]}`；要求 8–20 条、只选池内 id、每关键场景至少 1 条（若有合适）、按场景分组、每条要点括注来源技法 id 并给出 reason。
- **校验由工具代码执行（不能只靠 prompt）**：pipeline 是 LLM 编排，校验放在 `activate_techniques` 的结构化参数分支（`sections`）中，由工具在写库前确定性校验；任一项失败即返回结构化错误且不写激活状态，并记 `technique.curation.invalid`；pipeline 携带错误原因重派 curator 重试一次（最多 1 次），仍失败或子代理不可用时才以 `fallback: true` 重新调用：
  - `ids`（selected_ids）去重后 ⊆ `technique_pool_state.pool_ids`，数量 ≤20；少于 8 仅当 `relevant_ids.length < 8` 时合法；
  - `sections` 非空、标题非空（`ids` 为空且 `relevant_ids` 为空时允许 `sections` 为空）；每条 point 的 `text`、`reason` 非空；每条 point 的 `ids` 非空且 ⊆ selected_ids；
  - 所有 point 的 ids 并集 MUST 等于 selected_ids（覆盖全部入选）；
  - 工具确定性渲染 guidance（`- {text}（来源：{ids}｜理由：{reason}）`），渲染后 >3000 字符判非法；
  - `sections` 分支只允许 `mode="replace"`。
- 校验通过 → 工具渲染并 `activateTechniqueSet(replace, ids, guidance)`，记 `technique.curated`（按最终激活数）。
- **算法兜底（工具内执行）**：`activate_techniques(..., fallback: true)` 时（该分支忽略 ids/guidance/sections，`ids` 可传空数组），由工具以统一检索 `rankTechniques` 在当前书全库（不限于池内；章纲/场景清单/场景类型，revise 加 focus 与正文尾部）排序，只取达到实质相关信号的前 20 条（不足 8 如实少给，不凑数），机械按场景分组渲染 guidance（≤3000 字符：按相关度截断并保留来源 id 说明），以 `channel=auto_fallback` 激活并记 `technique.fallback`；校验/兜底失败均不写激活状态。
- **快照刷新**：激活成功（curated 或 fallback）后，pipeline MUST 重新调用 `assemble_context_snapshot(purpose=...)` 取得「已激活」快照（整合要点 + id/名称清单），或直接使用工具返回的 guidance；MUST NOT 把步骤 2 的池快照作为写作指导传给 writer/reviser。
- **保底**：`ctx.agent` 为 writer/reviser 且该章节用途尚无激活状态行时（pipeline 未走 2.5 或子代理失败），`assemble_context_snapshot` 在代码内执行同一全库兜底并写入激活集合（channel=auto_fallback，记 `technique.fallback`）与机械分组要点；pipeline 等编排方调用则只返回池（不激活）。
- **清空语义**：「尚无激活状态」指该章该用途无状态行；pipeline 以 `replace` 空列表清空后状态行仍存在（视为本轮显式不用技法），快照不再建池或兜底，writer 可按需 `search_techniques` + `activate_techniques(add)`。
- **入口限定**：池构建与兜底只在 `assemble_context_snapshot` 工具入口执行；`context-render.ts` 的 `loadNovelSnapshot`（系统上下文注入）走 `skipTechniques: true`，不建池、不写激活状态、不记技法指标。
- 快照已激活时输出 guidance + 激活 id/名称清单（不展开完整卡，见 D4）；尚无激活状态时输出技法池摘要（完整池卡由 curator 经 `read_technique_pool` 自取）。`outline`/`audit` 与 shadow 模式保持只读候选（≤5）。
- revise 阶段（pipeline 步骤 5）同样走「`assemble_context_snapshot(purpose="revise", focus=审计问题/用户反馈)` → curator → `activate_techniques(sections=..., purpose="revise")`（失败 `fallback: true`）→ reviser」。

### D4：激活上限、guidance 持久化与快照精简

- `activate_techniques` / `activateTechniqueSet` 上限 3→20（`ACTIVATION_LIMIT = 20`）；`add` 合并后 ≤20。
- `technique_activation_state` 新增可空 `guidance text` 列；replace 空列表时清空。迁移放在 `migrateTechniqueRetrieval`（幂等 ALTER）。
- `assemble_context_snapshot` 读状态时一并读 guidance 并放入输出/metadata。
- 移除 `activateTechniqueSet` 里对激活卡片的 1000-token `trimTechniquesToBudget` 裁剪（条数上限 8–20 已由挑选约束；否则 20 条会被砍回 ~10 条）；预算常量改为 `GUIDANCE_BUDGET_TOKENS = 2000`，只约束整合要点文本；`guidance` 字符上限 3000 字符（≈2000 token）。
- `replace` 时 guidance 同步替换：传了 guidance 用传入值，未传则清空旧 guidance（避免旧要点残留对应错集合）；`add` 模式不改动既有 guidance（仅替换 ids）；需要新要点时由调用方以 `replace` 重传。
- 快照 metadata 增 `active_technique_briefs`（`[{ id, name, instruction, source }]`，从激活集合原始条目读取）——仅 pipeline 等编排方调用时返回，供组装 auditor 的 `retrieved_techniques`；writer/reviser 调用不返回 briefs，其可见输出只有整合要点与 id/名称清单（细节用 `read_technique`）。
- 已激活时 writer/reviser 快照只输出「整合要点 + 激活 id/名称清单」，MUST NOT 默认展开 8–20 张完整技法卡（不输出逐条 instruction/whenToUse 全文），需要细节用 `read_technique` 按需读取；auditor 评估输入的待评估技法仍带原始 instruction（不是 guidance 的转述）。

### D5：批量反馈与审计质量

- 指标：新增 `technique.pool_sampled`（池构建时记池大小，复用池不重复记）、`technique.curated`（仅 `sections` 结构化精挑校验通过时按最终激活数记；writer/reviser 的按需 activate 不记）、`technique.curation.invalid`（每次结构化精挑校验失败 +1）、`technique.fallback`（`fallback: true` 工具兜底或 writer/reviser 兜底快照时 +1）；`technique.auto_selected` 随 `selectAutoRecommendedWithStats` 删除；`technique.retrieved` 仅由 shadow/outline 候选检索与兜底候选产生。自评报告「技法使用」小节的汇总行改为「技法池抽样 · 精挑入选 · 校验失败 · 兜底选择 · 按需搜索 · 空结果」。
- 新增工具 `record_technique_feedback_batch`：`{chapter_id, items: [{technique_id, was_used, score?, comment?}]}`，items 1–20 条；逐条走与单条相同的校验（章节属于当前书、注入模式要求激活、score 归一到 0–1）、按 `(technique_id, chapter_id)` 幂等 upsert 写 feedback（同批重复 technique_id 以最后一条为准）、更新 confidence、记指标；`was_used=true` 时 score 必填（缺失该条判非法），`was_used=false` 时 score/comment 可省略（落库 score 记 0）。返回 `{ saved, rejected: [{ index, technique_id, reason }] }`：章节不存在等结构性错误整批失败，其余逐条校验失败的条目被拒绝并返回原因，合法条目照常落库。单条 `record_technique_feedback` 保留（同幂等、同 source 标记）。
- 审计 prompt：auditor 先判定每条技法是否实际使用；只对实际使用的条目给出 0–1 评分与评语；未使用条目只需 `was_used=false` 一次批量提交，避免 8–20 条一次性细评导致质量打折。

### D6：统一沉淀与同类迭代

- `saveTechniqueTx`（三条路径共用）增加「相似匹配」：先规范化同名（完全一致即合并）；否则计算候选与同书现有条目的文本相似度——沿用检索去重口径：指令 bigram Jaccard ≥ 0.92 且 名称 bigram ≥ 0.5 → 取最高分条目合并；不满足 → 新建。查重/相似匹配 MUST 跳过 archived/retired 条目（不得把新学技法合并进已停用条目）。常量为命名常量，补误合并边界测试。
- 迭代合并（`mergeTechniqueEvidenceTx` 扩展）：证据去重追加；`problem_tags` 并集；`scene_types` 并集；`when_to_use` 空则补；`instruction`/`principle` 以更长（更完整）文本替换；status 与 confidence 不降级；刷新 FTS。
- CLI `importTechniquesFromJson` 改走 `saveTechniqueTx`（保留 seed 的 verified/0.8 语义：通过选项传入）。
- 合并时 status 不降级、可取高（`verified` 优先于 `unverified`），confidence 取较高值；这样种子导入（verified/0.8）命中已有 unverified 条目时提升为 verified，同时满足“不得降级”。
- 显式确认通道（防误合/漏合）：
  - `merge_target_id` 保留：显式指定时直接合并到该条目（优先于自动相似匹配，不受相似阈值限制）；
  - `save_technique` / `save_chapter_techniques` 新增可选 `force_new`：跳过自动相似合并直接新建（显式拒绝误合）；
  - 自动相似合并的返回结果 SHALL 区分命中方式（`matched_by: "explicit" | "name" | "similarity"`）并带 `similarity` 分数，写入工具输出便于审计；
  - 未达合并阈值但进入提示区的相近候选（指令 bigram Jaccard ≥ 0.70 且名称 bigram ≥ 0.40 为提示阈值）在返回中最多提示 3 条 `similar_candidates`（id/名称/相似度），调用方确认后可带 `merge_target_id` 显式合并（漏合通道）；
  - 互斥规则：`merge_target_id` 与 `force_new` 同时传入 MUST 以参数错误拒绝；`merge_target_id` 成功时 `matched_by: "explicit"`。
- embedding 语义相似度不引入，留待后续（非目标）。

## Risks / Trade-offs

- 池 50 含 36 高使用 + 9 探索 + ≤5 相关保底：相关保底不足时池会小于 50，靠 curator 语义筛选；兜底不受池内限制（全库统一检索）。
- curator 额外 LLM 调用：每章 +1 次；失败或校验不通过走全库算法兜底。
- 阈值过松会把不同技法合错：除保守阈值外，提供 `merge_target_id` / `force_new` 显式通道、返回 `matched_by`/`similarity` 与 `similar_candidates` 提示；embedding 留后续。
- utility 是单臂自评派生，不等于因果：20 章窗口与随机探索对照只能降低偏差，`verified` 仍需作者确认。
- guidance 引入新的持久化列与 `technique_pool_state` 表：旧库需要幂等迁移/建表；空 guidance 对旧行为兼容。
- 校验、兜底、快照刷新都必须是工具/代码路径（不是 prompt 口头约定），并有对应测试；否则 LLM 可能跳过校验把非法集合直接写入激活状态。
