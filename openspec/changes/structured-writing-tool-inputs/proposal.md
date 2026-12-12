# Proposal

## Why

工具日志显示，模型在业务判断之外频繁损耗于机械编码：`save_novel_settings` 的字符串 JSON 出现 11 次语法失败，设定整理计划出现 26 次参数错误，技法保存反复缺少来源字段。字符串内嵌 JSON 和 cleaner → director → 工具之间的来源字段转写扩大了失败面，也掩盖了真正需要模型判断的内容质量。

## What Changes

- **BREAKING**: `save_novel_settings` 使用结构化 `settings` 数组替代 `settings_json` 字符串；设定类型、数据、文本格式、角色引用和关系解析规则保持不变。
- **BREAKING**: `organize_settings` 的 dry-run/stage/batch/apply 使用结构化 `plan` 对象替代工具参数中的 `plan_json` 字符串；版本 1/2 计划、完整校验、用户确认、暂存与收件箱语义保持不变。
- 持久化或文档中的序列化计划仍可使用 JSON 与既有版本格式；本 change 只移除 agent 工具调用中的二次字符串编码，不建立两套工具执行路径。
- 新增章节技法批量入库入口，以真实 `chapter_id` 确定性填充书名与章节来源，cleaner 只输出技法和原文证据；通用 `save_technique` 继续服务非章节来源的对话学习。
- 章节技法批量入口逐项返回 created/merged/rejected，合法质量过滤与同名合并保持不变；单项内容拒绝不导致其他成功项被自动整体重试，异常存储失败仍明确返回失败。
- 更新 architect、cleaner、director、导入整理与相关 UI 提示，使输出 Schema、工具 Schema 和调用说明一致，禁止继续生成空来源字段或字符串化计划。
- 对白名单中的简单整数参数支持无损数字字符串归一，覆盖 limit、max_chars、chapter_order 等已观察场景；数组、对象、小数、非数字文本和越界值继续拒绝。

## Non-Goals

- 不降低技法质量要求，不让无证据或模糊指令绕过过滤，不改变技法 unverified/合并状态规则。
- 不跳过设定整理的 dry-run、引用保护、角色保护、用户确认或审阅收件箱。
- 不改变既有数据库实体、已保存计划文档和技法证据格式，不迁移历史会话工具调用。
- 不对所有工具做全局宽松类型强转，不兼容 AI 拆章旧游标参数。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `setting-agent-tools`: 增加结构化批量设定写入及字段级校验行为。
- `setting-reorganization`: 将工具输入改为结构化版本化计划，保留既有计划文档和安全流程。
- `technique-library`: 增加章节来源确定、批量保存、逐项结算与证据核验行为。
- `tool-failure-semantics`: 增加白名单整数参数的无损归一与非法类型失败边界。

## Dependencies

- 实施顺序位于 `tool-insight-trustworthy-loop` 和 `ai-split-draft-protocol` 之后，使用可信诊断评估失败率，并消费已结算章节的真实 ID。
- 不修改前两个 change 的草稿、游标、WorkRun 或日志恢复契约。

## Impact

- `packages/plugin`: 设定写入与整理工具、章节技法批量入口、数值参数解码、architect/cleaner/director 提示和全部调用方测试。
- `packages/app`: 生成 agent 指令的设定整理/导入提示同步使用结构化计划与章节技法入口，不改变现有 UI 安全边界。
- `packages/novel-store`: 复用现有设定与技法写入服务；只有批量入库确需持久状态时方可做兼容扩展，不预设新表。
- `packages/schema`、`packages/protocol`、`packages/server`、`packages/client`: 本 change 不改变公共 HTTP 契约；若实现发现必须扩展，则先更新 design/tasks，并重新生成 SDK。
- 本地数据兼容性：不迁移已有设定、技法、计划或历史会话；旧 JSON 计划文档继续可读，旧工具参数在升级后得到明确契约错误而非静默执行。
