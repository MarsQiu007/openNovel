# Tasks

## 1. 固定失败基线与新契约

- [x] 1.1 使用统一诊断视图还原最近拆章会话的窗口、cutter、extract、commit 和 WorkRun 调用链，生成脱敏夹具；验证强边界、非法分段、字符串游标和过期窗口各有可执行失败用例。
- [x] 1.2 添加 forced/selectable 输出、草稿句柄、精确重试、冲突、回退待办和 WorkRun 同状态操作的失败测试，并验证旧契约在实现前按预期失败；保留全部既有标题与正文防护测试。

## 2. 接管确定性边界

- [x] 2.1 实现共享 `resolveChapterBoundary` forced/selectable 边界求解器，区分章首窗口与超长章章中延续段（延续段不占用下一章章题、按同名续章编排），让窗口提示与 extract 校验调用同一结论；覆盖首章元信息、卷题、连续章题、短章、超长章跨窗口和引号缺陷测试。
- [x] 2.2 修改 cutter 与 director 契约及 `parseCutterOutput`，使 forced 模式不要求 `endSentence` 且以强制章末校验 `segments` 上界、selectable 模式保留语义选择；验证提示词示例、解析器与运行时分支一致。

## 3. 建立持久草稿与原子落章

- [x] 3.1 新增草稿表、索引、`novel_archives.archive_text_hash`（区分原始字节 `content_hash`）和章节待补清洗字段迁移，验证旧库升级保留全部章节、存档哈希和 split_cursor，书籍删除级联清理草稿。
- [x] 3.2 实现基于存档文本实际 SHA-256 的 `archive_text_hash` 懒回填/新书写入与 `window_id` 生成校验（元数据不符报 `archive_modified`，GBK/BOM 原始字节哈希不误判）、确定性草稿 ID 和 extract 持久化，覆盖相同输入重试、外部改存档、游标推进、过期与孤儿草稿；验证草稿不复制正文。
- [x] 3.3 将 commit 改为草稿句柄契约并删除旧游离数值参数，补充目标书籍与草稿所属书籍一致性校验（防跨书落章），更新全部工具描述、director 和测试辅助调用；验证旧参数与跨书 `draft_id` 显式失败且可重新取窗，Core 106 工具计数断言不变。
- [x] 3.4 实现 commit 精确重试、冲突检测、带当前游标条件的乐观更新（`changes === 1`）和单同步事务（建卷/建章/上一章回溯改题/消费草稿/旧 active 草稿标 stale，异步 `scanReferences` 在提交后执行），故障注入覆盖章节、卷、版本、派生写入与游标任一步失败；验证无重复章节或部分提交。

## 4. 收敛回退与队列行为

- [x] 4.1 统一清洗超限为无标题存档正文回退，并在同事务写入待补清洗原因与哈希；验证主规格两种旧表述冲突被消除且正文标题防护不回归。
- [x] 4.2 实现 `chapters.split_cleaning_pending` 可空列与公开契约摘要、合格整章清理后的自动清除与 `update_chapter` 显式解决入口（`resolve_split_cleaning` + `content`，不受写作顺序/目标字数门禁误拦但过拆章全闸门）；验证正文未变化、普通局部修订或字数/标题/段落任一闸门不通过时不能清除，合格后保留版本记录。
- [x] 4.3 扩展 `InvalidTransition` 结构化字段并映射到 `ToolFailure.metadata`，在 `WorkRunTool.Output` 与 `toModelOutput` 暴露 `claim_outcome`，`skipItem` 持久化 `reason`，实现重复领取、同状态完成/跳过/阻塞幂等（不重置熔断计数），覆盖冲突原因、暂停、重启对账和连续受阻熔断；验证状态单调且无重复副作用。

## 5. 同步消费面与公开契约

