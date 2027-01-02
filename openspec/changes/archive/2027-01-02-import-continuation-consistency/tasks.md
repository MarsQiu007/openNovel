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

- [x] 8.1 构造端到端夹具验证：快速拆章书与 AI 拆章书完成导入后即具备风格指南、锚点、五维档案、摘要、主轴与末章状态；零摘要存量书经升级横幅确认后补齐基线；续写快照包含完整 P1/P2/P4/P7，writer 与 auditor 指引生效。
- [x] 8.2 请用户在真实导入书上人工冒烟验收续写文风与人物言行；验收通过后执行推送前全量检查：仓库根 `bun turbo typecheck`、受影响包全量 `bun test`、`cd packages/opennovel && bun run script/httpapi-exercise.ts`。
- [x] 8.3 穷举检查新增导出、查询通道、配置键与事件消费方，清理同类、冗余、无用代码（无人引用的导出、仅服务死代码的 import、未消费的返回字段），确认既有功能无回归。

## 9. 同人异称归并与拆章角色名册（novel-store / plugin）

- [x] 9.1 在 `novel-store/src/profile.ts` 实现 `normalizeCharacterName`、`parseCharacterAliases`、`mergeCharacterAliases`（复用 `profile.extensions.aliases`），在 plugin 实现统一解析 `resolveCharacterByNameOrAlias` 并接入 `save_novel_settings`（含 `resolveCharRef` 预加载全库角色）、`manage_characters`、`persistChapterMemoryTx`、`applyContinuationBaseline` 与 `resolveCharacterReference`；验证唯一别名命中复用、共享别名报歧义、跨批次关系引用成功。
- [x] 9.2 在 `import_split_extract` 输出本书已有角色名册（≤60 人、约 2000 字硬上限），更新 `director.ts` 拆章步骤与 `cleaner.ts` 指引：同指人物复用正式名、新称谓写入 `profile.extensions.aliases`、关系使用正式名；验证「安香茹 / 大国母亲 / 安老师」拆章归并为同一角色。
- [x] 9.3 实现 `mergeCharactersIntoTarget` 单事务合并（非破坏合并描述与档案、写入别名、迁移状态/关系/弧光/地图图钉/引用/记忆事实/描述历史并处理唯一约束与自环重复边），修复既有同名合并漏迁移问题；扩展 `deduplicate_characters` 支持疑似同指候选报告与 `keep_id + merge_ids + aliases` 指定合并；补充聚焦单测。
- [x] 9.4 在快照两个渲染面与角色绑定视图中展示并绑定称谓别名；运行 `openspec validate import-continuation-consistency --strict`、受影响包 `bun typecheck`、oxlint 与单测，补充实现提交并执行全量质量门。

- [x] 9.5 整理计划与收件箱的 character merge 复用 `mergeCharactersIntoTarget`：放开同名与未出场/活跃引用限定（保留主角源保护与显式描述长度保护），异名合并要求非空身份依据；更新批量整理编排提示词与 director 指引；补 setting-reorganization MODIFIED delta 与聚焦测试（异名已出场合并全量迁移、主角源拒绝、缺依据拒绝、收件箱接受路径）。

## Implementation Commits

- b1abf60cb6 feat(core): 同步全局库 novels 续写基线列与迁移
- 932068a13b feat(novel-store): 新增续写基线派生列并修复零摘要升级检出
- 26b7d91b28 feat(plugin): 新增技法内容性质重判更新入口
- 7d9408e011 feat(plugin): 导入单章派生记忆随清洗整理同读落库
- 4a7b479446 feat(plugin): 实现全书续写基线蒸馏与技法重判及入队工具
- 28e9f37424 feat(opennovel): 接入书籍级续写基线同步与 Phase 3 依赖屏障
- 58b27b3002 feat(server): 升级启动接入续写基线收尾并修复零摘要目标漏检
- 5b72b4da44 fix(plugin): 纠正技法内容性质判定口径与流水线注入缺省说明
- c9c69d1c0a feat(server): 新增技法内容性质重判端点并兼容空归属技法
- 766acd5aae chore(sdk): 重新生成技法重判契约产物
- 25407c0d8e feat(app): 技法面板支持一键重判受限分级技法
- ff3df77b97 feat(plugin): 快照活跃角色空状态回退与文风锚点预算
- ee9754b199 feat(plugin): writer 原作风格总则与 auditor 基线快检补盲
- 5864a15d3e fix(server): sync-retry 支持章节与书籍级条目混合重试
- 16c15d3e9a test(opennovel): 补齐升级契约与技法重判 HttpApi 演练场景
- 2f27ab0c93 feat(app): 升级横幅展示续写基线成本与 Phase 3 收尾进度
- b994f05b4f fix(plugin): 严格约束基线蒸馏语料上限并收敛私有导出
- 902d56d8a3 fix(opennovel): 续排技法重判时保留在途基线条目且不重复蒸馏
- d436f82fb5 chore(app): 收敛升级横幅内部成本类型导出
- c0b76f5918 fix(plugin): 导入落章同步刷新 novels.story_spine 主轴渲染缓存
- e0bdad19fe test(plugin): 补充导入续写一致性端到端夹具与主轴缓存单测
- 2df10728a6 test(server): 更新 upgrade-scope 升级入队计数断言以纳入 Phase 3 基线条目
- 63445e8012 feat(novel-store): 新增角色名归一化与称谓别名解析并纳入引用扫描
- 9b7d588f33 feat(plugin): 接入角色正式名与称谓别名统一解析
- 2fbdee0470 fix(plugin): save_novel_settings 兼容 char_a_name 与 char_b_name 关系引用
- a1af65e4bf feat(plugin): 拆章注入已有角色名册并指引同指复用正式名
- 4ec30d07f7 feat(plugin): 新增单事务角色合并与全量引用迁移
- 158fa931ee feat(plugin): deduplicate_characters 支持疑似同指候选与显式合并
- 1071885717 feat(plugin): 快照与角色绑定视图展示称谓别名并计入预算
- d61b3daf2c feat(plugin): 整理计划角色合并复用单事务迁移并放开异名已出场限制
- 1d967bad04 feat(app): 批量整理编排指引疑似同指候选生成合并草案
- 31edd87bdd chore(sdk): 补齐技法重判与续写升级生成契约

## Workflow follow-up

- 收集实现提交并写入 `## Implementation Commits`，单独提交记录更新；运行 `openspec validate import-continuation-consistency --strict`。
- 同步主 specs（`openspec/specs/`）后归档 change，切换并更新 `main`，优先 `git merge --ff-only` 合并并推送；确认远端 `generate` / `typecheck` / `test` 全绿后删除本地与远端功能分支并 `git fetch --prune`。
- 本变更归档后，补全并实施独立提案 `author-style-ledger`（P3 作者风格偏好卡），与本变更的 `style_guide` 风格段并列注入。
