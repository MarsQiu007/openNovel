# Design

## Context

`save_novel_settings` 先 `JSON.parse(settings_json)` 再进入类型与文本处理；`organize_settings` 也先解析计划字符串。cleaner 已返回结构化设定和技法，但 director 还要重新编码设定、补齐技法来源并逐项调用通用保存工具。现有 `saveTechnique` 已集中实现质量过滤、规范化和同名合并，应继续作为唯一业务事实源。

数值字符串错误来自模型工具 JSON 的常见形态，但当前 Schema.Number 在执行前直接拒绝。需要只放宽明确字段，不能引入全局隐式转换。

## Goals / Non-Goals

**Goals:**

- 用一份结构化校验器贯穿 dry-run、stage、batch 和 apply，同时保留持久计划 JSON 的兼容读取。
- 章节技法保存复用既有质量与合并服务，并保证同批可写项的存储原子性。
- 穷举工具 Schema、agent 提示和 UI 生成指令，避免只改执行器。

**Non-Goals:**

- 不重构设定或技法数据库领域模型，不改变公共 HTTP API。
- 不为所有工具引入递归 Schema 或通用 JSON 自动修复模型。
- 不让 cleaner 获得写库工具，不增加嵌套子代理。

## Decisions

### D1：结构化设定使用按类型区分的输入 Schema

为 `settings` 定义可变的结构化数组与按 `type` 区分的输入联合，复用现有角色、档案、关系、世界观等字段词汇。解码失败在执行器前返回具体路径；执行器先做整批结构和文本预检，再进入现有角色优先、ref 解析、影响面和写入流程。

业务写入语义不由 Schema 重写：现有标准化、角色保护、部分业务错误处理和描述历史仍调用原函数。旧 `settings_json` 参数从工具 Schema 删除，不保留运行时双分支。

备选：继续接收字符串并增加 JSON 修复模型。拒绝，因为会把确定性协议问题变成额外 LLM 成本和正文风险。

### D2：计划对象与计划文档共用一个验证器

把现有 `parseOrganizePlan` 拆成两层：

- `decodeOrganizePlan(value: unknown)`：验证未知对象、版本与操作形状；
- `parseOrganizePlan(text: string)`：只为既有持久文档/导出做 JSON 解码，然后调用前者。

工具的 dry-run/stage/batch/apply 都接收 `plan` 对象并调用 `decodeOrganizePlan`，后续继续复用现有 `validateOrganizePlan`。持久化记录和文档仍保存同一版本化 JSON，格式与版本 1/2 兼容不变。

`setting-organization-ui` 中“不提供 plan_json 导入”的产品约束保持原义：不新增文件导入或直接执行控件。app 只把生成给 agent 的说明改为结构化 plan，不修改 UI 交互。

### D3：新增章节技法入口，通用保存入口不退化

新增 `save_chapter_techniques`，参数为 `chapter_id` 与技法数组；cleaner 的章节技法 evidence 只输出 `excerpt` 与 `annotation`。工具根据章节找到所属书籍和章节坐标，构造完整 `TechniqueEvidence`。

技法表（`TechniqueTable`）是项目级 `.novel/novel.db` 表（无 `novel_id` 列，本 change 不改表结构）；「跨书不匹配」指会话已绑定书籍与 `chapter_id` 所属 `novel_id` 不一致时拒绝，书名（`NovelTable.title`）与章节位置（`第 N 章 章题`）始终取自该章节所属书籍与章节坐标。AI 拆章书通过 `ai-split-draft-protocol` 的 `novel_split_drafts`（按 `chapter_id` 查已消费草稿，取 `[window_cursor, end_offset)` 并排除标题块）核验存档原文；其他书籍只核验当前章节正文。文本比较仅统一换行，不做模糊匹配。回退后既不在当前正文也不在允许存档原文中的摘录按 `source_mismatch` 拒绝。