- [x] 5.1 在章节与拆章进度响应中暴露待补清洗摘要并更新 app 既有界面，不新增重复查询通道；遵循 app 目录约束使用内联简体中文、不修改 i18n locale 文件，并运行受影响测试。
- [x] 5.2 如公开 Protocol 或 Server HttpApi 有变化，在 `packages/client` 运行 `bun run generate` 并执行生成物一致性检查；验证没有手改生成目录或未消费字段。
- [x] 5.3 穷举检查快速拆章、逐章审查、导入整理和普通写作 WorkRun 消费者，运行对应 Core、Plugin 与 app 回归；验证同状态幂等不改变暂停/恢复和完成语义。

## 6. 验收与回归

- [x] 6.1 在隔离书籍中连续覆盖有章题、无章题、卷题、短章、长章、回退、崩溃重试和并发提交场景；验证至少 20 个连续章节无协议性重复拒绝、无重复落章且游标单调。
- [ ] 6.2 对真实 AI 拆章书先备份数据库与存档并记录章节/游标基线，经用户确认后再小范围恢复续拆（涉及真实模型调用）；验证原文哈希、既有章节和队列总数不变，中断后精确重试不重复，回退章可查询待补清洗。
  - 验收记录：已完成真实库只读备份与基线记录（`D:/AI/Novels/backups/ai-split-draft-protocol-2026-12-12T07-55-14-697Z`，含 `novel.db` 一致性快照、`baseline.json` 与 3 份存档，SHA-256 全部一致）：`adult` 项目《堕落天使之不归路》131 章/游标 380403、《堕落系统》504 章/游标 1234658、《堕落天使之绿》43 章/游标 119990。真实续拆涉及付费模型调用与线上数据写入，待用户确认后执行。
- [x] 6.3 在 `packages/plugin`、`packages/novel-store`、`packages/core`、`packages/app` 等受影响包目录运行聚焦测试、`bun typecheck` 和变更文件 oxlint，再运行 plugin/Core 全量测试、全仓 typecheck 与 lint。
  - 验收记录：Bun 1.3.14 下 plugin 1467/1467、app 1077/1077 通过；Bun 1.4.3 下 core 1476/1476、novel-store 367/367、server 247/247、opennovel 4/4 分片通过；7 个改动包 `bun typecheck` 与变更文件 oxlint（0 error）通过，SDK/client 再生成零漂移。端到端验收新增跨多窗口超长章无下一章题时误判新章起点的修复（`resolveChapterBoundary` 与 `decisionStartsAtHeading` 统一章首判定）。
- [x] 6.4 检查并清理本 change 引入的冗余导出、重复边界逻辑、未消费草稿字段和无用 import，运行 `openspec validate ai-split-draft-protocol --strict` 并逐项核对规格与测试证据。

## Implementation Commits

- `5fa5d7a068` `feat(core): 完善工作队列状态迁移幂等与结构化错误`
- `7c1fdab2db` `feat(novel-store): 新增拆章草稿表与存档文本哈希及待补清洗字段`
- `307aa81ad6` `feat(schema): 新增章节待补清洗公开契约`
- `c87bdffbee` `feat(server): 落章写入存档文本哈希并映射章节待补清洗摘要`
- `7c192689ac` `chore(sdk): 重新生成拆章待补清洗契约产物`
- `981f4bdf47` `feat(plugin): 实现拆章确定性边界、持久草稿原子落章与补清洗闭环`
- `fa28f9cff9` `feat(app): 展示章节待补清洗徽标与提示`

### 归档后收尾修复

- `f151dfc59a` `fix(plugin): 收窄拆章强制章末句号的可空类型`——pre-push 全仓 typecheck 发现 `BoundaryDecision` 非判别联合导致三元分支未收窄 `forcedEndSentence`，提取常量并以 `??` 收敛类型，消除 `as number` 断言。

## Workflow follow-up

- 收集并记录带 `OpenSpec-Change: ai-split-draft-protocol` 的实现提交（7 个实现提交，另有 1 个归档后收尾修复提交 `f151dfc59a`）。
- 同步主 specs、归档 change、合并并推送 main，确认远端工作流全部通过后清理功能分支。
