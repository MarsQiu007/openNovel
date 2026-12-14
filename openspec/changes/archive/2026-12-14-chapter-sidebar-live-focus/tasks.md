# Tasks

## 1. 章节与卷查询引用稳定

- [x] 1.1 在 `packages/app/e2e/utils/novel-workspace.ts` 与 `e2e/novel/chapter-sidebar-focus.spec.ts` 先补充后台刷新回归用例（SSE 触发刷新后选中行 DOM 身份不变、采样 `scrollTop` 不归零；手动滚动到顶部后刷新不被拉回；追加新章后既有行节点与视口不变），运行确认当前基线按预期失败
- [x] 1.2 在 `packages/app/src/context/novel-queries.ts` 为 `useChapters` 与 `useVolumes` 增加 `reconcile: "id"`，并补充查询协调测试（refetch 返回新 JSON 时未变条目引用 `===` 相等、变化字段正确更新），运行测试与 1.1 中前两类用例确认转绿

## 2. 选中行定位调度加固

- [x] 2.1 在 `packages/app/e2e/novel/chapter-sidebar-focus.spec.ts` 补充定位韧性用例（列表子树挂载后被暂时摘出再插回、布局延迟超过原 30 帧窗口、以及页面由不可见恢复可见后均定位到恢复章节），运行确认当前基线按预期失败
- [x] 2.2 在 `packages/app/src/pages/novel/chapter-sidebar.tsx` 重写 `ChapterRow` 定位 effect：以清理旗标区分销毁与暂时摘出、按时间预算等待非零布局、不可见时挂起并在 `visibilitychange` / `focus` 时唤醒，运行 2.1 用例及既有全部侧栏聚焦 e2e 确认转绿

## 3. 集成校验与代码卫生

- [x] 3.1 在 `packages/app` 运行 `bun typecheck`（含 e2e tsconfig）、相关单元/浏览器测试与完整 `chapter-sidebar-focus.spec.ts`，并在仓库根目录对改动文件运行 oxlint，确认全部通过且无新增 warning
- [x] 3.2 自查改动未引入同类、冗余、无用代码（新增长期无人引用的导出、只被死代码使用的 import、data 从未被消费的查询通道、常驻未清理的全局监听），确认工作树仅包含本提案范围内文件

## Implementation Commits

- `f23c7e0747` `fix(app): 章节与卷查询按 id 协调后台刷新保持行引用稳定`
- `8b1a52a2b7` `fix(app): 加固章节侧栏选中行定位调度并截断右栏挂起冒泡`

## Workflow follow-up

- [x] 收集实现提交写入 `## Implementation Commits`（commit 带 `OpenSpec-Change: chapter-sidebar-live-focus`），运行 `openspec validate chapter-sidebar-live-focus --strict` 并同步 `novel-workspace-layout` 主规格。
- 验证记录：新增 2 个查询协调浏览器单测与 8 个侧栏 e2e 回归用例（后台 SSE 刷新行身份与视口稳定、手动滚动不被拉回、拆章追加、同帧摘出插回、首滚后微任务摘插自愈、超 30 帧布局延迟、不可见恢复可见、分卷追加响应式），修复前均按预期变红；修复后 `chapter-sidebar-focus.spec.ts` 15/15 通过，关联 5 个 novel e2e 文件在 `CI=true --retries=0 --repeat-each=2` 5 workers 下 64/64 通过，`bun typecheck`（含 e2e tsconfig）通过，根目录 oxlint 0 error 且无新增 warning（本地 `bun test` 全量存在的 `solid-js/jsx-dev-runtime` 解析报错在未改动基线检出同样复现，与本次改动无关）。
- [x] 归档变更并以 ff-only 合并至 `main`，推送后确认 GitHub Actions 全部通过，清理功能分支并同步 `D:\AI\Codes\openNovel`。
- 分支 `chapter-sidebar-live-focus` 已 ff-only 合并至 `main`（`992dc17f09`）并推送，本地功能分支已清理。
- GitHub Actions 已全部通过（`992dc17f09`）：`generate`（1m3s）、`typecheck`（4m28s）、`CodeQL`（5m37s）、`test`（`node-runtime` 48s、`e2e (linux)` 8m11s、`unit (linux)` 15m31s、`e2e (windows)` 18m38s、`unit (windows)` 18m41s）。
- `D:\AI\Codes\openNovel` 已从 `2f13bae8c6` ff-only 同步至 `992dc17f09`，两份检出工作树均干净。
