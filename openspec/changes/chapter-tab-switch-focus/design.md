# Design

## Context

书籍工作台路由为单条 `/:dir/novel/:novelID/:seg?/:id?`（`NovelWorkspaceLayout` 仅按目录 `keyed`），同目录切书时 `NovelWorkspaceFrame` 不卸载，仅 `params.novelID` / `params.id` 变化。工作台外层是 `layout-new.tsx` 中无 marker 的 `<main><Suspense>{props.children}</Suspense></main>`：Solid 在该边界挂起/恢复时通过 `parent.textContent = ""` 清空再插回子树，节点身份虽保留，但滚动容器的 `scrollTop` 会被浏览器重置为 0。

`@tanstack/solid-query@5.91.4` 的查询结果代理在 `state.data === undefined` 时读取 `.data` 会调用 `queryResource()`；若读取发生在非 user effect（如 JSX 表达式或 `createMemo`），会向最近的 `<Suspense>` 注册挂起。

## Goals / Non-Goals

**Goals:**

- 已打开过的书籍之间通过标签往返切换时，一次定址到目标书的有效会话路由，消除「无会话地址 → 回跳会话地址」的两段式请求瀑布。
- 切书前后任何非首帧次要查询（升级状态/进度、批量写作状态等）冷挂载或迟到返回，都不得冒泡全局 `<Suspense>` 摘插工作台。
- 无论摘插发生在选中行首次定位之前还是之后，只要选中章未变且非用户手动滚走，列表最终视口都稳定落在选中章。
- 直达的会话必须来自当前运行期内已确认的绑定会话树，归档/删除的会话不得直达。

**Non-Goals:**

- 不改动 `NovelTab` 持久化结构与迁移逻辑。
- 不为每本书保留独立的工作台 DOM 实例。
- 不改变书架首次打开一本冷缓存书籍时经 `adoptDecision` 决策回跳的既有契约。

## Decisions

### D1：标签直达目标书会话——以「当前运行期绑定会话缓存」为安全边界

在标签导航层读取 `novelKeys["bound-sessions"](decode64(tab.dir), tab.novelID)` 的缓存 `NovelSessionOption[]`，并结合按书会话记忆镜像解析直达地址：

1. 若缓存存在且非空：
   - 记忆会话 `rememberedSessionID` 存在于 `flattenNovelSessionOptions(cached)`（含子代理）时，直达该会话；
   - 否则复用 `resolveAutoAdoptTarget({ sessions: cached, allSessions: flatten(cached), rememberedSessionID })` 取最近活跃主会话直达；
   - 该缓存已通过 `useNovelLiveInvalidation` 在归档事件时精确失效，且 `boundNovelSessions` 已过滤归档会话，因此不会直达已归档/已删除会话。
2. 若缓存不存在（如冷启动后尚未打开过该书）或确认为空，回退到 `novelHref(tab)`（`/:dir/novel/:novelID`），由工作台首帧门内的 `adoptDecision` 按既有契约完成回跳或停留。

**为什么不直接读 `perBookState.sessionId` 盲跳？** 本地存档可能指向已在其他客户端删除或归档的会话；而 `adoptDecision` 在 `params.id` 存在时直接返回 `stay`，盲跳死会话会让用户卡在空白/找不到会话兜底页。以运行期绑定缓存为准可在零额外网络往返的前提下保证落点有效。

**为什么用内存镜像传递 `rememberedSessionID`？** 桌面端 `Persist.global` 走异步 IPC，`tabs.tsx` 无法同步 `await` 存储。新增 `book-session-memory.ts` 模块维护 `Map<bookKey, sessionID>`：`WorkspaceFrame` 在 `perBookStateReady()` 后水合已有存档，并在 `params.id` 变化时同步写入；键包含 `server` + `dir` + `novelID`，避免跨服务/跨目录串书。

**为什么用注册器桥接 `QueryClient`？** 组件树中 `TabsProvider` 位于 `QueryProvider`（`QueryClientProvider`）外层，`tabs.tsx` 内不能直接调用 `useQueryClient()`。参照既有 `setNavigate(navigate)`（`layout-new.tsx` → `notification-click.ts`）的桥接模式，在 `QueryProvider` 创建 `QueryClient` 时注册访问器（卸载时清理），使 `tabs.select` / `navigateTab` / `toggleHome` 与标签 `<a href>` 共用同一 `resolveBookTabHref` 纯函数。纯函数本身显式接收缓存数据与记忆值，单元测试无需挂载组件树。标签 `<a href>` 通过 `subscribeBookBoundSessions` 直接订阅 `QueryCache` 快照并监听记忆版本号，保证缓存或记忆异步就绪后 `href` 响应式更新；左键导航在点击瞬间实时解析。

