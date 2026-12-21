# Tasks

## 1. 全库技法池与实战可用度（plugin）

- [ ] 1.1 在 `technique-store.ts` 汇总每条技法的反馈战绩（usedCount / feedbackCount / avgScore）并计算实战可用度 utility（usedRate × 已使用平均分；无反馈为 null），补单测
- [ ] 1.2 在 `technique-retrieval.ts` 实现全库技法池抽样：45 条（36 高使用 + 9 探索）；硬过滤沿用、不足全取、无战绩退化、按章节确定性随机；补单测覆盖 80/20 构成、可复现、硬过滤
- [ ] 1.3 `assemble_context_snapshot`/`formatSnapshotToolOutput`：recall.ts 的 `assembleWriterSnapshot` 与 `formatSnapshotToolOutput` 按注入开关/阶段分流（注入开启写作阶段走池或激活态，shadow/outline 走旧候选≤5）；draft/revise 且无激活状态时，编排方调用输出技法池（含池计数/id 元数据）且不自动激活；writer/reviser 调用走算法兜底（池内按相关度取 8–20 并写入激活集合与机械分组要点）；已激活时输出整合要点 + 激活卡；outline/shadow 保持只读候选≤5；更新相关测试
- [ ] 1.4 指标：新增 `technique.pool_sampled` / `technique.curated` / `technique.fallback`，删除 `selectAutoRecommendedWithStats` 后移除 `technique.auto_selected` 写入；同步自评报告「技法使用」小节（候选命中 → 技法池抽样、自动预选 → 精挑入选）与报告测试

## 2. 激活扩容与整合要点持久化（plugin + novel-store）

- [ ] 2.1 `technique_activation_state` 增可空 `guidance` 列（同步 `CREATE_TABLES_SQL` 新库建表语句）+ 幂等迁移；`activateTechniqueSet` 上限 3→20 并支持 guidance 持久化/清空；补迁移与激活单测
- [ ] 2.2 `activate_techniques` 工具参数加 `guidance`（≤3000 字符 ≈2000 token）、上限 20、描述与 metadata 更新；`confirm_techniques` 兼容；移除激活集合的 1000-token 卡片裁剪（避免 20 条被砍回 ~10 条），新增整合要点 2000 token 预算与裁剪；`add` 不改 guidance；补测试
- [ ] 2.3 快照读取激活状态时输出 guidance 文本；补快照输出与 metadata 测试

## 3. 技法挑选子代理与 pipeline 2.5（plugin）

- [ ] 3.1 新增 `agents/technique-curator.ts` 子代理（结构化输出 selected_ids + 按场景分组要点，每条括注技法 id；只读）；在 `novel-writer-v2.ts` 注册并同步 `agent-permissions.test.ts` 的 writingAgents 清单；权限（只读工具、无写工具）
- [ ] 3.2 pipeline 步骤 2.5 改版（draft）与步骤 5（revise，`purpose="revise"` + 审计问题/用户反馈）：派发 curator（章纲 + 场景清单 + 用户反馈 + 池卡）→ 校验（池内 id、≤20；池外 id 或超 20 走兜底）→ `activate_techniques(replace, ids, guidance)` → 传 writer/reviser；非法/失败走算法兜底 `fallbackSelection`（rankTechniques 在池内取 8–20 + 机械分组）
- [ ] 3.3 更新 writer/reviser 提示词（读整合要点、可按需增补、不出现技法名）与 prompt 对齐测试；同步清理全部提示词/工具描述中的旧数值口径（`activate_techniques` 0–3、pipeline 2.5 “0–3 条”、director 工具表 0–3、writer/reviser 上限 3 等 → 新口径）；更新既有 technique-tools/context-snapshot/recall e2e 测试到新语义

## 4. 批量评分与提示词（plugin）

- [ ] 4.1 新增 `record_technique_feedback_batch` 工具（items 数组，逐条同校验、写 feedback、更新 confidence/utility、记指标）；加权限清单与 auditor 授权
- [ ] 4.2 auditor 提示词改为对激活集合批量提交；prompt 对齐测试
- [ ] 4.3 指标/自评兼容：确认 feedback.recorded/used 等计数在批量下正确

## 5. 统一沉淀与同类迭代（plugin）

- [ ] 5.1 `saveTechniqueTx` 增加内容相似度匹配（同名 → 合并；否则指令 bigram Jaccard ≥0.92 且名称 bigram ≥0.5 → 合并，取最高分；否则新建；查重跳过 archived/retired 条目）；阈值与算法常量集中；补误合并边界测试
- [ ] 5.2 迭代合并语义：证据追加、problem_tags/scene_types 并集、when_to_use 补空、更完整 instruction/principle 替换、status/confidence 不降级、刷新 FTS；补测试
- [ ] 5.3 `cli.ts` 的 JSON 导入改走 `saveTechniqueTx` 管线（保留 seed 的 verified/0.8 语义）；拆章/学习提示词同步（统一表述）；补 CLI 测试

## 6. 验证与收尾

- [ ] 6.1 受影响包 `bun typecheck`、`bun test`（plugin / novel-store / opennovel e2e）与 oxlint 0 error
- [ ] 6.2 `openspec validate technique-selection-redesign --strict`；记录 Implementation Commits；同步主 specs（含把 technique-injection / technique-retrieval 的 Purpose 段里「自动预选 / 1000 token 预算」旧措辞更新为两级选择口径）后归档
- [ ] 6.3 穷举检查新增导出/调用方/迁移/提示词引用（无死代码、无旧语义残留：自动预选 2–3、上限 3、1000 预算等）
- [ ] 6.4 全量质量门（`bun turbo typecheck`、受影响包全量测试、相关 e2e）与 GitHub Actions 全绿后合并推送
