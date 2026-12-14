# Proposal

## Why

通过标题栏书籍标签来回切书时，左侧章节列表存在两类异常：一是点标签切书时像先回到第一章（列表顶部），停留明显延迟后才切到目标书；二是切到目标书（或切回原书）后，选中章虽正确，列表视口却停在顶部，未滚到当前章。

经带网络延迟的浏览器时序复现，根因有三层：

1. **标签切书恒走无会话中间地址，形成两段式请求瀑布**：`tabHref` 恒返回 `/:dir/novel/:novelID`，丢弃已记忆的 `/session/:id`。切书瞬间旧书次要查询因 `novelID` 变化重取并冒泡全局 `<Suspense>` 清零列表；待目标书首批请求返回后才 `replace` 回跳会话地址，再发第二波详情/写作请求，造成「先回顶、等半天才切过去」。
2. **次要查询冒泡布局层全局 `<Suspense>`，反复清空工作台**：`UpgradeBanner`、`BatchRecoveryBanner`、`NovelSessionSwitcher` 与 `novelActivity` 在查询未就绪时直接读 `.data` 且无局部 `<Suspense>` 截断，迟到返回前后触发 `main.textContent = ""` 摘插工作台、清零 `scrollTop`；`outline` / `world` / `characters` 以 `data.novel != null` 放行，切书瞬间误对旧书发请求。
3. **选中行定位过早断开监听**：`ChapterRow` 就位后仅多确认一帧即销毁 `MutationObserver`，之后的迟到摘插清零滚动偏移时无人补定位，列表永久停在顶部。


## What Changes

- **书籍标签切换直达目标书有效会话地址**：在标签导航层（点击标签、数字快捷键、关闭活跃标签落相邻书、重开已关闭标签、返回最近书籍及标签链接 `href`）同步解析目标书在当前运行期内的绑定会话缓存：优先取该书记忆会话（须在缓存会话树中仍有效），记忆缺失时取最近活跃主会话，直接导航到 `/:dir/novel/:novelID/session/:sessionID`，跳过无会话中间地址与二次回跳；无可用缓存或确认无绑定会话时保持既有工作台首帧回跳流程。会话记忆通过轻量内存镜像同步供导航层读取（兼容桌面端异步 IPC 持久化）。
- **阻断次要查询冒泡全局 `<Suspense>`**：`UpgradeBanner`、`BatchRecoveryBanner` 与 `NovelSessionSwitcher` 在查询 `isPending` 时不读取 `.data`，并以局部 `<Suspense fallback={null}>` 截断；`novelActivity` 同样在 `isPending` 时按空列表处理。次要数据到达仅在宿主内就地更新，不再摘插整棵工作台。`outline` / `world-entries` / `characters` 的启用条件改为校验当前详情归属（`data.novel?.id === novelID()`），避免切书瞬间对旧书误发请求。标签栏通过直接订阅 `QueryCache` 读取绑定会话快照（不创建同 key 占位查询，避免覆盖共享 `Query.options.queryFn`）。
- **选中行定位对迟到摘插持续自愈**：`ChapterRow` 首次定位完成后保留轻量摘出监听（仅选中行一份），一旦因上层边界摘出再插回导致滚动偏移丢失，在重挂后重新执行最小距离定位；用户手动滚动不触发拉回，组件卸载、切换选中或离开章节分段时才终止监听。
- **补充回归测试**：新增单元测试覆盖标签直达地址解析（记忆命中、记忆失效回落最近主会话、无缓存回退基础地址、已归档会话不直达），新增/扩展 e2e 覆盖「带网络延迟下标签 A→B→A 往返切换直达会话地址、无二次回跳、左侧最终定位到记忆章节且不被迟到次要查询清零」以及「无绑定会话书籍在次要查询迟到后不丢失视口定位」。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `titlebar-tabs`：新增「书籍标签切换直达目标书现场」需求，明确有可用会话缓存时直达有效会话地址、失效会话不直达、无缓存时回退既有首帧流程。
- `novel-workspace-layout`：强化「书籍打开的首帧收敛」（次要查询冷挂载不得冒泡摘插已呈现工作台、已访问书籍往返切换直达最终会话视图）与「章节侧栏视口跟随当前章节」（首次定位完成后的迟到摘插仍恢复选中行视口）。

## 非目标

- 不改变无绑定会话书籍的既有落地行为（仍进入阅读视图并恢复阅读进度）。
- 不改变「用户手动滚动浏览时不被后台刷新拉回选中行」的契约；补定位仅针对 DOM 摘出再插回导致的偏移丢失。
- 不引入多书籍工作台实例常驻（keep-alive），仅消除同目录切书时的跨书状态污染与迟到挂起清零。
- 不调整 `useNovelLiveInvalidation` 失效/轮询节奏，不改服务端 API、数据库 Schema、持久化数据格式或 locale 文案。

## Impact

- **packages/app**：
  - `src/app.tsx`（`QueryProvider` 注册工作台 `QueryClient` 缓存访问器）
  - `src/context/tabs.tsx`（标签直达地址解析与导航接入）
  - `src/components/titlebar-tab-strip.tsx`（标签链接 `href` 与点击导航一致）
  - `src/pages/novel/book-session-memory.ts`（新增：按书会话记忆内存镜像、`QueryClient` 缓存访问器桥接与直达目标解析纯函数）
  - `src/pages/novel/workspace-frame.tsx`（同步会话记忆镜像；`outline` / `world` / `characters` 按当前书 key 判定启用；横幅局部 `Suspense` 截断）
  - `src/pages/novel/upgrade-banner.tsx`、`src/pages/novel/batch-recovery-banner.tsx`（`isPending` 守卫，冷查询不读 `.data`）
  - `src/pages/novel/chapter-sidebar.tsx`（`ChapterRow` 定位完成后保留摘出自愈监听）
  - `src/context/tabs.test.ts` 或新增单元测试、`e2e/novel/book-open-transition.spec.ts`、`e2e/novel/chapter-sidebar-focus.spec.ts`
- **兼容性**：仅前端导航定址与查询/定位生命周期调整；标签持久化结构（`NovelTab`）不变，旧标签数据无需迁移。
