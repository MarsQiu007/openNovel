# Proposal

## Why

technique-retrieval 之后，技法库在写作时已经能自动预选、按需检索并注入 writer/reviser，auditor 会对激活技法回填 feedback 并用它更新置信度；但"评价 → 验证 → 固化"这半条闭环仍是断的：`verify_technique` / `promote_technique` 只存在于权限清单和工具定义里，director 提示词的工具表与流程没有任何入口，作者无法通过对话完成"确认转正 / 固化进写作规范"；管理面板的技法详情没有展示规范要求的「使用统计」，也没有反馈汇总，检索元数据 `whenToUse` / `problemTags` 还没进入公开协议，作者无从判断一条技法凭什么被检索到、值不值得转正；自评报告里 C6 技法域只有原始计数，既没有"技法使用小结"也算不出使用率（有 `technique.feedback.used` 却没有反馈总数），转正/固化动作也没有指标。

## What Changes

- **对话侧技法评审 / 转正 / 固化流程**：director 提示词新增「技法评审」「作者确认转正」「固化为写作规范」三类触发词与步骤（浏览 `search_techniques`、读取 `read_technique` 汇总置信度/使用次数/反馈摘要、给出转正或归档建议），工具表补上 `verify_technique` 与 `promote_technique` 两行；明确 MUST NOT 因置信度高或反馈好而自动转正/固化，只有作者明确确认才调用。
- **作者侧评价证据可见**：`Technique` 管理契约新增可选 `whenToUse` / `problemTags`（创建、更新输入同样接受，可空、缺省省略；旧数据与旧客户端兼容）；技法面板详情补上适用时机、问题标签、使用次数、最近使用，并给出反馈汇总（条数、实际使用率、平均分）；创建/编辑表单可填写与修改适用时机、问题标签。
- **评价与验证可观测**：`record_technique_feedback` 每次反馈增记 `technique.feedback.recorded`；`verify_technique` / `promote_technique` 成功分别记 `technique.verified` / `technique.promoted`；`evaluate` 自评报告的创作复盘新增「技法使用」小结（候选命中、自动预选、按需搜索、空结果、注入、反馈、实际使用与使用率、转正、固化）。

**非目标（Non-Goals）**：

- 不改技法检索排序、自动预选与注入链路的算法；不新增技法状态或状态机；不引入自动转正（作者确认门槛不变）；不改置信度计算公式。
- 不新增 HTTP 端点：只在既有 `Technique` / 创建 / 更新契约上增加可选字段。
- 不改写 `.novel/instructions` 的读取与注入机制（沿用既有分层规范通道）。
- 不处理多书项目下管理面板的归属筛选问题（另案）。
- 不动 i18n locale 文件，不新增全局库相关能力。

## Capabilities

### New Capabilities

- `technique-review-loop`: 作者侧的技法评审对话流程、作者确认转正与固化为写作规范，以及评价/验证相关的可观测指标与自评小结。

### Modified Capabilities

- `technique-ui`: 技法详情与反馈记录增加适用时机、问题标签、使用统计与反馈汇总；技法创建、编辑表单支持填写/修改适用时机与问题标签。
- `technique-library`: 管理契约公开技法检索元数据（`Technique` 返回 `whenToUse`/`problemTags`，创建/更新输入接受这两个字段，缺省省略且向后兼容）。

## Impact

- `packages/schema`：`Technique`、`CreateTechniqueInput`、`UpdateTechniqueInput` 增加可选字段（向后兼容）；`packages/protocol`、`packages/client`（`bun run generate`）、`packages/sdk/openapi.json` 随之再生成。
- `packages/novel-store`：`toTechnique` 与 `listTechniques` 投影补齐 `when_to_use` / `problem_tags`（`createTechnique` / `updateTechnique` 已支持写入，无需迁移）。
- `packages/plugin`：director 提示词与工具表；`record_technique_feedback` / `verify_technique` / `promote_technique` 指标；`evaluate/report.ts` 技法使用小结。
- `packages/app`：`panel-techniques.tsx` 详情、反馈汇总与表单。
- 数据兼容性：新增字段可空，旧本地库无需迁移；旧版 SDK 调用方不受影响。
