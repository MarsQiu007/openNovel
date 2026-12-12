# Design

## Context

当前 `import_split_window` 在文本中给出数值游标，extract 再按当前存档重建窗口并校验 cutter 的数字结论，commit 又接收一组由模型抄写的游标、偏移和字数。窗口已经有强边界提示，但仍把强制边界的数字选择交给 cutter。原书存档行只有内容哈希、文件位置和 split_cursor，没有可跨回合结算的组章草稿。

WorkRun 在 Core 中持久化，当前重复 claim 遇到进行中单元会报错，非法迁移只返回一句原因。清洗超限已在代码中回退原文，但主规格仍同时存在“拒绝并结构清洗”和“原文回退”两种表述，且回退后的待补清洗仅靠模型记录。

## Goals / Non-Goals

**Goals:**

- 让窗口、草稿、章节和存档游标形成可重放的原子结算链。
- 只把叙事语义选择交给模型，所有数值事实由系统持有。
- 在不改变 WorkRun 状态单调性的前提下消除无意义重复错误。

**Non-Goals:**

- 不建立通用 LLM 工具工作流引擎，不把 cutter/cleaner 改为服务端自动多 agent 循环。
- 不引入内容寻址对象存储或复制原文到草稿表。
- 不改变快速拆章、普通写作与章节人工编辑流程。

## Decisions

### D1：统一边界求解器输出强制或可选两种模式

窗口构建与 extract 校验共同调用共享求解器 `resolveChapterBoundary(context, range)`，返回 `boundary_mode=forced|selectable`、本章标题块范围、强制章末单元（如有）与边界提示，禁止两份扫描逻辑漂移：

- **章首窗口**（游标位于卷题/章题标题块起点，或全书开头元信息并入第一章）：本章对应原书完整章节。跳过本章标题块后，下一章题行距窗口起点不超过 `HARD_MAX_WORDS`（3500）且存在时 → `forced`，章末为该章题行前一句；短章豁免仅在此模式生效。下一章题行超出硬上限或窗口内不存在且全书未临近结尾 → `selectable`（强边界让位于字数闸门）。
- **章中延续窗口**（游标处于上一超长章内部，起点非标题块）：本章是上一章的延续段而非原书新章。窗口内出现的下一章题行属于下一章起点，MUST NOT 作为本章 `title_hint`；若其在硬上限内，本章收束于该章题行前一句（避免吞并下一章），按上一章同名续章编排（复用同名（1）（2）机制），不占用下一章章题；若其超出硬上限或不存在，按 selectable 由 cutter 在硬字数区间内选点。

forced 模式下 cutter 输入仍包含窗口，但 `parseCutterOutput` 不再要求 `endSentence`（若多余提供则忽略），`segments` 上界由求解器给出的强制章末句号校验；selectable 模式保留 `endSentence` 必填与全部硬校验。窗口提示在 forced 正常区间也必须明确告知 cutter 无需选择章末。

备选：窗口返回候选边界 ID 全集。当前不采用，因为合法叙事切点很多，枚举会扩大提示并制造新的选择复杂度；本 change 只确定性接管本来就没有语义选择空间的强边界。

### D2：窗口句柄无状态，草稿句柄持久化

`window_id = hash(novelID, archiveTextHash, cursor, windowStart, windowEnd)`，其中 `archiveTextHash` 是读取存档文件时现算的 UTF-8 文本 SHA-256。

**哈希基准兼容**：既有 `novel_archives.content_hash` 记录的是导入原始文件字节哈希（`sha256Hex(source.bytes)`，可能为 GBK/BOM），与落盘的 UTF-8 存档文本不恒等，MUST NOT 直接拿它与文件现算哈希比对。新增可空列 `novel_archives.archive_text_hash` 专门记录存档文本 SHA-256：新建 AI 拆章书在导入事务内同步写入；存量书该列为空时，`loadSplitContext` 以当前存档文件现算哈希懒回填建立基准（不阻断续拆），非空时现算哈希不一致即报 `archive_modified`，禁止继续组章。extract 根据当前存档重算窗口并比对句柄；不匹配即过期，不尝试恢复旧窗口。extract 与 commit 均须解析当前目标书籍（显式 `novel_id` 或会话绑定书），并要求其与 `window_id` / `draft_id` 所属 `novel_id` 一致；仅凭持有他人 `draft_id` 不得跨书落章。

新增 `novel_split_drafts` 表，字段包括：

- `id`、`novel_id`、`archive_text_hash`、`window_id`；
- `window_cursor`、`end_offset`、`raw_word_count`、`source_hash`；
- `segments_json`、标题块范围与必要边界事实；
- `status=active|consumed|stale`、`chapter_id`、`commit_request_hash`；
- 创建与结算时间。

草稿 ID 由书籍、存档哈希、游标、章末、分段和源文哈希确定性派生。相同 extract 重试返回同一行；草稿不复制正文，commit 重新读取存档并按哈希与偏移重建。已消费草稿保留窄元数据用于精确重试，随书籍删除级联清理；过期活动草稿只标 stale，不删历史。

### D3：commit 先处理精确重试，再进入新落章事务

commit 接收 `draft_id`、原始章题和清洗正文。先对 `trim` 后章题与统一换行后的请求正文计算 `commit_request_hash`：

- 草稿 consumed 且哈希相同：直接返回保存的章节与当前结果；
- 草稿 consumed 且哈希不同：返回冲突；
- 草稿 active：校验存档哈希、当前游标和草稿源文哈希后进入事务。

