# Tasks

## 1. 标签直达目标书会话地址

- [x] 1.1 新增 `book-session-memory.ts`：按 `server + dir + novelID` 维护会话记忆内存镜像（含水合与读取），实现纯函数 `resolveBookTabHref`（缓存有效记忆直达 / 回落最近活跃主会话 / 无缓存或空列表回退 `novelHref`）
- [x] 1.2 在 `app.tsx` 的 `QueryProvider` 中注册/清理 `QueryClient` 访问器；在 `tabs.tsx` 的 `navigateTab` 中接入 `resolveBookTabHref`（覆盖点击、数字快捷键、关闭落相邻书、重开已关闭标签、返回最近书）；在 `titlebar-tab-strip.tsx` 中通过 `subscribeBookBoundSessions` 直订阅 `QueryCache` 并监听记忆版本号，使标签 `href` 响应式使用同一解析结果（不覆盖共享 `Query.options.queryFn`）
- [x] 1.3 在 `workspace-frame.tsx` 中水合并同步当前书的 `sessionId` 到内存镜像
- [x] 1.4 补充单元测试：记忆命中直达、记忆失效回落最近主会话（含子代理命中）、无缓存回退基础地址、空绑定回退基础地址、跨目录/跨服务隔离

## 2. 阻断次要查询冒泡与跨书污染

- [x] 2.1 `UpgradeBanner`、`BatchRecoveryBanner`、`NovelSessionSwitcher` 与 `novelActivity` 增加 `isPending` 读取守卫，横幅与切换器以局部 `<Suspense fallback={null}>` 截断，冷查询与迟到返回不冒泡全局 `<Suspense>`
- [x] 2.2 `workspace-frame.tsx` 中 `outlineQuery` / `worldQuery` / `charactersQuery` 的 `enabled` 改为校验当前详情归属（`data.novel?.id === novelID()`），消除切书瞬间对旧书误发请求

## 3. 选中行定位迟到摘插自愈

- [x] 3.1 调整 `ChapterRow` 定位 effect：视口就位确认后停止逐帧调度但保留 `MutationObserver`，摘出再插回且偏移丢失时重新最小距离定位；用户手动滚动不拉回；卸载/切章/不可见/超时仍彻底清理

## 4. 回归测试与质量门

- [x] 4.1 扩展 `book-open-transition.spec.ts`：带网络延迟下 A→B→A 标签往返切换一次定址到记忆会话地址、无无会话中间地址、无二次回跳、左侧最终定位到记忆章节；无会话书 C 在次要查询迟到后视口不归零
- [x] 4.2 扩展 `chapter-sidebar-focus.spec.ts`（或浏览器测试）：选中行首次定位完成后发生上层摘出再插回（`scrollTop` 被清零），列表仍恢复定位到选中行；手动滚动后无摘出不拉回
- [x] 4.3 运行 `bun typecheck`、`bun run typecheck:e2e`、相关单元/浏览器测试、Playwright e2e（含多 worker 无重试压测）与 oxlint，全部通过

## Implementation Commits

- `0fa10ef56d` `fix(app): 标签切书直达目标会话并阻断次要查询冒泡清零侧栏`

## Workflow follow-up

- [x] 收集实现提交写入 `## Implementation Commits`（commit 带 `OpenSpec-Change: chapter-tab-switch-focus`），运行 `openspec validate chapter-tab-switch-focus --strict` 并同步 `titlebar-tabs` 与 `novel-workspace-layout` 主规格。
- 验证记录：`packages/app` 全量 `./src` 单测 1089/1089 通过（Bun 1.3.14，与 CI 一致）、`./test-browser` 47/47 通过；`bun typecheck` 与 `bun run typecheck:e2e` 零错误；`book-open-transition.spec.ts` 8/8 与 `chapter-sidebar-focus.spec.ts` 16/16 通过；关联 7 个 novel e2e 规格在 `CI=true --retries=0 --workers=4` 下 40/41 通过（唯一失败 `session-switcher-subagent.spec.ts:235` 的 `SSE transport has no active connection` 在未改动 `main` 基线同样复现，系 `127.0.0.1:4096` 与本机 `localhost:4096` origin 不匹配的既有环境问题）；根目录 oxlint 0 error 且本次改动无新增 warning。
- [ ] 归档变更并以 ff-only 合并至 `main`，推送后确认 GitHub Actions 全部通过，清理功能分支并同步 `D:\AI\Codes\openNovel`。
