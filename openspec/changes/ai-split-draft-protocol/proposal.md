# Proposal

## Why

AI 拆章仍让模型在窗口、cutter、extract 与 commit 之间手工传递章末句号、游标、偏移和原章字数，导致强章题边界、非法分段、字符串游标及过期窗口反复拒绝。历史日志中 `import_split_extract` 出现 62 次强边界拒绝；截至最近会话仍发生同类问题，说明只补提示词不能消除协议性失误。

## What Changes

- 将原书完整连续章题形成的唯一有效强边界交由执行器确定；强制边界模式下 cutter 不再选择章末，只负责章题与章内分段等语义产出。
- **BREAKING**: `import_split_window` 返回绑定存档版本与游标的 `window_id`，`import_split_extract` 以窗口句柄和必要语义选择生成持久 `draft_id`，不再接受无窗口归属的游离游标。
- **BREAKING**: `import_split_commit` 改为只接收 `draft_id`、章题和清洗正文；移除模型可见的 `window_cursor`、`end_offset`、`raw_word_count` 抄写通道，由草稿提供确定性事实。
- 为 extract 和 commit 建立精确重试语义：相同输入返回同一句柄或原章节，冲突重用、过期窗口、存档变化和游标不一致显式失败。
- 将章节创建、版本与派生数据处理、草稿消费和存档游标推进纳入同一事务与并发检查，防止重复章节、部分提交和游标回退。
- 保留现有句末、引号、字数、标题块、正文防护与清洗质量闸门；无权由系统唯一确定的叙事边界仍由 cutter 选择并经硬校验。
- 将清洗超限行为统一为存档无标题正文回退，并持久记录待补清洗状态与原因；状态可查询，不能只依赖 director 进度笔记。
- 改善 WorkRun 非法迁移反馈与同状态精确重试：返回当前单元、当前状态和允许动作，重复领取不得越过进行中单元，重复完成/跳过不得产生额外副作用。

## Non-Goals

- 不静默退回快速规则拆章，不放宽合法字数、引号、内容质量和标题边界闸门。
- 不让 cutter 通读全书，不改变稳定队列总数、连续失败熔断与用户显式恢复语义。
- 不重写已完成章节或原文存档，不自动补写历史清洗结果。
- 不在本 change 改造通用设定/技法工具参数；章节来源结构化入库由后续 change 处理。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `narrative-split`: 修改组章输出、窗口与草稿落章协议、幂等事务及清洗回退的可观察行为。
- `agent-work-continuation`: 扩展队列非法迁移反馈与同状态精确重试，保持状态单调与恢复边界。

## Dependencies

- 实施前 SHALL 完成 `tool-insight-trustworthy-loop`，以统一诊断视图建立最近会话基线并观察新协议故障。
- `structured-writing-tool-inputs` 依赖本 change 落章后的稳定章节 ID 与草稿结算语义。

## Impact

- `packages/plugin`: AI 拆章窗口、extract/commit、director/cutter/cleaner 契约、待补清洗查询与测试。
- `packages/novel-store`、`packages/server`: 新增草稿持久表、存档文本哈希列（`archive_text_hash`，兼容原始字节 `content_hash`）与章节待补清洗字段/迁移；既有存档、章节、版本和书籍数据兼容保留。
- `packages/core`、`packages/schema`: WorkRun 同状态重试、迁移错误上下文和相关输出契约。
- `packages/app`: 既有章节/导入进度界面展示待补清洗状态，沿用内联简体中文约束，不修改 i18n locale 文件。
- `packages/opennovel`、`packages/server`、`packages/protocol`、`packages/client`: 仅在公开章节或进度契约新增待补清洗字段时同步更新并重新生成 SDK。
- 数据兼容性：保留当前存档游标和全部章节；升级前已经发出的旧窗口视为过期，恢复时从当前游标重新取窗，不重放旧 commit。