新落章在单个同步 `withTransaction` 内完成：重新读取草稿与存档行（校验存档哈希与 `split_cursor`）、以 `WHERE novel_id = ? AND split_cursor = draft.window_cursor` 乐观条件更新游标并断言 `changes === 1`、执行既有标题编排（含上一章同名回溯改题）、卷懒创建、`createChapterTx`（同事务写入 `split_cleaning_pending`）、消费草稿，并将同书 `window_cursor` 早于新游标的 active 草稿标记为 `stale`。任一步失败全部回滚；并发下只有一个游标条件更新成功，其他提交重读后返回 stale/conflict。异步 `scanReferences` 在事务提交后执行（与 `repair_split_title_blocks` 一致，不破坏 `withTransaction` 同步回调约束）。

标题与正文防护继续使用 `ai-split-title-boundary` 的共享标题块范围，不在新协议中复制一份清洗逻辑。精确重试返回已保存章节前，同样校验当前会话目标书籍与草稿 `novel_id` 一致。

### D4：明确更新内部工具契约，不保留双协议

`import_split_window` 元数据与模型可见输出增加 `window_id`；extract 接收窗口句柄、forced 模式所需分段或 selectable 模式的章末与分段；commit 只接收草稿句柄、章题和正文。

旧的游离数值参数从工具 Schema 删除，避免模型继续混用。director、测试辅助函数、工具描述和进度恢复说明同批更新。本 change 不新增工具名，需核对 `packages/core/test/plugin/novel-writer.test.ts` 的 106 工具计数断言保持不变。升级前已发出但未 commit 的窗口/提取结果不可结算，恢复时从持久游标重新取窗；已经落章的数据不迁移。

### D5：待补清洗作为章节独立状态

`chapters` 表新增可空 TEXT 列 `split_cleaning_pending`（JSON：`reason`、`raw_word_count`、`fallback_hash`、`created_at`），并在公开 `Novel.Chapter` / `ChapterDetail` 契约中以可选摘要暴露；缺省为空，现有章节无需回填。该字段不属于写作状态，不参与章节顺序或正文版本主键。

回退 commit 在同一事务写入待办。章节列表与拆章进度直接复用该字段，不新增重复查询端点。清除仅限两条路径：既有整章清理写回，或显式解决入口——复用既有 `update_chapter` 工具新增可选参数 `resolve_split_cleaning` 与 `content`（不新增工具名，保持 Core 106 工具计数不变）。该显式入口属于导入拆章善后，不走 `write_chapter`/`revise_chapter` 的写作顺序与目标字数门禁（避免回退短章被常驻下限误拦），但必须满足「当前正文与回退正文不同，且字数偏差 ≤10%、无标题残留、单段 ≤1000 字全部闸门通过」，先归档旧版本再更新正文并清除待办。普通 `update_chapter` 标题/状态修改与 `revise_chapter` 局部修订不自动清除待办。

### D6：WorkRun 同状态操作幂等，非法迁移保持拒绝

`claimNext` 发现进行中单元时返回同一运行簿，并在 `WorkRunTool.Output` 的可选字段 `claim_outcome` 中标记 `existing`（正常领取为 `claimed`；持久化 `Run` schema 不变）；它不修改单元、不重置计数，也不允许领取下一项。完成已完成项、跳过已跳过项、以相同原因阻塞已阻塞项均返回当前运行簿且不更新时间、不重置熔断计数或触发重复副作用。

`SessionWorkRun.InvalidTransition` 扩展可选结构化字段（`code`、`currentState`、`allowedActions`、`activeItem`），由 `WorkRunTool` 映射到 `ToolFailure.metadata`（携带 `current_state`、`allowed_actions`、`active_item` 与 `code`），模型可见消息同时列出这些事实。相同阻塞项或跳过项但原因不同返回 conflict，不覆盖首次原因；为此 `skipItem` 接收可选 `reason` 并持久化到单元 `note`（与 `blockItem` 对称，空白原因归一化为 `null`）。`WorkRunTool.toModelOutput` 同步输出 `claim_outcome`（有值时输出 `{ claim_outcome, run }`），确保模型实际可见而非仅存在于 schema。

进程重启对账、暂停/恢复、连续受阻熔断和 finish 语义不变。该行为作用于所有 WorkRun 消费者，因此必须运行逐章审查、导入整理和 app dock 回归。

### D7：公开契约按实际消费面最小扩展

拆章工具是 Plugin 内部 agent 契约，不进入公共 HTTP API。只有章节待补清洗字段进入既有章节/进度响应时扩展 Schema/Protocol/Server，并由 app 消费；不新增重复查询端点。公开契约变化后从 `packages/client` 运行 `bun run generate`。

## Risks / Trade-offs

- [已消费草稿随章节增长] → 只保存窄元数据、不复制正文；先保留精确重试能力，后续若有独立保留策略需另立 change。
- [旧会话仍按参数习惯调用] → Schema 错误给出新取窗路径，director 与 cutter 同步切换，不用双协议长期兼容。
- [全局 WorkRun 幂等改变恢复行为] → 同状态只读返回，不越过进行中项；运行全部消费者回归。
- [草稿与外部存档修改冲突] → 内容哈希和游标双重校验，显式 stale，禁止猜测重定位。
- [待补清洗错误清除] → 只有正文哈希实际变化且全部门窗通过才清除，局部修订不自动清除。

## Migration Plan

1. 新增草稿表和章节可空待办字段，迁移不修改章节、存档正文、存档哈希或现有 split_cursor。
2. 部署新边界求解器与工具契约后，活动队列仍按既有重启对账挂起；用户恢复时重新取窗。
3. 在隔离夹具覆盖强制/可选边界、精确重试、冲突、并发与回退，再进行真实书小范围续拆。
4. 回滚代码前必须停止 AI 拆章队列；保留草稿和待办字段。旧版本无法消费新草稿，但仍可从已提交 split_cursor 继续，不得回滚游标或删除新表。
