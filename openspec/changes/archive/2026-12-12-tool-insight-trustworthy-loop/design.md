# Design

## Context

现有采集器只在内存保存完整工具调用形状，落盘重点是失败、轨迹和真实状态；问题文档已有 pending/organized/failed 账本与显式重新整理入口。归因失败统一写成 `failed`，启动对账不会自动解锁失败项。归因 agent 未配置模型时沿用全局继承链，当前实例因此继承了认证不可用的默认模型。负反馈解析只依赖少量关键词，缺少目标对象和置信度。

本设计必须保持三条既有边界：证据先于模型、失败关闭时不换 provider、正文本地保留与模型授权分离。诊断功能是本地只读视图，不是新的全文采集通道。

## Goals / Non-Goals

**Goals:**

- 复用现有问题账本和锁纪律，恢复失败归因而不重放或重写历史证据。
- 让事件分类、反馈分类和诊断关联都可解释、可分页、可测试。
- 在不扩大 Core 对 Plugin 依赖的前提下向设置界面提供状态和诊断。

**Non-Goals:**

- 不建立新的通用日志数据库、分布式追踪系统或全文搜索平台。
- 不为每次正常成功调用新增一份 JSONL 证据。
- 不改变既有 Session 执行、后台会话归属和复测授权语义。

## Decisions

### D1：沿用 agent 模型配置，不增加第二个模型事实源

归因模型继续由 `agents["insight-organizer"].model` 与既有继承链解析。设置区展示解析结果和来源，并链接既有 agent 模型配置入口；`toolInsight` 设置仍只拥有 `enabled` 与 `directory`。

发车前增加窄预检：模型解析、provider 可用性、本地凭证存在性（apiKey / 集成连接 / 既有 auth.json）、专用 agent 存在性及实际工具集为空。预检只读，不发送测试提示，不产生额外计费请求。既有 `Catalog.provider.available()` 只能证明本地存在凭证配置，无法发现已过期或被网关拒绝的远端凭证；远端 401/403 只能在请求返回后归类为 `auth` 并保持 failed-closed，预检不得为探测凭证有效性而额外发请求。

备选：新增 `toolInsight.model`。拒绝，因为这会与 agent 配置形成两条优先级链，并扩大全局设置协议。

### D2：扩展失败元数据，不破坏既有状态机

问题文档继续使用 `pending/organized/failed`。新增可选 `failure_kind`、`failure_detail`、`attempt_count` 与 `next_retry_at`：`failure_kind` 覆盖 `auth`、`model_unavailable`、`permission_not_ready`、`retryable`、`invalid_output` 与 `evidence_insufficient`。旧读取器忽略新增字段，旧文档缺字段时仍可解析。

认证、模型、权限、无效输出与证据不足问题最终保持 failed-closed；仅限流（429）、超时与临时网络故障在当前已确认任务内做有限退避：单指纹单次确认最多尝试 2 次（首次 + 1 次退避重试），预览必须展示「目标指纹数 × 2」的最大模型请求数上限。重启不把 failed 自动变成 pending。

### D3：一次确认派生一个有界恢复批次

扩展现有重新整理确认服务，使其接受单个指纹或明确的失败指纹集合，并生成一次性恢复批次。确认前只构造预览，不修改 pending、revision 或队列；确认后批次固定目标快照，串行执行，执行期间新失败项不自动加入本批。

失败恢复与全量重新整理是两种不同操作：既有 `reorganize` 把全部证据放回 pending 并递增 `organize_revision`；失败恢复（`resume_failed`）仅在 document 锁内把 `organize_status` 从 `failed` 改回 `pending`、清空失败元数据，保留既有 `organized_evidence_ids`、`pending_evidence_ids` 与 `organize_revision`，绝不重跑已整理证据。若文档没有剩余 pending 证据则跳过并报告。对话工具（扩展既有 `tool_insight` action，不新增工具名）与 UI 共用同一确认和恢复服务：工具调用使用宿主权限确认，UI 使用显式确认对话框和 `confirm=true` 提交；两条入口最终都调用同一批次创建函数，不能只在一侧绕过确认。

备选：重启后自动重试全部失败项。拒绝，因为认证错误会持续消耗请求，也会绕过现有每次整理确认边界。

### D4：事件处置类别与问题指纹分离

