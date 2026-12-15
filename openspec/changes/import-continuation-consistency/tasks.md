# Tasks

## 1. 数据层迁移与升级注册表修复（novel-store）

- [x] 1.1 为 `style_guide` 增加可空列 `anchors`、`baseline_meta`，为 `novels` 增加可空列 `continuation_baseline_at`，为 `chapter_summaries` 增加可空列 `baseline_clues`（幂等迁移与建表 SQL 同步）；验证旧库打开自动加列且既有行数据不变。
- [x] 1.2 修复 `UPGRADE_TASKS` 的 `chapter-summaries` 与 `estimateUpgradeCost` 零摘要漏检（改为以有非空正文的章节为主表左连摘要表），新增 `continuation-baseline` 与 `technique-scope-rescue` 升级任务及 `aiBaselineCalls` / `aiTechniqueBatches` 成本字段；验证零摘要导入书被检出、纯 schema 迁移不误报、已满足条件幂等跳过。
- [x] 1.3 实现技法 `scope` 单条/批量更新存储函数（仅更新 `scope` 与 `updated_at`，不动证据、状态、置信度与使用次数）；在 `packages/novel-store` 运行 `bun typecheck`、oxlint 与升级/技法聚焦单测。

## 2. 单章派生记忆与导入管线贯通（plugin）

- [x] 2.1 扩展 AI 拆章 `cleaner` 提示词与输出解析：新增可选 `chapter_memory`（summary/key_events/char_changes/spine/character_states/profile_clues/style_clues），设定条数与字数上限，并将技法 `scope` 规则改为「仅成人专用写法标 adult，存疑通用写法标 general」；验证合法输出解析、非法/缺失 `chapter_memory` 降级不阻塞落章。
- [x] 2.2 在 AI 拆章落章事务与快速拆章「AI 整理」章节单元中落库 `chapter_memory`（摘要带正文指纹、主轴按书+章幂等替换、末状态按书+角色+章幂等写入、线索存入 `baseline_clues`），保持设定收件箱与清理修订审阅门禁不变；验证单读产出直接可查、重复整理不重复插入。
- [x] 2.3 扩展 `rebuildChapterDerivedData` 的 observer 重建契约，在重建章节摘要与主轴时同步补齐本章角色状态与 `baseline_clues`；验证手动编辑同步与升级重建两条路径均产出完整派生记忆，且在 `packages/plugin` 通过 `bun typecheck`、oxlint 与拆章/重建聚焦单测。

## 3. 全书续写基线蒸馏与升级收尾编排（plugin + opennovel）

- [x] 3.1 实现全书续写基线蒸馏服务：组装全书摘要 + 代表章节抽样（总字数硬上限约 16000 字），产出风格指南、2–3 段文风锚点、主要角色五维档案与代表台词、末章角色状态；锚点与台词逐字校验原文可追溯，不可追溯即丢弃；验证抽样不超长、编造锚点被拒绝。
- [x] 3.2 实现非破坏合并：`baseline_meta` 追踪 AI 规则键与写入值，重跑仅更新未被人工修改的 AI 键与空缺字段；角色 `profile` 仅补空维度，代表台词写入 `extensions["代表台词"]`（已存在不覆盖）；验证人工修改视角/规则/档案后重跑保留原值。
- [x] 3.3 在 AI 拆章收尾、快速拆章整理收尾接入基线蒸馏并输出汇总（含缺摘要章节清单）；在 `opennovel` 升级编排中串联 Phase 3（全部章节 synced 后执行基线蒸馏与技法重判，run 完成判定纳入基线完成状态，支持暂停/恢复/重试）；验证三处入口复用同一逻辑且崩溃续跑不重复，通过 `bun typecheck`、oxlint 与聚焦单测。

## 4. 存量技法性质重判与流水线注入对齐（plugin + server + app）

- [x] 4.1 修正 `save_technique` / `save_chapter_techniques` 工具描述中的 `scope` 判定口径，实现批量 `rescopeTechniques`（每批 10 条，仅保留成人专用 `adult`，其余改 `general`）及 agent 触发工具/入口；验证重判后证据、状态、置信度与使用次数不变。
- [x] 4.2 修正 `pipeline` 步骤 2.5 提示词：明确缺省为注入开启、仅显式 `technique_injection=false` 进入 shadow，直接续写请求同样必须评估并调用 `confirm_techniques`；验证提示词与运行时配置缺省行为一致。
- [x] 4.3 在技法库面板展示被过滤的 adult 技法数量并提供「重判内容性质」操作与结果反馈（遵循 app 目录约束使用内联简体中文、不修改 i18n locale 文件）；在受影响包运行 `bun typecheck`、oxlint 与技法/面板聚焦测试。

