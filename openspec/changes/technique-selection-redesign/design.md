# Design

## Context

当前实现：`assemble_context_snapshot(purpose=draft/revise)` 走 `rankTechniques` 相关度排序 → `selectAutoRecommendedWithStats` 取 2–3 条自动激活 + 最多 5 条候选；`activate_techniques` 上限 3；auditor 逐条 `record_technique_feedback`。沉淀侧：`save_chapter_techniques`（拆章）与学习流程最终都走 `saveTechniqueTx`，但只有学习流程会先 `search_techniques` 并显式 `merge_target_id`；CLI 导入直接 `upsertTechnique` 新建 id。反馈只影响 `confidence`，`usage_count` 是“注入即 +1”，没有可用的“实战可用度”。

## Goals / Non-Goals

**Goals:**

- 形成「全库池 40–50（80% 高使用 + 20% 随机探索）→ 章纲驱动精挑 8–20 + 整合要点 → 章节后批量评分 → 可用度/置信度提升」的闭环。
- 拆章 / 学习 / CLI 沉淀统一，同类技法可迭代合并。
- 激活上限 3→20 与整合要点持久化；auditor 批量反馈。

**Non-Goals:**

- 不改 38 维审计、修订、审批等既有流程；不改协议/HTTP/UI；不引入向量检索或新依赖。

## Decisions

### D1：实战可用度 utility

- 由 feedback 派生：`usedCount`（was_used=1 条数）、`feedbackCount`、`usedRate = usedCount/feedbackCount`、`avgScore = 已使用条目的平均分`；`utility = usedRate * avgScore`（0–1）；无反馈时 `null`（中性）；有反馈但 usedCount=0 时 utility=0（负面信号）。
- 现有 `confidence`（贝叶斯）继续保留并由 `updateConfidenceFromFeedback` 更新；utility 是“可被再次选中”的可用性排序依据，不改状态（不自动 verified）。
- `usage_count` 是注入计数（写章成功即给本图激活集合全部 +1），**不**作为“高使用”依据。

### D2：全库技法池（第一级）

- 常量：`POOL_SIZE = 45`，`EXPLORE_RATIO = 0.2`（→ 36 高使用 + 9 探索）。
- 范围：当前书库、排除 archived/retired、内容性质双闸门之后；**不做内容相关性过滤**（全库）。
- 取数：高使用排序键 = 有反馈且 usedCount>0 的按 `utility` 降序（并列 usedCount、confidence、createdAt）→ 无反馈（null，中性，按 confidence 排序）→ 有反馈但 usedCount=0（utility=0，负面信号）取 36；从余下条目里筛「极少/从未使用」（usedCount ≤ 1），用确定性随机（seed = hash(novelId + chapterNumber + purpose)）抽 9。若某一侧不足，从剩余池按顺序/随机补足；库 ≤45 全取。
- 随机必须确定性（同章两次快照结果一致，便于测试与可复现）。
- 池抽样沿用 shadow log 记录（小说/章节/场景摘要/池 id 与名称），与既有检索日志同表。
- 既有 `rankTechniques` 的 `unverified` 曝光位（2 条）仍只服务搜索与兜底候选；写作路径的探索由池的 20% 随机探索承担，不再另加曝光位。
- 池卡输出：`[id] 名称｜场景｜适用｜问题标签｜用N次/评M次/均分X｜置信度｜指令摘要`。

### D3：第二级：专职「技法挑选」子代理 + 算法兜底

- 新 agent `technique-curator`（subagent，`hidden: true` 不出现在用户可选列表）：输入由 pipeline 的 prompt 给出（章纲全文/场景清单/用户反馈/池卡原文），无写工具（只允许 `read_technique` 可选查看详情）。
- 输出 JSON：`{"selected_ids": [...], "sections": [{"title": "场景1 · …", "points": [{"text": "…", "ids": ["…"]}]}]}`；要求 8–20 条、只选池内 id、每关键场景至少 1 条（若有合适）、按场景分组、每要点括注 id。
- pipeline 步骤 2.5：派发 curator → 校验（id ⊆ 池、数量 ≤20；池外 id 或超 20 判非法；少于 8 仅在池内可匹配候选不足时合法）→ `activate_techniques(purpose="draft", mode="replace", ids=selected_ids, guidance=渲染文本)`；校验失败/子代理失败 → 兜底：用 `rankTechniques`（以章纲为上下文）在池内排序取前 20 且只取达到相关信号的（不足 8 如实少给），机械按场景分组为 guidance。
- 快照在已激活时输出 `guidance` 文本 + 激活卡；未激活时输出技法池（供 pipeline 交给 curator）。`outline/audit` 与 shadow 模式保持只读候选（≤5）。
- **保底**：`writer`/`reviser` 调用快照且该章节用途尚无激活状态（pipeline 未走 2.5 或子代理失败）× `ctx.agent` 为 writer/reviser → 快照以算法兜底从池内按章纲相关度选出 8–20 条并写入激活集合（channel=auto_fallback）与机械分组要点；pipeline 等编排方调用则只返回池（不激活）。`outline`/`audit` 与 shadow 模式仍只读候选（≤5）。
- revise 阶段（pipeline 步骤 5）同样走「`assemble_context_snapshot(purpose="revise", focus=审计问题/用户反馈)` → curator → `activate_techniques(purpose="revise", replace, ids, guidance)` → reviser」。