通用 `save_technique` 保留原参数与对话学习用途，既有缺 sourceTitle 的规范化、质量过滤和存量迁移不变。director 在章节流程只使用新入口，其他流程不被迫伪造 chapter_id。

### D4：批量内容拒绝与存储结算分开

既有 `saveTechnique` 是 async 函数且内部经 `getDb(directory)` 读写，不能直接塞进同步 `withTransaction`。先把「过滤 → 规范化 → 同名查找 → 合并/写入」抽取为接收 `tx` 的同步事务内核心 `saveTechniqueTx`，原 `saveTechnique` 保持 async 签名委托该核心。批量入口先逐项做来源、结构和质量预检，得到可写项与 rejected 项；可写项在单个 `withTransaction` 中逐项调用 `saveTechniqueTx`，任何意外存储错误都回滚本批可写项并以工具失败返回；内容 rejected 不参与该事务，也不阻断合法项。`recordMetrics` 埋点在事务提交后按实际结算结果记录。

返回每项输入索引、名称、created/merged/rejected 与原因。director 只能针对 rejected 项修改后重提，不得自动重提 created/merged 项。批量入口加入 director 权限表、工具目录测试和工具数量断言，cleaner 仍无写权限。

### D5：整数归一是字段级输入 Schema，不是全局预处理

建立共享的 Effect Schema 解码原语 `IntegerInput`。工具参数在 `execute` 之前已由 Schema 解码（`tool-runtime.ts`），因此必须在 Schema 层完成归一，不能只在 execute 内强转。仅替换代码中真实存在且经测试确认的整数字段：`search_techniques.limit`（及同语义只读查询 limit）与 `arcs` 的 `chapter_order`（仓库中不存在 `source_import.max_chars`，不得写入虚构字段）。解码只接受十进制整数形态，再调用原有范围检查；数组、对象、小数、科学计数法、NaN、Infinity 与混合文本在解码期拒绝，不进入执行器。

每个接入字段必须有数值与字符串等价测试，以及非法形状和越界反例。不得把它用于 `novel_id`、章节 ID、`draft_id` 或 AI 拆章旧游标。

### D6：同批更新所有生成方与消费方

需要同步审查并修改：

- architect 的 `settings_json` 示例；
- cleaner-contract 与 cleaner 的设定/技法输出；
- director 的快速整理、AI 拆章与恢复指令；
- organize_settings 工具描述和 app 中的批处理编排提示；
- 权限测试、Core 工具数量冒烟、agent 提示契约测试与所有直接调用辅助函数。

本设计不改变公共 HTTP 契约，因此预期无需 SDK 生成。若实现必须扩展公共契约，先回到 proposal/design/tasks 记录原因和生成任务，再修改 API。

## Risks / Trade-offs

- [严格联合 Schema 漏掉既有合法设定字段] → 先用现有工具夹具穷举七类设定与 profile 扩展，保留业务层兼容词汇。
- [章节摘录因合法纠错无法精确匹配] → 允许已关联存档原文核验；无法追溯仍拒绝，不用模糊相似度放行。
- [批量事务回滚合法项导致调用方重试拒绝项困惑] → 存储失败与内容拒绝使用不同结果形态，失败时不报告任何 created/merged。
- [字段级整数归一扩散成宽松输入惯例] → 白名单集中登记，新增字段必须带测试和明确理由。
- [旧提示仍生成字符串参数] → 全仓 grep 旧参数并做提示契约断言，删除所有本流程调用方而不仅改工具说明。

## Migration Plan

1. 先落地共享解码器和章节来源服务，再切换工具 Schema 与所有提示，最后删除旧参数路径。
2. 不做数据库迁移；已有设定、技法、计划文档、历史会话和章节版本保持原样。
3. 用历史错误签名构造回归：非法 JSON、缺来源字段、非法操作类型、数字字符串与数组误传。
4. 回滚时恢复旧工具 Schema 与提示即可；新入口产生的数据仍使用既有表和证据格式，不需要降级清理。