## 5. 快照活跃角色回退与文风锚点预算（plugin）

- [x] 5.1 修改快照活跃角色选取：无 `active=1` 状态记录时回退纳入未退场的主角与主要配角（受 P1 条数与 token 预算约束，省略空状态标签），有真实状态后自动恢复状态驱动；验证导入无状态书快照包含主要角色及五维档案、退场角色被排除。
- [x] 5.2 扩展 `StyleGuideInfo`、快照渲染与 `budget.ts`：在风格规则后渲染「文风锚点（模仿句式与叙事腔调，禁止照抄原文情节）」，P4 内按「基调/视角/时态 → 显式规则 → 锚点」裁剪，锚点独立上限约 400 token，截断置 `styleGuideTruncated`；验证超预算时规则优先保留，通过 `bun typecheck`、oxlint 与快照/预算聚焦单测。

## 6. Writer 与 Auditor 硬约束及快检补盲（plugin）

- [x] 6.1 在 `writer.ts` 增加最高优先级总则（原作风格优先于默认商业网文量化指标、人物五维档案与代表台词为言行硬约束），并在 `pipeline.ts` 步骤 3 要求原样传递风格规则、文风锚点与角色档案；验证有风格指南时冲突指标让位、无风格指南新书保持原规则。
- [x] 6.2 修改 `auditor.ts` 与 `pipeline.ts` 步骤 4 `PASS` 快检分支：有非空风格指南或角色档案时覆盖角色（1-5）、关系（6-9）与世界观规则（23-25）及文风（28-31）维度，重点核查叙事腔调漂移、模板化套话与人物言行偏离；验证空白新书保持 3 维快检、有基线书不再整段跳过，通过 `bun typecheck`、oxlint 与流水线/审计聚焦单测。

## 7. 公开契约、升级横幅与 SDK 同步（schema / protocol / server / client / app）

- [x] 7.1 同步升级状态/成本预估公开契约与 HttpApi（含 `aiBaselineCalls`、`aiTechniqueBatches` 与 Phase 3 进度），在 `packages/opennovel` 注册/更新 httpapi-exercise 场景；验证缺失目标场景断言 404 且不添加 `.mutating()`。
- [x] 7.2 在 `packages/client` 运行 `bun run generate` 并执行生成物一致性检查，确认未手改 `src/generated` 与 `src/generated-effect`。
- [x] 7.3 更新 `upgrade-banner.tsx` 展示续写基线蒸馏与技法重判预估及收尾阶段进度，新增用户可见文案遵循 app 目录约束使用内联简体中文、不修改 i18n locale 文件，运行 app 升级横幅与技法面板测试及 `bun typecheck`、oxlint。

## 8. 集成验收与推送前质量门

- [ ] 8.1 构造端到端夹具验证：快速拆章书与 AI 拆章书完成导入后即具备风格指南、锚点、五维档案、摘要、主轴与末章状态；零摘要存量书经升级横幅确认后补齐基线；续写快照包含完整 P1/P2/P4/P7，writer 与 auditor 指引生效。
- [ ] 8.2 请用户在真实导入书上人工冒烟验收续写文风与人物言行；验收通过后执行推送前全量检查：仓库根 `bun turbo typecheck`、受影响包全量 `bun test`、`cd packages/opennovel && bun run script/httpapi-exercise.ts`。
- [x] 8.3 穷举检查新增导出、查询通道、配置键与事件消费方，清理同类、冗余、无用代码（无人引用的导出、仅服务死代码的 import、未消费的返回字段），确认既有功能无回归。

## Implementation Commits

（实施完成后按 `git log --grep "OpenSpec-Change: import-continuation-consistency" --format="%h %s"` 填写）

## Workflow follow-up

- 收集实现提交并写入 `## Implementation Commits`，单独提交记录更新；运行 `openspec validate import-continuation-consistency --strict`。
- 同步主 specs（`openspec/specs/`）后归档 change，切换并更新 `main`，优先 `git merge --ff-only` 合并并推送；确认远端 `generate` / `typecheck` / `test` 全绿后删除本地与远端功能分支并 `git fetch --prune`。
- 本变更归档后，补全并实施独立提案 `author-style-ledger`（P3 作者风格偏好卡），与本变更的 `style_guide` 风格段并列注入。
