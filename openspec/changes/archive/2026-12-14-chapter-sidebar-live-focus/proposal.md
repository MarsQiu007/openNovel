# Proposal

## Why

AI 拆章或写作会话进行中，左侧章节列表会不定时跳动：有时选中章节被贴到视口最底边，有时直接回到列表顶部；用户手动向上滚动浏览其他章节时，也会被后台刷新强行拽回选中行。此外，重新打开书籍时，章节列表偶发停留在顶部，不滚动到恢复的当前阅读章节。

根因有两层：一是 `@tanstack/solid-query` 默认关闭 `structuralSharing` 且未配置 `reconcile` 时按全量替换处理，`useChapters` / `useVolumes` 每次后台刷新（5 秒防抖、15 秒轮询、会话状态事件）都产生全新对象引用，Solid `<For>` 按引用比较 key，导致全部章节行销毁重建、滚动位置先塌缩归零再回弹；二是 `ChapterRow` 的行内定位 effect 在首帧遇到节点暂时摘出文档（`!el.isConnected`）时直接退出且不再重试，30 帧（约 500ms）重试上限在慢速打开或窗口最小化/遮挡节流时过早耗尽，且窗口恢复可见或聚焦时没有补定位。

## What Changes

- **保持章节与卷列表引用稳定**：为 `useChapters` 与 `useVolumes` 配置 `reconcile: "id"`，后台刷新只增量更新变化字段，未变化的章节与卷保持对象引用不变，已有行 DOM 不再因轮询/SSE 刷新被销毁重建。
- **加固选中行定位生命周期**：重写 `ChapterRow` 定位调度——节点被上层 Suspense 暂时摘出文档时不放弃定位，待重新挂回后继续；针对打开书籍时 `LocalProvider` 最近模型资源迟到落地引发布局层 `<Suspense>` 同帧摘出再插回（`textContent=""` 清零 `scrollTop` 且不触发 IO），在收敛窗口内以 `MutationObserver` 感知摘出并经无摘出确认帧后才停止；列表尚未完成布局或页面不可见不消耗重试预算；监听页面可见性与窗口聚焦，后台/遮挡期间打开书籍后在窗口恢复可见时补定位；组件真正卸载或选中态离开后才终止。
- **截断右栏会话挂起冒泡**：为工作台右栏 `<SessionPage />` 补充与主区一致的面板级 `<Suspense>` 边界，会话页/输入框冷挂载挂起时就地兜底，不再冒泡布局层全局 `<Suspense>` 摘插整棵工作台。
- **补充回归测试**：新增「后台刷新返回新数据时保留行节点身份、滚动位置不归零、手动滚动不被抢占」与「重开书籍遇摘插/延迟布局/后台恢复后仍定位到当前章」的自动化测试，并确保既有侧栏聚焦测试全部通过。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `novel-workspace-layout`：强化「章节侧栏视口跟随当前章节」需求，补充后台数据刷新不重置视口/不抢占手动滚动、以及重开时延布局或窗口恢复可见后仍完成定位的可验证场景。

## 非目标

- 不改变 `scrollIntoView({ block: "nearest" })` 的最小滚动语义：已部分可见的选中行不被推至视口底边/顶边，不做居中滚动。
- 不在 AI 拆章落新章时自动把选中章节切换为最新章节（避免打断用户正在阅读的章节）。
- 不调整 `useNovelLiveInvalidation` 的 5 秒防抖 / 15 秒轮询节奏，也不改写作流水线、拆章工具或服务端接口。
- 不涉及 locale 文案、数据模型或本地持久化格式变更。

## Impact

- **packages/app**：
  - `src/context/novel-queries.ts`（`useChapters`、`useVolumes` 查询选项）
  - `src/pages/novel/chapter-sidebar.tsx`（`ChapterRow` 定位调度、同帧摘插自愈与可见性/聚焦补定位）
  - `src/pages/novel/workspace-frame.tsx`（右栏会话页面板级 `<Suspense>` 截断）
  - `e2e/novel/chapter-sidebar-focus.spec.ts`、`e2e/utils/novel-workspace.ts`（如需支持测试中途追加章节/触发刷新的 mock 参数）及相关单元测试
- **兼容性**：仅前端查询缓存协调方式与定位调度调整，无协议/API、数据库 Schema 或持久化数据变更，不影响其他工作台面板。
