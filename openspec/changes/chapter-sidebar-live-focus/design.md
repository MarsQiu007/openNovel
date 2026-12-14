# Design

## Context

问题背景见 `proposal.md` 的 Why。当前实现有两个相互放大的缺陷：

1. `packages/app/src/context/novel-queries.ts` 的 `useChapters` / `useVolumes` 未传 `reconcile`。`@tanstack/solid-query` 在 `useBaseQuery.ts` 中强制 `structuralSharing = false`，且 `opts.reconcile === undefined` 时按 `false` 直接返回新结果，因此每次后台失效（5 秒防抖、15 秒轮询、`session.status` / `session.next.updated`）都会把 `data` 整体替换为全新对象数组。`ChapterSidebar` 的 `<For each={chapters}>` 与 `<For each={volumesSorted()}>` 按对象引用做 key，导致全列表行销毁重建，滚动容器在旧行移除瞬间高度塌缩、`scrollTop` 被钳制为 0，再由新挂载选中行的 effect 拉回。
2. `ChapterSidebar` 的 `ChapterRow` 定位 effect 使用「最多 30 帧 `requestAnimationFrame`」重试：首行 `if (!el.isConnected || ...) return` 会在节点被上层边界暂时摘出文档时永久终止；固定 30 帧在慢速打开、窗口 `show: false` / 最小化 / 遮挡节流时过早耗尽；且页面从不可见恢复可见或窗口重新聚焦时没有重新触发定位的入口。

仓库内 `global-sync/event-reducer.ts` 等列表存储已普遍采用 `reconcile(..., { key: "id" })` 保持引用稳定，`@tanstack/solid-query` 原生支持在查询选项中传入 `reconcile: "id"`。

## Goals / Non-Goals

**Goals:**

- 后台刷新只更新变化的章节/卷字段，未变化条目保持对象引用与行 DOM 身份不变。
- 选中行定位在节点暂时摘出、布局延迟、窗口后台/遮挡恢复后仍能收敛到当前选中行。
- 用户手动滚动浏览列表时，不被后台刷新或重复挂载的选中行拉回。
- 保持既有 `chapter-sidebar-focus.spec.ts` 全部场景语义不变。

**Non-Goals:**

- 不全局修改 `QueryClient` 默认配置，不波及其他未评估的查询与面板。
- 不引入虚拟列表或改造 `<Show>` 分段重挂模型。
- 不修改滚动定位的 `nearest` 对齐策略与「部分可见即不滚动」判定。

## Decisions

### D1 在 `useChapters` 与 `useVolumes` 上启用 `reconcile: "id"`

在两个查询的 `createQuery` 选项中加入 `reconcile: "id"`。

- 首次加载时 `@tanstack/solid-query` 内部会 `structuredClone` 后写入 store；后续刷新调用 Solid `reconcile(data, { key: "id" })(store.data)`，按 `id` 复用既有数组项代理，仅对 `title`、`order`、`status`、`wordCount`、`volumeId`、`splitCleaningPending` 等变化字段做细粒度写入。
- `volumesSorted()` 与 `chaptersByVolume()` 虽然每次生成新的排序数组，但元素引用不变，Solid `<For>` 的 `mapArray` 按 `===` 命中既有行：纯刷新零 DOM 摘插；末尾追加新章只挂载新行；调整顺序仅移动既有节点。
- 配套修正 `<For each={volumesSorted()}>` 内的分卷章节读取：原先 `const chapters = chaptersByVolume().grouped.get(volume.id) ?? []` 是一次性快照（旧实现依赖卷引用每次变化重建整棵子树才掩盖），启用 `reconcile: "id"` 后卷引用稳定会导致卷内增删章节不刷新；改为 `const chapters = () => chaptersByVolume().grouped.get(volume.id) ?? []` 与 `<For each={chapters()}>` 响应式读取，保持卷稳定引用的同时正确响应卷内章节变化。
- 备选方案（不选）：在 `workspace-data.ts` 用 `createMemo` 手动做浅比较缓存——重复造轮子且容易漏掉嵌套字段；或改全局 `QueryClient` 默认 `reconcile`——影响面不可控。

### D2 以「取消旗标 + 有效预算 + 可见性唤醒」重写 `ChapterRow` 定位调度

将行内定位 effect 调整为以下状态机（保持在 `ChapterRow` 内，不预先提取单次使用的外部 helper）：

