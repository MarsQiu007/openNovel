# Tasks

## 1. 公开契约与数据层：技法检索元数据（schema / novel-store）

- [x] 1.1 在 `packages/schema/src/technique.ts` 为 `Technique` 增加可选 `whenToUse`、`problemTags`，并为 `CreateTechniqueInput` / `UpdateTechniqueInput` 增加同名可选输入；确认不传新字段的旧调用方保持可用
- [x] 1.2 在 `packages/novel-store` 的 `toTechnique` 输出 `whenToUse` / `problemTags`（空值省略 key），`listTechniques` 投影补齐 `when_to_use` / `problem_tags` 列；补充读取、创建、更新清空与旧数据省略字段的单测
- [x] 1.3 运行 `packages/client` 的 `bun run generate` 与仓库根 `bun ./script/generate.ts`，提交生成的客户端类型与 `packages/sdk/openapi.json`（核对 diff 只含本次契约变化）

## 2. 管理面板：评价证据与表单元数据（app）

- [x] 2.1 在 `panel-techniques.tsx` 详情展示适用时机、问题标签、使用次数、最近使用（从未使用时注明尚未使用）与反馈汇总（反馈条数、实际使用条数、使用率、平均评分）
- [x] 2.2 在创建/编辑表单新增适用时机与问题标签输入，提交与清空语义接通（空串 / 空数组清空）
- [x] 2.3 核对缺少 whenToUse / problemTags 的旧技法在详情与表单中的显示占位，保存时不会误清空未展示字段

## 3. 对话侧：技法评审 → 转正 → 固化（plugin 提示词）

- [x] 3.1 director 提示词工具表补 `verify_technique` / `promote_technique` 两行，并新增「技法评审与验证」流程：评审触发词、汇总置信度/使用次数/反馈摘要并给建议、作者明确确认才转正、固化需 verified、目标不明先澄清、禁止自动转正
- [x] 3.2 补充提示词对齐测试（director 提示词包含两工具与触发词、禁止自动转正、固化前置 verified 约束）

## 4. 可观测：指标与自评报告（plugin）

- [x] 4.1 `record_technique_feedback` 每次反馈增记 `technique.feedback.recorded`；`verify_technique` / `promote_technique` 成功分别记 `technique.verified` / `technique.promoted`
- [x] 4.2 `evaluate/report.ts` 的创作复盘新增「技法使用」小节（候选命中、自动预选、按需搜索、空结果、注入、反馈、实际使用与使用率、转正、固化；无数据时占位），补 report 单测覆盖使用率 75% 与无数据场景
- [x] 4.3 补充指标单测（feedback.recorded / verified / promoted），确认指标写盘失败不阻断工具主流程

## 5. 验证与收尾

- [x] 5.1 运行受影响包 `bun typecheck` 与 `bun test`（plugin / novel-store / server / app 相关）与受影响文件 oxlint，0 error
- [x] 5.2 运行 `openspec validate technique-review-loop --strict`；在 tasks.md 记录 Implementation Commits；同步主 specs 后归档
- [x] 5.3 穷举检查新增导出、调用方、协议字段与生成物（无长期无人引用的导出、无死代码、无无人消费字段），命中即清理或立案说明
- [x] 5.4 推送前全量质量门（`bun turbo typecheck`、受影响包全量测试、HttpApi 练习器）与 GitHub Actions 全绿后合并推送

## Implementation Commits

- 053aee3f2e feat(schema): 公开技法检索元数据的可选契约并同步生成物
- 0978020c6e feat(app): 技法面板展示评价证据与检索元数据编辑
- 8a060e31d1 feat(plugin): 补齐技法评审转正固化流程与评价观测

## Implementation Notes

- 验证记录（2026-12-19）：`bun turbo typecheck` 31/31 通过；`packages/plugin` 1663 pass、`packages/novel-store` 374 pass、`packages/server` 250 pass、`packages/app` 单元测试（bun 1.3.14）1091 pass；受影响文件 oxlint 0 error；`openspec validate --specs` 119 passed。
- 协议再生成：`packages/client` 的 `bun run generate` 与根 `bun ./script/generate.ts` 已执行，`packages/client/src/generated*`、`packages/sdk/js/src/v2/gen/types.gen.ts`、`packages/sdk/openapi.json` 仅新增 whenToUse/problemTags 相关字段。
- 5.3 穷举检查：新增字段只在 `Technique`/`CreateTechniqueInput`/`UpdateTechniqueInput` 与 `toTechnique`/`listTechniques` 投影、面板详情/表单消费；无新增导出、无死代码、无未消费字段。
- CI（0783a5666f）全绿：generate 50449046522、typecheck 50449046437、test 50449046459（5 jobs 全部成功，含 HttpApi exerciser 与 technique e2e 门禁）、CodeQL 50449045727。
