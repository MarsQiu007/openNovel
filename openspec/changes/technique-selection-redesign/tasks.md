# Tasks

## 1. 全库技法池与窗口化实战可用度（plugin）

- [x] 1.1 在 `technique-store.ts` 汇总每条技法的窗口反馈战绩（最近 20 章；无 chapterOrder 退化为最近 10 条反馈）：usedCount / feedbackCount / avgScore（仅 was_used=true），utility = avgScore（无已使用反馈为 null）；was_used=false 不计入 utility（仍走既有 confidence 贝叶斯）；叠加近 14 章 saturationCount 计算 priority = (utility ?? confidence) − min(0.25, saturationCount × 0.04)；补单测（窗口滚动淡出、未使用中性、饱和度降权、无 chapterOrder 退化）
- [x] 1.2 在 `technique-retrieval.ts` 实现全库技法池三槽抽样：50 条 = 36 高使用 + 9 探索 + ≤5 内容相关保底；高使用按 priority 排序；探索从全期 usedCount ≤1 条目确定性随机（seed=hash(novelId+chapterNumber+purpose)）不足补位；相关保底用 `rankTechniques` 以当前章上下文在剩余条目中只取实质相关信号（sceneExact / lexical≥0.15 / problem≥0.5）前 5、不足不凑数；补单测覆盖三槽、可复现、硬过滤、保底不凑数；池记录带 `context_hash`（章纲/场景清单/标题/focus/content_nature 指纹），同章同用途上下文未变时复用（不重抽、不重复记 `technique.pool_sampled`）
- [x] 1.3 `assemble_context_snapshot`/`formatSnapshotToolOutput`：recall.ts 的 `assembleWriterSnapshot` 与 `formatSnapshotToolOutput` 按注入开关/阶段分流（注入开启写作阶段走池或激活态，shadow/outline 走旧候选≤5）；draft/revise 且无激活状态时，编排方调用输出技法池摘要（含池计数/id 元数据）且不自动激活；writer/reviser 调用走全库算法兜底（统一检索按章纲相关度取 8–20 并写入激活集合与机械分组要点）；已激活时 writer/reviser 只输出整合要点 + 激活 id/名称清单（不展开 8–20 张完整卡，完整指令走 `read_technique`）；快照 metadata 增 `active_technique_briefs`（id/name/instruction/source）供 auditor 传参；「尚无激活状态」按无状态行判定，清空后不建池不兜底；池分支只输出池摘要（计数/id 列表）不展开 50 张卡；新增只读工具 `read_technique_pool(chapter_id, purpose)` 还原池卡（curator 用）；`context-render.ts` 的 `loadNovelSnapshot` 走 `skipTechniques: true` 不建池不写状态；outline/shadow 保持只读候选≤5；同步 core 工具数断言 111→113（batch + read_technique_pool）；更新相关测试
- [x] 1.4 指标：新增 `technique.pool_sampled` / `technique.curated` / `technique.curation.invalid` / `technique.fallback`，删除 `selectAutoRecommendedWithStats` 后移除 `technique.auto_selected` 写入；同步自评报告「技法使用」小节（候选命中 → 技法池抽样、自动预选 → 精挑入选、补校验失败与兜底选择）与报告测试
- [x] 1.5 `technique_feedback` 增 `source`（active/shadow_candidate）列与 `(technique_id, chapter_id)` 唯一索引（迁移先去重保留最新、旧行回填 active）；`record_technique_feedback` 与批量工具按幂等 upsert 写入 source；窗口 utility 仅统计 source=active；补迁移、幂等重试与去重测试

## 2. 激活扩容与整合要点持久化（plugin + novel-store）

- [x] 2.1 `technique_activation_state` 增可空 `guidance` 列（同步 `CREATE_TABLES_SQL` 新库建表语句）+ 幂等迁移；新增 `technique_pool_state` 表（novel_id/chapter_id/purpose/pool_ids/relevant_ids/context_hash，同步建表 SQL 与幂等迁移）；`activateTechniqueSet` 上限 3→20 并支持 guidance 持久化/清空；补迁移与激活单测
- [x] 2.2 `activate_techniques` 工具参数加 `guidance`（≤3000 字符 ≈2000 token）、`sections`（结构化精挑 {title, points:[{text, ids, reason}]}）、`fallback`（工具内全库算法兜底）、上限 20、描述与 metadata 更新；`confirm_techniques` 兼容；`sections` 分支在工具代码内校验（ids ⊆ 池记录、≤20、<8 仅 relevant_ids<8、point.ids 非空 ⊆ selected_ids 且并集覆盖、text/reason 非空、mode=replace、渲染≤3000）并确定性渲染 guidance；`fallback:true` 由工具执行 rankTechniques 全库取实质信号前 20、机械分组、≤3000 截断、channel=auto_fallback（该分支允许 ids: [] 并忽略 guidance/sections）；`replace` 传 guidance 用传入值未传则清空、`add` 不改 guidance；仅 `sections` 成功记 `technique.curated`、fallback 记 `technique.fallback`；移除激活集合 1000-token 裁剪；补测试
- [x] 2.3 快照读取激活状态时输出 guidance 文本 + 激活 id/名称清单（不展开原始卡）；metadata 补 guidance/激活数/`active_technique_briefs`；补快照输出与 metadata 测试

## 3. 技法挑选子代理与 pipeline 2.5（plugin）