在证据字段中新增 `disposition`，取值 `tool_defect`、`invalid_invocation`、`guard_rejected`、`provider_failure`、`expected_not_found`、`unknown`。它是采集层事实，不直接等同于最终问题分类。

错误类别归一采用有序、可测试的签名表：优先稳定事件类别，其次参数路径、错误码和经过白名单的脱敏摘要。任何构造器名都不会成为类别。正常守卫和预期不存在只记录必要指标或证据，不在首次发生时建档；重复无进展仍由现有轨迹检测建档。

失败事件缺少内存 `CallInfo` 时，先按 `sessionID + callID` 只读回查持久会话记录恢复工具名与轮次关联。回查失败才写 `unknown`，不得用当前轮次其他工具猜测。

### D5：负反馈使用显式目标判定与兼容扩展

分类顺序为：明确章节/正文对象 → 明确工具/操作对象 → 明确流程对象 → 未明确对象。关键词只作为分类证据，不再直接决定写作类别。信号新增 `classification_basis`、`confidence` 与 `clarification_required`；未明确对象使用扩展的 `unclassified` 范围和 `other` 类别。

旧信号缺少新增字段时按 legacy 展示，不运行时重分类。新枚举值必须做版本化解析与回滚测试：旧版本可以暂不展示无法识别的新信号，但不得删除或改写文件。

### D6：诊断采用按需联接，不双写完整调用内容

新增诊断领域读取器，输入项目目录和过滤条件，分别以 `sessionID`、`callID`、证据 ID 与指纹联接：

- 会话历史提供完整调用顺序、参数、返回与回合边界；
- tool-insight 提供脱敏证据、轨迹和真实状态；
- 信号与问题文档提供反馈、确认和整理状态；
- 既有会话书籍绑定提供书籍过滤。

默认查询只返回元数据，单页上限 200 条并支持游标；`include_content=true` 才从本地会话历史读取完整输入输出，结果仅用于本地 API 响应和界面展示，不写入日志，也不进入任何模型请求。会话已删除而证据仍存在时返回部分关联。

HTTP 契约与装配参照既有 `ProjectCopyApi` 先例放在 `packages/opennovel` 的实例 HttpApi group 中，由 opennovel 组合层直接装配 plugin 诊断读取器与 Core 会话历史只读接口；`packages/core`、`packages/protocol`、`packages/server` 不引入 Plugin 依赖也不新增插件专属接口。

### D7：UI 是既有设置区的扩展

在 `settings-tool-insight` 增加状态摘要和诊断入口，不另建顶级设置页。模型编辑跳转既有 agent 配置；失败恢复复用 D3；诊断列表默认脱敏，内容查看是本地显式操作。文案遵循根 AGENTS.md 与 `settings-tool-insight.tsx` 既有约束：使用内联简体中文，不修改 `packages/app/src/i18n/*.ts`，禁止硬编码英文文案。

API 变更后从 `packages/client` 执行 `bun run generate`，生成物随实现提交，不手改 `src/generated` 或 `src/generated-effect`。

## Risks / Trade-offs

- [确定性错误签名误分类] → 签名必须同时匹配稳定结构或错误码，新增签名先写正反例，未知继续保持未分类。
- [诊断接口泄露正文] → 默认不返回内容，内容仅本地按需读取，不写日志、不进入归因或复测模型输入。
- [恢复批次放大模型费用] → 确认前显示数量，目标快照固定、串行执行，单项失败不无限重试。
- [新信号枚举影响旧版本] → 保留旧记录解析，增加回滚夹具；无法识别的新记录只不展示，不清理文件。
- [跨项目诊断越权] → 所有过滤先固定当前项目日志根与 Session Location，跨项目 sessionID 返回无匹配。

## Migration Plan

1. 先上线兼容读取、分类和预检，再上线恢复与诊断 API，最后接入 UI。
2. 对现有日志根计算只读基线：证据/信号哈希、问题状态数量、pending 数量；迁移不修改原始 JSONL。
3. 对真实日志根先只读记录全部证据/信号文件 SHA-256 与问题状态基线并做备份；配置有效归因模型后，由用户显式选择失败项抽样恢复验证，现有 38 份认证失败文档不得通过脚本直接批量改状态，验证后核对原始 JSONL 哈希与出现次数不变。
4. 回滚时停止新 API 与队列入口，保留新增元数据和信号；旧版本继续读取旧记录，不执行任何清理或降级重写。
