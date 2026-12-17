# Proposal

## Why

对真实工具调用日志与当前 V2 代码的联合审查发现，写作工具并不缺大类，但多条高频链路在权限执行、输入契约和上下文解析上存在系统性缺口：V2 插件宿主未执行集中权限闸门，导致 `ask` 不生效、通配 `allow` 隐式放行未声明的插件工具；`commit_observer_delta` 仍以裸 JSON 字符串接收输入，近期出现大量结构错误、章节摘要外键失败以及张力/时间线静默丢数据；`save_novel_settings`、`save_chapter_techniques`、`submit_chapter_review` 等的模型可见 Schema 不足，且 `delete_setting` 会把用户引向不支持角色的 `update_setting`。这些问题直接造成重复调用、错误恢复卡死和成功提示下的数据缺失，需要在同一变更中恢复既有权限契约并补强工具输入与归属解析。

## What Changes

- **恢复 V2 插件工具权限闸门**：所有插件工具执行前经统一权限断言；只有精确 `allow`（含已保存的精确授权）可免审批，精确 `ask` 必须审批，精确 `deny` 阻止执行；通配 `allow` 不再隐式授权未声明插件工具；插件工具内部的 `ctx.ask` 使用同一精确授权语义。
- **收紧写作 agent 插件工具权限面**：为每个 novel-writer agent 明确声明已知插件工具的 `allow` / `ask` / `deny`；只读与专职 agent 不得隐式获得删除、配置修改等越权工具，高影响工具继续保留 `ask` 确认；不改变内置（非插件）工具权限语义。
- **类型化状态 delta 提交**：`commit_observer_delta` 新增结构化 `delta` 数组输入并保留 `delta_json` 兼容；在写入前按条目与事实类型校验必需字段，禁止静默跳过 `tension` / `timeline`；`chapter_summary` 以工具参数 `chapter_id` 为权威回填并拒绝不一致值，消除空字符串外键失败。
- **强化设定与章节工具契约**：`save_novel_settings` 暴露按设定类型区分的字段级 Schema；`delete_setting` 的角色保护失败改为指引 `manage_characters` 退场；章节读取、列举与更新工具统一按“显式 `novel_id` → 会话绑定（含父链继承）→ 单书兜底”解析归属。
- **补齐定位与枚举校验**：`save_chapter_techniques` 支持 `chapter_id` 或 `chapter_number` 定位并校验一致性；`submit_chapter_review` 的维度名由共享 38 维枚举约束，schema 解码期拒绝自造维度。

**非目标（Non-Goals）**：

- 不放宽 `write_chapter` / `revise_chapter` 的章节字数硬门禁，不引入容差。
- 不处理 `import_split_finalize` 的尾部完结标记或尾文裁剪。
- 不清理遗留工具入口、不重构工具可发现性提示词、不改动 `tool_insight` 开关或反馈平台。
- 不修改内置文件/Shell/浏览器工具的权限语义，不为第三方插件新增权限配置面。
- 不自动合并角色、不自动猜测多书项目的小说归属，也不引入数据库表结构迁移。

## Capabilities

### New Capabilities

- `state-delta-commit`: observer 状态 delta 的结构化输入、逐事实校验、章节归属权威回填与无静默丢数据契约。
- `chapter-review-submission`: 章节评审提交的共享维度枚举与提交前校验契约。

### Modified Capabilities

- `plugin-tool-permission`: 恢复 V2 插件工具的集中精确授权、插件内部子操作审批与内置写作 agent 的显式插件工具权限清单。
- `setting-agent-tools`: `save_novel_settings` 的类型化字段级 Schema，以及 `delete_setting` 对出场角色退场的正确恢复指引。
- `tool-failure-semantics`: 章节读取、列举与更新工具统一解析会话绑定书籍，多书且无法解析时仍明确失败。
- `technique-library`: `save_chapter_techniques` 支持章节序号寻址、会话归属解析与标识一致性校验。

## Impact

- 受影响包：`packages/core`（PermissionV2 精确授权语义、V2 PluginHost 集中权限闸门及测试）、`packages/plugin`（novel-writer agent 权限表、状态提交、设定/章节/评审/技法工具及测试）。
- 无 Protocol/HttpApi 公共契约变更，无需重新生成 SDK；无数据库表结构或持久化格式迁移。
- 兼容性：合法结构化调用保持可直接执行；新增的结构化 `delta` 与类型化设定 Schema 会将原先后置的非法输入拒绝前移到写入前；旧 `delta_json` 仍可解析，合法历史数据无需迁移。既有书库、章节与技法数据保持原样。