1. **触发与终止**：`createEffect` 依赖 `props.isSelected` 与 `props.listVisible()`，两者同时为真时启动本轮定位；effect 清理函数置位局部 `cancelled = true`，取消未执行的帧回调并移除 `visibilitychange` / `focus` 监听。仅选中离开、列表隐藏或组件销毁才终止。
2. **摘出不退出**：`settle` 仅检查 `cancelled` 及响应式条件；若 `!el.isConnected`（被上层边界暂时摘出文档，组件尚未销毁），不调用 `scrollIntoView`，直接调度下一帧继续等待重挂，不视为失败。
3. **布局不可用不计入有效尝试**：读取 `list` 与 `el` 的 `getBoundingClientRect()`；仅当 `listRect.height > 0 && rowRect.height > 0` 时执行 `el.scrollIntoView({ block: "nearest", behavior: "auto" })`。以起始时间戳计算总等待上限（如 3000ms，覆盖慢速打开与低帧率节流），而非固定 30 帧；行与列表视口存在任意交集（含部分可见）即判定定位成功并停止。
4. **不可见时挂起等待唤醒**：若 `document.visibilityState === "hidden"`，不执行滚动也不消耗等待预算，注册一次性 `visibilitychange`（并监听窗口 `focus`），待页面恢复可见/聚焦后立即重新调度 `settle`，解决后台/遮挡打开书籍后回到顶部的问题。
5. **同帧摘插自愈与成功即停**：实测冷启动打开书籍时，`LocalProvider` 在 `init()` 中同步求值 `fallback` memo 会读取 `models.recent.list()`（`createResource`），向布局层 `<main>` 的 `<Suspense>` 注册挂起；异步存储/配置查询落地触发 `refetch` 时，`<Suspense>` 在无 marker 分支执行 `main.textContent = ""` 并插回同一 DOM 节点——浏览器原生清零 `scrollTop`，且同帧摘插不触发 `IntersectionObserver`。若该摘插发生在首次 `scrollIntoView` 之后，仅检查 `isConnected` 会在停止后丢失位置。因此行内定位在收敛窗口（上限 3000ms）内挂接仅监听 `childList` 的 `MutationObserver`：一旦检测到包含本行的祖先被移除即置 `detached` 并调度下一帧补定位；行落入视口后还需经过一个无摘出的确认帧才清理全部监听、帧回调与观察器。停止后不再干预用户手动滚动，除非发生新的选中变化或侧栏收起后重新展开。
6. **右栏会话挂起截断**：`workspace-frame.tsx` 右栏 `<SessionPage />` 原先缺少主区已有的面板级 `<Suspense>` 边界，打开带绑定会话的书籍时会话时间线/输入框冷挂载挂起会冒泡至布局层 `<Suspense>` 摘插整棵工作台。补齐 `<Suspense>`（无 fallback，与主区一致）后就地截断挂起，避免整树假卸载。

### D3 回归测试分层

- **e2e（`e2e/novel/chapter-sidebar-focus.spec.ts`）**：
  - 扩展 `e2e/utils/novel-workspace.ts` 的 mock：支持测试中途追加章节（保持既有参数可选、向后兼容），复用 `{ directory, payload }` 包装的 SSE `session.status` 事件触发真实 `invalidateNovel()`。
  - 用例 A（刷新不重置视口）：60 章恢复第 55 章，4ms 间隔采样 `scrollTop`，触发 SSE 刷新后断言选中行节点 `===` 不变且采样最小值 `> 0`。
  - 用例 B（手动滚动不被抢占）：手动设 `scrollTop = 0` 后再次触发 SSE 刷新，断言刷新后仍为 `0`。
  - 用例 C（追加新章稳定）：mock 追加第 61 章并触发 SSE，断言行数变为 61、第 55 章节点不变、`scrollTop` 不变。
  - 用例 D（延迟布局/可见性恢复）：模拟列表挂载初期布局延迟（或 `visibilityState` 为 `hidden` 后切换为 `visible`）超过原 30 帧窗口，断言最终仍定位到恢复章节。
- **既有回归**：原 7 个 e2e 用例与 `workspace-frame` / `novel-queries` 相关单元测试必须全部通过。

## Risks / Trade-offs

- [`reconcile: "id"` 要求条目含唯一 `id` 字段] → `ServerNovelChaptersOutput` 与 `ServerNovelVolumesOutput` 均以 `id` 为主键；若某条数据缺失 `id`，Solid `reconcile` 退化为按索引协调，不会抛错。
- [3 秒等待上限在极端卡顿时仍可能耗尽] → 相比原 500ms 提升 6 倍，且不可见时间不消耗预算；正常桌面端首帧布局在数帧内完成，不会触及上限。
- [监听 `visibilitychange` / `focus` 增加全局监听开销] → 仅在「选中行尚未完成定位」的短窗口内注册，定位成功或 effect 清理时立即移除，无常驻全局监听。
- [无 API 契约变更] → 无需在 `packages/client` 运行 `bun run generate`。