- [x] 3.1 新增 `agents/technique-curator.ts` 子代理（结构化输出 selected_ids + 按场景分组 points：text/ids/reason；只读）；在 `novel-writer-v2.ts` 注册并同步 `agent-permissions.test.ts` 的 writingAgents 清单；权限（只读：`read_technique_pool`、`read_technique`；无写工具）
- [x] 3.2 pipeline 步骤 2.5 改版（draft）与步骤 5（revise，`purpose="revise"` + 审计问题/用户反馈）：派发 curator（chapter_id/purpose + 章纲 + 场景清单 + 用户反馈；池卡由 curator 调用 `read_technique_pool(chapter_id, purpose)` 自取）→ 解析 JSON → 调用 `activate_techniques(purpose, mode="replace", ids=selected_ids, sections=...)`（由工具代码校验并渲染 guidance，失败记 `technique.curation.invalid`）→ 校验失败时携带错误原因重派 curator 重试一次（最多 1 次）→ 仍失败/子代理失败则调用 `activate_techniques(..., fallback: true)` 由工具全库兜底 → 激活成功后 MUST 重新调用 `assemble_context_snapshot(purpose=...)` 或使用工具返回的 guidance 交付 writer/reviser（MUST NOT 传入步骤 2 的池快照）
- [x] 3.3 更新 writer/reviser 提示词（读整合要点、可按需增补、不出现技法名；已激活清单无完整指令时用 `read_technique` 查详情）与 prompt 对齐测试；pipeline 提示词补「curator 自取池卡 → 结构化提交 → 校验失败重试 1 次 → 仍失败 fallback: true → 激活后重取快照 → 池快照不得传 writer」与 auditor「用 active_technique_briefs 传原始 instruction（非 guidance 转述）」；同步清理全部提示词/工具描述中的旧数值口径（`activate_techniques` 0–3、pipeline 2.5 “0–3 条”、director 工具表 0–3、writer/reviser 上限 3 等 → 新口径）；更新既有 technique-tools/context-snapshot/recall e2e 测试到新语义

## 4. 批量评分与提示词（plugin）

- [x] 4.1 新增 `record_technique_feedback_batch` 工具（`{chapter_id, items:[{technique_id, was_used, score?, comment?}]}`，1–20 条；逐条同校验；was_used=true 必填 score，was_used=false 可省略 score/comment 且 score 记 0；按 `(technique_id, chapter_id)` 幂等 upsert 写 feedback 并带 source 标记（同批重复 technique_id 以最后一条为准）；返回 `{ saved, rejected:[{index, technique_id, reason}] }`，逐条拒绝不阻断其余合法条目；更新 confidence、记指标）；加权限清单与 auditor 授权
- [x] 4.2 auditor 提示词改为批量提交：先判实际使用，只对实际使用条目给 0–1 评分与评语，未使用条目统一 `was_used=false`（不逐条打分）；prompt 对齐测试
- [x] 4.3 指标/自评兼容：确认 feedback.recorded/used、technique.curation.invalid 等计数在批量与重试下正确（幂等重试不重复计）

## 5. 统一沉淀与同类迭代（plugin）

- [x] 5.1 `saveTechniqueTx` 增加内容相似度匹配（同名 → 合并；否则指令 bigram Jaccard ≥0.92 且名称 bigram ≥0.5 → 合并，取最高分；否则新建；查重跳过 archived/retired 条目）；阈值与算法常量集中；补误合并边界测试
- [x] 5.2 显式确认通道：保留 `merge_target_id`（优先于自动相似匹配、不受阈值限制）；`save_technique`/`save_chapter_techniques` 增加 `force_new` 跳过相似合并直接新建；合并结果返回 `matched_by`（explicit/name/similarity）与 `similarity`；提示区（指令 ≥0.70 且名称 ≥0.40）未达阈值时返回最多 3 条 `similar_candidates`（id/名称/相似度）供 `merge_target_id` 确认；`merge_target_id` 与 `force_new` 同时传入以参数错误拒绝；补测试
- [x] 5.3 迭代合并语义：证据追加、problem_tags/scene_types 并集、when_to_use 补空、更完整 instruction/principle 替换、status/confidence 不降级、刷新 FTS；补测试
- [x] 5.4 `cli.ts` 的 JSON 导入改走 `saveTechniqueTx` 管线（保留 seed 的 verified/0.8 语义）；拆章/学习提示词同步（统一表述）；补 CLI 测试

## 6. 验证与收尾

- [x] 6.1 受影响包 `bun typecheck`、`bun test`（plugin / novel-store / opennovel e2e）与 oxlint 0 error
- [x] 6.2 `openspec validate technique-selection-redesign --strict`；记录 Implementation Commits；同步主 specs（含把 technique-injection / technique-retrieval 的 Purpose 段里「自动预选 / 1000 token 预算」旧措辞更新为两级选择口径）后归档
- [x] 6.3 穷举检查新增导出/调用方/迁移/提示词引用（无死代码、无旧语义残留：自动预选 2–3、上限 3、1000 预算、池内兜底、utility=usedRate×avg、prompt 口头校验、把池快照传 writer 等）
- [x] 6.4 全量质量门（`bun turbo typecheck`、受影响包全量测试、相关 e2e）与 GitHub Actions 全绿后合并推送


## Implementation Commits

- 478eb046fd feat(novel-store): 扩展技法池状态与反馈来源存储层
- 5795a0aa44 feat(plugin): 实现技法两级选择与窗口化实战可用度
