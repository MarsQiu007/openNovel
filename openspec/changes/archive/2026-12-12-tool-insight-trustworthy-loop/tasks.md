# Tasks

## 1. 固定基线与兼容边界

- [x] 1.1 记录受影响日志根的证据/信号哈希、问题状态、pending 与反馈分类基线，并从最近失败会话导出脱敏调用链夹具；验证夹具不含完整正文、密钥或未授权附件。
- [x] 1.2 添加旧问题文档、旧信号、新可选元数据和未知新枚举的兼容测试，先确认新增行为测试在旧实现失败；验证原始 JSONL 在读取、空状态查询和重启对账后哈希不变。

## 2. 恢复可信归因

- [x] 2.1 实现归因模型来源展示与发车前模型、provider、认证和空工具权限预检，覆盖认证缺失、显式模型失效和权限未就绪测试；验证失败时不创建 provider 请求且 pending 保留。
- [x] 2.2 实现结构化失败元数据与有限临时故障退避，覆盖 401、429、超时、无效 JSON 和证据不足；验证失败类别准确、无无限重试、旧文档仍可解析。
- [x] 2.3 实现单指纹与多指纹失败恢复（仅 failed → pending，不重跑已 organized 证据）的一次性确认批次，单指纹最多 2 次尝试并在预览展示最大请求数；统一既有 `tool_insight` 工具与 UI 的确认语义；验证确认前零写入、目标快照固定、串行执行和逐项成功/失败/跳过报告。
- [x] 2.4 实现恢复后的文档锁内合并和索引重建，覆盖执行中新增证据、进程重启、重复确认与部分失败；验证证据 ID、出现次数、历史反馈不重复不丢失。

## 3. 收敛事件与反馈分类

- [x] 3.1 实现失败事件处置类别、稳定错误签名和按调用 ID 回查工具名，添加参数校验、provider、守卫拒绝、预期不存在、未知签名与重启丢内存测试；验证构造器名不进入类别。
- [x] 3.2 调整正常守卫与预期不存在的建档策略，保留重复无进展轨迹检测；验证单次字数不足不建工具缺陷、重复非法状态迁移仍可建档。
- [x] 3.3 实现负反馈目标对象、分类依据、置信度和待确认状态，覆盖写作、工具、流程、通用问题、内部提示及旧信号测试；验证通用「有问题」不计入写作结果拒绝。

## 4. 建立只读诊断契约

- [x] 4.1 实现本地诊断领域读取器，按项目、书籍、会话、工具、调用和时间联接会话历史、证据、反馈与问题文档；验证顺序、分页、部分关联、跨项目隔离和默认脱敏。
- [x] 4.2 参照 `ProjectCopyApi` 在 `packages/opennovel` 新增工具洞察 HttpApi group（状态摘要、诊断查询、失败恢复预览/确认），并在 opennovel 组合层装配 plugin 读取器与 Core 会话历史只读接口；验证 Core/Protocol/Server 零改动且不依赖 Plugin，缺内容权限或会话删除时返回明确部分结果。
- [x] 4.3 在 `packages/client` 运行 `bun run generate` 重新生成 SDK，并运行生成物一致性检查；验证所有生成差异来自本 change 契约且未手改生成目录。

## 5. 完成设置与诊断界面

- [x] 5.1 扩展现有工具改进日志设置区，展示模型来源、待整理/失败数量和最近失败原因，接入既有 agent 模型配置入口；认证阻塞场景验证可见、可操作且不自动切换模型。
- [x] 5.2 实现失败恢复预览、确认和结果展示，以及诊断筛选、分页和部分关联展示；验证查询不写日志、完整内容仅本地显式查看、空状态零落盘。
- [x] 5.3 遵循根 AGENTS.md 与 `settings-tool-insight.tsx` 约束使用内联简体中文，不修改 `packages/app/src/i18n/*.ts`；运行受影响 app 测试验证无硬编码英文和布局回归。

## 6. 验收与回归

- [ ] 6.1 在隔离日志夹具中模拟 38 份认证失败问题（含部分已 organized 文档），配置有效模型后经一次确认恢复；验证原始证据哈希、出现次数与历史反馈不变。再对真实日志根只读记录 SHA-256 基线并备份，经用户确认后抽样恢复认证失败项，核对原始 JSONL 与未选中文档完全未变。
  - 验收记录：隔离夹具 38 份认证失败（均含部分已 organized 证据）一次确认恢复测试已通过（`packages/plugin/test/tool-insight/recovery.test.ts`，Bun 1.3.14 下 193/193 通过）；真实日志根 `D:\AI\Novels\logs` 已只读计算 SHA-256 基线并完整备份至 `D:\AI\Novels\logs-backup-2026-12-12T06-33-30-335Z`（含 `baseline-sha256.json`，其中 `a6e9de986f59` 为 38 failed / 18 organized）。真实认证失败项的抽样恢复涉及真实模型计费与写入，待用户确认有效归因模型后通过设置区「失败恢复」执行。
- [x] 6.2 在 `packages/plugin`、`packages/novel-store`、`packages/opennovel`、`packages/server`、`packages/app` 等受影响包目录运行聚焦测试、`bun typecheck` 和变更文件 oxlint，修复全部本 change 引入问题。
- [x] 6.3 运行 plugin 全量测试、受影响 app/Core/Server 回归、全仓 typecheck 与 lint，穷举检查新导出、未消费 API 字段、重复分类通道和无用 import；清理本 change 引入的冗余代码。
- [x] 6.4 运行 `openspec validate tool-insight-trustworthy-loop --strict`，逐项核对规格场景、实现和测试证据；确认未修改小说数据、未扩大正文模型授权并记录验收结果。

## Implementation Commits

- `b2a94a7888` `feat(plugin): 完善工具归因预检、失败恢复与只读诊断闭环`——发车前模型/凭证/权限预检、结构化失败元数据与有限退避、一次确认失败恢复批次、事件处置与确定性签名、负反馈低噪声分类、只读诊断读取器与实例 HttpApi/SDK。
- `b36cfd4651` `feat(app): 扩展工具改进日志状态、失败恢复与只读诊断设置区`——归因模型来源与快捷配置、状态摘要、失败恢复确认对话框与脱敏分页诊断面板。

### 归档后收尾修复

- `c7d741c8b4` `chore(sdk): 补齐工具洞察接口的 openapi.json`——实施期只运行了 `packages/sdk/js/script/build.ts`，漏跑仓库根 `script/generate.ts`，导致 `packages/sdk/openapi.json` 未同步新增 toolInsight 路由（CI generate 漂移）；补齐再生成产物。
- `b2ac446222` `fix(opennovel): 实时读取工具洞察全局配置目录`——`toolInsightHandlers` 原在 layer 构建时缓存 `Global.Service.config` 快照，同分片其他用例先初始化 `Global.Service` 后，`beforeAll` 修改 `Global.Path.config` 不生效导致读写路径错位；改为请求处理时实时读取 `Global.Path.config`（对齐 `handlers/global.ts`），本地 4/4 分片全量通过。

## Workflow follow-up

- 收集并记录带 `OpenSpec-Change: tool-insight-trustworthy-loop` 的实现提交（2 个实现提交，另有 2 个归档后收尾修复提交 `c7d741c8b4`、`b2ac446222`）。
- 同步主 specs、归档 change、合并并推送 main，确认远端工作流全部通过后清理功能分支。