### D4：激活上限与 guidance 持久化

- `activate_techniques` / `activateTechniqueSet` 上限 3→20（`ACTIVATION_LIMIT = 20`）；`add` 合并后 ≤20。
- `technique_activation_state` 新增可空 `guidance text` 列；replace 空列表时清空。迁移放在 `migrateTechniqueRetrieval`（幂等 ALTER）。
- `assemble_context_snapshot` 读状态时一并读 guidance 并放入输出/metadata。
- 移除 `activateTechniqueSet` 里对激活卡片的 1000-token `trimTechniquesToBudget` 裁剪（条数上限 8–20 已由挑选约束；否则 20 条会被砍回 ~10 条）；预算常量改为 `GUIDANCE_BUDGET_TOKENS = 2000`，只约束整合要点文本；`guidance` 字符上限 3000 字符（≈2000 token，超限截断）。
- `add` 模式不改动既有 guidance（仅替换 ids）；需要新要点时由调用方以 `replace` 重传。

### D5：批量反馈

- 指标：新增 `technique.pool_sampled`（池构建时记池大小）、`technique.curated`（`activate_techniques` 成功时按最终激活数记）、`technique.fallback`（writer/reviser 兜底快照或 pipeline 以 `fallback: true` 激活时 +1）；`technique.auto_selected` 随 `selectAutoRecommendedWithStats` 删除；`technique.retrieved` 仅由 shadow/outline 候选检索与兜底候选产生。自评报告「技法使用」小节的四段行改为「技法池抽样 · 精挑入选 · 按需搜索 · 空结果」。
- 新增工具 `record_technique_feedback_batch`：`{chapter_id, items: [{technique_id, score, was_used, comment}]}`；逐条走与单条相同的校验（章节属于当前书、注入模式要求激活、score 归一到 0–1）、写 feedback、更新 confidence、记指标；单条 `record_technique_feedback` 保留。
- 审计 prompt 改为对激活集合一次性批量提交。

### D6：统一沉淀与同类迭代

- `saveTechniqueTx`（三条路径共用）增加「相似匹配」：先规范化同名（完全一致即合并）；否则计算候选与同书现有条目的文本相似度——沿用检索去重口径：指令 bigram Jaccard ≥ 0.92 且 名称 bigram ≥ 0.5 → 取最高分条目合并；不满足 → 新建。查重/相似匹配 MUST 跳过 archived/retired 条目（不得把新学技法合并进已停用条目）。常量为命名常量，补误合并边界测试。
- 迭代合并（`mergeTechniqueEvidenceTx` 扩展）：证据去重追加；`problem_tags` 并集；`scene_types` 并集；`when_to_use` 空则补；`instruction`/`principle` 以更长（更完整）文本替换；status 与 confidence 不降级；刷新 FTS。
- CLI `importTechniquesFromJson` 改走 `saveTechniqueTx`（保留 seed 的 verified/0.8 语义：通过选项传入）。
- 合并时 status 不降级、可取高（`verified` 优先于 `unverified`），confidence 取较高值；这样种子导入（verified/0.8）命中已有 unverified 条目时提升为 verified，同时满足“不得降级”。

## Risks / Trade-offs

- 池 40–50 全库抽样可能引入较多无关条目：靠第二级（curator）语义筛选兜底；兜底算法可能选不准但保证不空。
- curator 额外 LLM 调用：每章 +1 次；失败有算法兜底。
- 阈值过松会把不同技法合错：相似阈值取保守值并要求名称或指令高度相似；测试覆盖误合并边界。
- guidance 引入新的持久化列：旧库需要幂等迁移；空 guidance 对旧行为兼容。
