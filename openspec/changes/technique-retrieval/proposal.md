# Proposal

## Why

拆章与技法学习已经会把可追溯的写作技法写入本书技法库，但这些技法目前没有稳定进入 AI 的实际写作决策。现有链路同时存在三类断点：`general` 场景标签在具体场景查询中不命中、整书简介会覆盖章节场景判断且默认只暴露极少量候选；`memory_injection_snapshot` 的“本书技巧卡”没有运行时消费方，而 P7 候选与 `confirm_techniques` 又依赖 pipeline LLM 在长提示词中自行记得调用；writer/reviser 没有可主动查询的技法工具，`technique_injection` 也主要由提示词推断而非运行时解析。结果是技法库面板能看到条目，但续写时 AI 既看不到，也不会主动按需使用。

## What Changes

- **统一技法检索**：建立单一的 `TechniqueRetrieval` 检索层，根据当前书、章节标题、章节大纲/场景清单、任务阶段、用户反馈与当前正文检索技法；支持多场景并集、显式 `general` 通配、规范场景标签、`problem_tags`/`when_to_use` 与 FTS5 全文匹配，并按相关性、置信度/反馈、近期饱和度做可解释排序。
- **自动预选 + 按需激活双通道**：`assemble_context_snapshot` 在注入开启时自动返回 2–3 张“本章推荐技法”卡（无需 pipeline 单独记得 confirm）与最多 5 条相关候选；writer/reviser 可直接使用默认推荐，并在遇到对话平淡、转场生硬、节奏拖沓、情绪直述、悬念不足等具体问题时主动搜索并按需增补 1–2 条技法（合并后总数不超过 3 条）。`technique_injection=false` 时保持纯 shadow，不向 writer/reviser 注入技法内容。
- **AI 可按需调用的工具面**：升级 `search_techniques` 支持自然语言问题查询、任务阶段、场景/层级过滤与分页；新增 `read_technique`（按需读取完整原则、证据与误用）与可幂等激活当前章节技法的 `activate_techniques` 入口（`confirm_techniques` 保留兼容别名）；为 pipeline、writer、reviser、auditor、outliner 与 director 的问答/学习入口配置最小权限、触发条件与提示词纪律，收紧 auditor/outliner 的写入与激活权限（保存/转正/晋升保留在 director 学习流程），auditor 对同一激活集合提交 `was_used`/评分反馈。
- **单一注入链路与运行时配置**：在运行时读取项目级 `technique_injection` 配置（缺省开启、仅显式 boolean `false` 关闭），由检索层统一决定 push/shadow 行为；合并当前 P7 候选、memory injection 技巧卡与 `confirm_techniques` 的分裂路径，清理 `memory_injection_snapshot` 技巧段的死通道，避免两套查询各取一半。
- **可检索元数据与书级边界**：为技法增加可选的 `when_to_use`、`problem_tags`，补齐 `techniques.novel_id` 归属与写入/过滤，增加 `technique_fts` FTS5 索引；修复 `general` 场景标签、章节场景推断、摘要预算裁剪与 `director` 技法学习提示中残留的 `adult` 误标口径。旧数据保持可读，通过幂等迁移/回填补齐索引与书级归属，缺少新检索字段时按既有字段兼容召回。
- **质量闭环与可观测性**：区分“已激活/最终注入”和“审计确认实际使用”，激活集合按章节/轮次幂等维护、成功落库时按章节/技法去重累计注入，饱和度与近期重复使用参与排序；记录检索、自动推送、AI 主动搜索/激活、空结果与 auditor 使用率，便于确认 AI 真正调用并按需使用技法。

**非目标（Non-Goals）**：

- 不新建平行技法卡表，不恢复已退役的全局通用库，不做跨书共享或作者级偏好归纳（`author-style-ledger` 保持独立）。
- 不引入向量数据库或外部语义检索服务；首版使用本地 FTS5 与结构化、可解释排序。
- 不改变拆章/导入的正文、设定审阅与清理修订流程；不自动将 `unverified` 技法转正，不自动删除或降级技法。
- 不新增技法管理 UI 或公开 HttpApi 字段；本变更优先打通 agent 运行时与存储/工具链路，UI 可视化如有需要另立后续变更。管理面板手工创建/历史无 `novel_id` 条目不在多书项目中静默归属，后续显式归属另行处理。
- 不改变 `adult` 内容性质的双闸门安全语义；不因提升召回率而放松成人内容过滤。

