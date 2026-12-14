# Tasks

## 1. 章节与卷查询引用稳定

- [x] 1.1 在 `packages/app/e2e/utils/novel-workspace.ts` 与 `e2e/novel/chapter-sidebar-focus.spec.ts` 先补充后台刷新回归用例（SSE 触发刷新后选中行 DOM 身份不变、采样 `scrollTop` 不归零；手动滚动到顶部后刷新不被拉回；追加新章后既有行节点与视口不变），运行确认当前基线按预期失败
- [x] 1.2 在 `packages/app/src/context/novel-queries.ts` 为 `useChapters` 与 `useVolumes` 增加 `reconcile: "id"`，并补充查询协调测试（refetch 返回新 JSON 时未变条目引用 `===` 相等、变化字段正确更新），运行测试与 1.1 中前两类用例确认转绿

## 2. 选中行定位调度加固

- [ ] 2.1 在 `packages/app/e2e/novel/chapter-sidebar-focus.spec.ts` 补充定位韧性用例（列表子树挂载后被暂时摘出再插回、布局延迟超过原 30 帧窗口、以及页面由不可见恢复可见后均定位到恢复章节），运行确认当前基线按预期失败
- [ ] 2.2 在 `packages/app/src/pages/novel/chapter-sidebar.tsx` 重写 `ChapterRow` 定位 effect：以清理旗标区分销毁与暂时摘出、按时间预算等待非零布局、不可见时挂起并在 `visibilitychange` / `focus` 时唤醒，运行 2.1 用例及既有全部侧栏聚焦 e2e 确认转绿

## 3. 集成校验与代码卫生

- [ ] 3.1 在 `packages/app` 运行 `bun typecheck`（含 e2e tsconfig）、相关单元/浏览器测试与完整 `chapter-sidebar-focus.spec.ts`，并在仓库根目录对改动文件运行 oxlint，确认全部通过且无新增 warning
- [ ] 3.2 自查改动未引入同类、冗余、无用代码（新增长期无人引用的导出、只被死代码使用的 import、data 从未被消费的查询通道、常驻未清理的全局监听），确认工作树仅包含本提案范围内文件

## Workflow follow-up

- 收集实现提交写入 `## Implementation Commits`（commit 带 `OpenSpec-Change: chapter-sidebar-live-focus`），运行 `openspec validate chapter-sidebar-live-focus --strict` 并同步 `novel-workspace-layout` 主规格。
- 归档变更并以 ff-only 合并至 `main`，推送后确认 GitHub Actions 全部通过，清理功能分支并同步 `D:\AI\Codes\openNovel`。
