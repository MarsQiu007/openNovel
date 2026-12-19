# Design

## Context

technique-retrieval 之后，写作链路一侧已经闭环：快照自动预选 2–3 条并注入 writer/reviser，writer/reviser 可按需 `search_techniques` / `read_technique` / `activate_techniques`，auditor 对激活集合逐条 `record_technique_feedback` 并更新置信度。但“评价 → 验证 → 固化”仍是断的：

- `verify_technique` 与 `promote_technique` 只出现在权限清单（`WRITING_PLUGIN_TOOL_IDS`）和工具定义里，director 提示词的工具表与流程都没有它们的入口或触发词，作者无法通过对话完成“确认转正 / 固化进写作规范”。
- 管理面板的技法详情没有展示 `technique-ui` 规范里已经写明的“使用统计”（`usageCount` / `lastUsedAt` 已在协议中却从未渲染），也没有反馈汇总；`whenToUse` / `problemTags` 没进公开协议，作者看不到技法在检索里凭什么被选中。
- 自评报告里 C6 技法域只有原始计数；`technique.feedback.used` 有“实际使用”却没有反馈总数，算不出使用率；转正/固化也没有指标。

约束：公开 Protocol 变更后必须 `packages/client` 重新生成并提交 `packages/sdk/openapi.json`；schema 的 `optional()` 语义要求缺失时可省略 key（现有 `lastUsedAt` 同款做法）；i18n locale 文件不动；所有新增文案为简体中文。

## Goals / Non-Goals

**Goals:**

- 打通 评价 → 验证 → 固化 的对话入口：director 能依据置信度、使用次数与反馈摘要向作者汇报并给出转正/归档建议，仅在作者明确确认后转正、在作者明确要求时固化，禁止自动转正。
- 让作者能在技法面板看到支撑转正决策的评价证据：适用时机、问题标签、使用次数、最近使用与反馈汇总。
- 让评价与验证可观测：反馈总数、转正数、固化数进入指标；自评报告增加「技法使用」小结（含使用率）。

**Non-Goals:**

- 不改检索排序、自动预选与注入算法，不改置信度公式与状态机语义（反馈仍不自动改变状态）。
- 不新增 HTTP 端点；只对既有 `Technique` / 创建 / 更新契约追加可选字段。
- 不改 `.novel/instructions` 的读取与注入实现。
- 不处理多书项目下管理面板的归属筛选问题。
- 不动 i18n locale 文件，不引入全局库相关能力。

## Decisions

### D1：转正与固化走 director 提示词，而不是新增自动化

- 现状工具已实现：`verify_technique`（unverified → verified，作者明确确认后才允许）与 `promote_technique`（verified → 写入 `.novel/instructions/<layer>.md` 并置 retired）；两者只在 director（`WRITING_PLUGIN_TOOL_IDS`）的权限内，但没有任何提示词说什么时候用。
- 决策：在 director 提示词补 `verify_technique` / `promote_technique` 两行工具表条目，并新增「技法评审与验证」流程：查看技法库/哪些技法有用 → `search_techniques` + `read_technique` 汇总（状态、置信度、使用次数、反馈摘要）并给出建议；作者明确确认 → `verify_technique`；作者明确要求固化 → `promote_technique`；目标不唯一时先回问；任何情况下不得因置信度高或反馈好而自行转正/固化。
- 理由：状态流转必须经作者显式确认是既有 spec 约束（technique-shadow-loop「反馈驱动置信度状态机」），不需要新状态机；把触发词与纪律写进提示词即可打通。
- 备选：新增“自动转正”任务 —— 违背 spec，放弃；新增 UI 转正按钮 —— 面板的编辑表单已有状态选择，本次只补信息展示，不新增另一条状态写入口。

### D2：公开契约追加可选 `whenToUse` / `problemTags`（向后兼容）

- `packages/schema/src/technique.ts`：`Technique` 增 `whenToUse: optional(Schema.String)`、`problemTags: optional(Schema.Array(Schema.String))`；`CreateTechniqueInput` / `UpdateTechniqueInput` 增两个可选输入（whenToUse: string；problemTags: string[]）。
- `packages/novel-store`：`toTechnique` 在非空时输出这两个字段（沿用 `lastUsedAt` 的“缺省不带 key”写法）；`listTechniques` 的投影列补 `when_to_use` / `problem_tags`（当前未 select，直接读会是 undefined）；`createTechnique` / `updateTechnique` 早已接受并写入这两个字段（含空串/空数组清空），无需改动语义。
- 兼容性：旧本地库无需迁移（可空列，缺省省略）；旧客户端不传字段时行为不变；更新显式传 `""` / `[]` 时清空。
- 生成物：`cd packages/client && bun run generate` → 提交 `packages/client/src/generated*`；根目录 `bun ./script/generate.ts` → 提交 `packages/sdk/openapi.json` 与 SDK 生成物。
- 备选：新建管理端点或单独元数据表 —— 放弃（无必要、破坏一致性）。

### D3：面板的评价证据在前端聚合

- `useTechniqueDetail` 已返回全部 feedbacks；`usageCount` / `lastUsedAt` 已在 `Technique` 契约中 —— 聚合可直接在 `panel-techniques.tsx` 内 `createMemo`：反馈条数、实际使用条数、使用率（`used / total`，0 条时不显示）、平均评分。
- 详情新增「适用时机」「问题标签」「使用统计（累计 N 次 · 最近使用 时间）/ 尚未使用」与「反馈汇总」行；列表不动。
- 表单新增 适用时机（单行文本）与 问题标签（逗号分隔文本，提交时切分为数组）两个输入；保存时空值照常提交（`""` / `[]` 触发清空）。
- 备选：服务端聚合字段 —— 放弃（避免新增端点/协议面）。

### D4：指标与自评报告

- `record_technique_feedback`：每次成功记录反馈时记 `technique.feedback.recorded`（不论 `was_used`）；现有 `technique.feedback.used` 仅在 `was_used=true` 时记，保持不变。
- `verify_technique` 成功记 `technique.verified`；`promote_technique` 成功记 `technique.promoted`（`c6-technique` 域）。
- `evaluate/report.ts` 的创作复盘（`sectionA`）新增「技法使用」小节：候选命中（`technique.retrieved`）、自动预选（`technique.auto_selected`）、按需搜索（`technique.pulled`）、空结果（`technique.search.empty`）、注入（`technique.injected`）、反馈（`technique.feedback.recorded`）、实际使用（`technique.feedback.used`）+ 使用率（`used / recorded`，`recorded=0` 时不显示）、转正（`technique.verified`）、固化（`technique.promoted`）；窗口内无任何相关指标时输出「暂无数据」占位。
- 兼容性：历史窗口没有 `technique.feedback.recorded` 时使用率不显示，其余数字照常。

## Risks / Trade-offs

- director 提示词变长：新增段落只列触发词与边界，控制在十余行。
- 旧客户端对新增字段的兼容：Effect Schema 的 struct 解码忽略多余字段，旧客户端不会因新字段报错；缺失字段按 optional 处理。
- 生成物漂移：`bun run generate` 后需检查 diff 仅包含与本次契约变化相关的生成物；如生成器产生无关改动需核对后再提交。
- 使用率口径：`technique.feedback.recorded` 为新指标，旧窗口的 `used` 没有对应分母，因此报告只在 `recorded > 0` 时显示使用率。