## Capabilities

### New Capabilities

- `technique-retrieval`: 统一技法检索、章节自动预选、任务内按需激活与跨 agent 共享执行集合；覆盖多场景上下文、`general` 通配、FTS/结构化排序、工具权限与主动调用纪律。

### Modified Capabilities

- `technique-injection`: 注入开关改为运行时解析；从“pipeline 提示词手动 confirm”升级为自动预选 + 可按需调整的统一注入链路，明确 shadow、预算与 writer/reviser 交付语义。
- `technique-shadow-loop`: 候选检索、shadow 日志、auditor 反馈、未验证曝光位和反馈状态机与统一单书检索/激活模型对齐，移除过时的双源与自动转正约束。
- `technique-library`: 增加 `when_to_use`/`problem_tags` 检索元数据、FTS5 索引、书级归属与存量兼容回填。
- `technique-content-nature`: 内容性质双闸门覆盖所有 agent 技法入口（快照、检索、读取、激活），不再只覆盖快照候选。
- `technique-ui`: 清理已退役全局技法库来源/归属选择的旧 requirement，保持当前单书库技法面板与 `scope` 编辑语义；不新增 UI 功能。

## Dependencies

- 依赖并协调进行中的 `import-continuation-consistency`：复用其 `scope` 纠偏、导入续写基线与 `rescopeTechniques`，不重复定义内容性质判定规则；该变更新增的 `流水线注入指引与缺省配置一致` requirement 要求“仅将确认后的技法注入 writer”，与本变更的自动预选保底语义存在冲突。实施顺序须先处理该 requirement：若其先归档，本变更用后续 delta 将其改写为“运行时自动预选 + pipeline 可调整 + 显式关闭 shadow”，不得保留两套互相矛盾的注入规则；若两者并行，合并阶段一并更新。
- 复用已归档 `agent-memory-system` 的 `techniques`、`technique_feedback`、`technique_shadow_log`、`usage_ledger` 与 `memory_injection_snapshot` 基础设施，不创建平行技巧卡存储。
- 与进行中的 `author-style-ledger` 保持边界：作者风格偏好卡属于独立风格段，本变更不修改其表、提取或注入行为。

## Impact

- `packages/novel-store`：`techniques` 新增可空检索元数据列与迁移、`technique_fts` FTS5 索引及同步、`novel_id` 归属回填与查询过滤、反馈/使用统计读取扩展；旧库自动迁移且不删除既有技法或证据。
- `packages/plugin`：新增统一检索/排序/激活逻辑，改造 `assembleSnapshot`/`assembleWriterSnapshot`/快照渲染、`search_techniques`/`confirm_techniques` 工具与权限、pipeline/writer/reviser/auditor/outliner 提示词、`technique-extract`/`cleaner`/保存契约及 `memory_injection_snapshot` 技巧段去重/清理；修复 `general` 场景匹配、预算裁剪与 `director` 旧 `scope` 文案。
- `packages/opennovel`：既有 CLI 提取/种子导入输出兼容新增可选检索字段，无公共协议变更；相关端到端脚本与测试按新增工具语义更新。
- `packages/core`、`packages/schema`、`packages/protocol`、`packages/server`、`packages/client`、`packages/app`、`packages/desktop`：不预期修改公开契约、HttpApi 或用户界面；若实现阶段发现公开 Technique 契约需要暴露新字段，须按仓库规则先更新 proposal/design 并说明客户端生成步骤。
- 数据兼容性：新增列与 FTS 均可空/可重建；旧技法缺 `when_to_use`/`problem_tags` 仍按现有名称、原则、指令和场景召回；`novel_id` 为空的存量数据按单书自动归属原则处理，多书不静默猜测归属，不删除数据。
