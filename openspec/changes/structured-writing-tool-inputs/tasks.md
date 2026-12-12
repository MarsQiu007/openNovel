# Tasks

## 1. 固定输入失败基线

- [ ] 1.1 从历史错误签名建立结构化设定、版本化计划、技法来源与数值参数的回归夹具，覆盖非法 JSON、缺 source_title、非法操作、数字字符串和数组误传；验证新增测试在旧契约下按预期失败。
- [ ] 1.2 穷举七类设定、角色 profile、版本 1/2 计划和全部技法入库路径的现有合法夹具，验证结构化重构不缩小合法输入范围且不改数据库格式。

## 2. 结构化设定与整理计划

- [ ] 2.1 实现按类型区分的 `settings` 数组 Schema 和整批预检，将 `save_novel_settings` 切换到结构化输入并删除 `settings_json` 执行路径；验证字段路径错误零写入及既有引用、文本和影响面规则。
- [ ] 2.2 拆分计划对象解码与 JSON 文档解析，让 dry-run/stage/batch/apply 共用结构化 `plan` 和既有业务校验器；验证版本兼容、确认、白名单、暂存和收件箱行为不变。
- [ ] 2.3 删除工具旧 `plan_json` 字符串执行分支，保留既有计划文档和导出读取；验证旧工具参数明确失败、旧持久文档仍可读取且 UI 不新增直接导入/执行控件。

## 3. 建立章节技法批量入口

- [ ] 3.1 实现 `save_chapter_techniques` 的会话绑定书与章节所属书一致性校验、书名/章节位置自动填充，以及当前正文/已消费草稿存档切片摘录核验，覆盖不存在、跨书、回退不匹配与换行归一测试；验证完整证据契约且不修改 `TechniqueTable` 结构。
- [ ] 3.2 抽取同步事务内核心 `saveTechniqueTx`（原 async `saveTechnique` 委托复用），实现质量预检、逐项 created/merged/rejected 结果和可写项单事务结算，事务提交后再记录埋点；验证单项拒绝不拖回合法项、存储异常回滚且不伪装部分成功。
- [ ] 3.3 更新 cleaner 输出、director 调用与权限表，将 `packages/core/test/plugin/novel-writer.test.ts` 工具计数断言从 106 更新为 107，使章节流程只使用新入口且 cleaner 仍无写权限；验证通用 save_technique 对话学习和既有规范化不回归。

## 4. 收敛数值参数与所有生成方

- [ ] 4.1 实现 Effect Schema 解码期生效的字段级 `IntegerInput` 白名单，仅接入真实存在的 `search_techniques.limit`（及同语义只读 limit）与 `arcs.chapter_order`，逐字段验证数值/字符串等价、小数/科学计数法/数组拒绝、越界和未登记字段不转换。
- [ ] 4.2 更新 architect、cleaner-contract、director、工具描述、app 编排提示和测试辅助函数，执行全仓旧参数 grep；验证所有本流程生成方不再输出字符串 JSON 或空来源字段。

## 5. 验收与回归

- [ ] 5.1 在隔离书籍中执行结构化建设定、版本 1/2 整理 dry-run/stage/batch/apply 和章节技法批量保存，验证实际数据库结果、历史、确认与技法状态符合既有规则。
- [ ] 5.2 在 AI 拆章隔离夹具中运行 cleaner → 落章 → 章节技法入库，覆盖正常清洗和原文回退；验证真实 chapter_id 来源正确、不可追溯摘录被拒绝且章节正文不受影响。
- [ ] 5.3 在 `packages/plugin`、`packages/app` 及其他受影响包目录运行聚焦测试、`bun typecheck` 和变更文件 oxlint，再运行 plugin 全量测试、相关 Core 工具注册回归、全仓 typecheck 与 lint。
- [ ] 5.4 检查公共 Protocol/Server HttpApi 未发生未记录变化；如确有变化，先更新提案工件并在 `packages/client` 运行 `bun run generate` 和生成物一致性检查。
- [ ] 5.5 清理本 change 引入的重复验证器、未使用旧解析路径、冗余导出和无用 import，运行 `openspec validate structured-writing-tool-inputs --strict` 并逐项核对规格场景与测试证据。

## Workflow follow-up

- 收集并记录带 `OpenSpec-Change: structured-writing-tool-inputs` 的实现提交。
- 同步主 specs、归档 change、合并并推送 main，确认远端工作流全部通过后清理功能分支。