**为什么标签栏不能用 `enabled: false` + 占位 `queryFn` 的同 key 查询订阅？** TanStack Query 同一 `queryKey` 在缓存中共享同一个 `Query` 实例，任何 observer 的 `setOptions` 都会覆盖共享的 `Query.options.queryFn`。实测在真实请求失败重试的间隙，占位 `queryFn: () => Promise.resolve([])` 会被重试执行并写入 `success([])`，导致绑定失败时闪现懒创建空态。直接订阅 `QueryCache` 不创建 observer，既不发起请求也不污染共享查询配置。

### D2：阻断次要查询冒泡——`isPending` 守卫 + 局部 `<Suspense>` 双保险

- `UpgradeBanner`：`status.isPending` / `progress.isPending` 时不读取对应 `.data`（按 `undefined` 处理），组件外层包 `<Suspense fallback={null}>`。加载中横幅保持隐藏，返回后仅在横幅宿主内就地展开。
- `BatchRecoveryBanner`：`batch.isPending` 时不读取 `batch.data`，外层同样以 `<Suspense fallback={null}>` 截断。
- `NovelSessionSwitcher`：`sessions.isPending` 时不读取 `sessions.data`（`trigger()` 的函数实参会立即求值，挂起会经 Kobalte `MenuTrigger` 冒泡到 `NewLayout`），外层以 `<Suspense fallback={null}>` 截断。
- `workspace-frame.tsx` 的 `novelActivity`：`boundSessions.isPending` 时按空数组处理，不读取 `.data`。
- `workspace-frame.tsx` 中 `outlineQuery` / `worldQuery` / `charactersQuery` 的 `enabled` 不再读 `data.novel != null`（切书瞬间会残留旧书详情），改为校验 `data.novel?.id === novelID()`，确认详情归属当前书后才放行，避免对旧书误发次要请求。

**为什么不改 `layout-new.tsx` 全局 `<Suspense>`？** 全局边界还承担其他页面（书架、会话重定向等）的初始加载兜底；在工作台内部按既有 `book-open-transition` / `settings-panel-keepalive` 确立的「面板级 Suspense 截断」模式收敛，影响面最小且符合既有架构纪律。

### D3：选中行定位从「一帧确认后销毁」改为「空闲待命、摘出唤醒」

`ChapterRow` 定位 effect 在选中行进入视口且连续一帧未再摘出后，**停止 `requestAnimationFrame` 轮询但不销毁 `MutationObserver`**：

- 无摘出、无选中变化时无任何逐帧开销（每个列表仅有 1 个选中行持有 observer）。
- 当上层边界再次将行或祖先摘出文档时，`MutationObserver` 置 `detached = true`、`confirmed = false` 并调度 `settle()`；重挂回文档且 `scrollTop` 被清零导致行出视口时，重新执行 `el.scrollIntoView({ block: "nearest", behavior: "auto" })`。
- 用户手动滚动不会触发 `MutationObserver` 的节点移除记录，因此不会把用户从手动浏览位置拉回。
- 组件卸载、选中态切换、侧栏不可见或行持续 3 秒无法获得非零布局时，仍按原逻辑彻底 `cleanup()`。

## Risks / Trade-offs

- **[缓存会话在极短窗口内被外部归档]**：SSE 归档事件会精确失效 `bound-sessions` 缓存；若恰好在失效完成前点击，工作台内 `settleWorkspaceSessionMemory` 仍会清理死记忆，且既有会话错误边界兜底。相比盲读本地存档，风险显著更低。
- **[内存镜像与异步存档水合时序]**：镜像仅作为同步加速提示；若水合尚未完成，解析器自然回退到既有 `novelHref` + 首帧门流程，不会出错或阻塞导航。
- **[保留 observer 的内存开销]**：仅当前选中行保留一个 observer，切章或卸载即断开，长书 80+ 行也不会产生多份监听。

## Migration Plan

纯前端行为修复，无数据迁移。实施顺序：先补导航解析纯函数与单元测试 → 接入标签导航与会话记忆镜像 → 收敛横幅挂起与跨书次要查询 → 加固 `ChapterRow` 摘出自愈 → 补齐 e2e 并跑全量 typecheck / e2e 验证。

## Open Questions

（无）
