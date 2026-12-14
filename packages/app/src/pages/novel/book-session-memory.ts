import { createSignal } from "solid-js"
import type { QueryClient } from "@tanstack/solid-query"
import { novelHref } from "@/context/tab-route"
import {
  findNovelSessionNode,
  flattenNovelSessionOptions,
  novelKeys,
  resolveAutoAdoptTarget,
  type NovelSessionOption,
} from "@/context/novel-queries"
import { decode64 } from "@/utils/base64"

export type BookSessionScope = {
  server: string
  directory: string
}

export type BookTabTarget = {
  server: string
  /** base64 编码的目录段（与 NovelTab.dir 一致） */
  dir: string
  novelID: string
}

// 键与 tabKey 同形（目录用解码后路径，与 novel-queries 缓存键一致），避免跨服务/跨目录串书。
const rememberedSessions = new Map<string, string>()
// 记忆变更版本号：供标签 href 等同步派生逻辑在记忆更新（含桌面端异步水合）时即时重算
const [memoryVersion, setMemoryVersion] = createSignal(0)

export function bookSessionMemoryVersion(): number {
  return memoryVersion()
}

function memoryKey(scope: BookSessionScope, novelID: string): string {
  return `novel:${scope.server}\n${scope.directory}/${novelID}`
}

/** 从工作台按书存档水合会话记忆；运行期内已更新的条目优先，不被旧存档覆盖。 */
export function hydrateBookSessionMemory(
  scope: BookSessionScope,
  saved: Record<string, { sessionId?: string }>,
): void {
  let changed = false
  for (const [novelID, state] of Object.entries(saved)) {
    if (!state?.sessionId) continue
    const key = memoryKey(scope, novelID)
    if (!rememberedSessions.has(key)) {
      rememberedSessions.set(key, state.sessionId)
      changed = true
    }
  }
  if (changed) setMemoryVersion((v) => v + 1)
}

/** 工作台路由会话段变化时同步记忆，供标签导航同步读取（兼容桌面端异步 IPC 存档）。 */
export function rememberBookSession(tab: BookTabTarget, sessionID: string): void {
  const directory = decode64(tab.dir)
  if (!directory) return
  const key = memoryKey({ server: tab.server, directory }, tab.novelID)
  if (rememberedSessions.get(key) === sessionID) return
  rememberedSessions.set(key, sessionID)
  setMemoryVersion((v) => v + 1)
}

export function recallBookSession(tab: BookTabTarget): string | undefined {
  const directory = decode64(tab.dir)
  if (!directory) return undefined
  return rememberedSessions.get(memoryKey({ server: tab.server, directory }, tab.novelID))
}

/** 仅供测试清理模块级状态。 */
export function clearBookSessionMemory(): void {
  if (rememberedSessions.size === 0) return
  rememberedSessions.clear()
  setMemoryVersion((v) => v + 1)
}

/**
 * 解析标签直达的会话目标（纯函数）：
 * - 运行期绑定会话缓存存在且非空：优先直达记忆会话（含子代理），否则回落最近活跃主会话；
 * - 缓存缺失或为空：返回 null，由工作台首帧门完成回跳决策或停留阅读视图。
 */
export function resolveBookTabTarget(
  cachedSessions: readonly NovelSessionOption[] | undefined,
  rememberedSessionID: string | undefined,
): string | null {
  if (!cachedSessions || cachedSessions.length === 0) return null
  if (rememberedSessionID && findNovelSessionNode(cachedSessions, rememberedSessionID)) {
    return rememberedSessionID
  }
  return resolveAutoAdoptTarget({
    sessions: cachedSessions,
    allSessions: flattenNovelSessionOptions(cachedSessions),
    rememberedSessionID,
  })
}

export function resolveBookTabHref(
  tab: Pick<BookTabTarget, "dir" | "novelID">,
  cachedSessions: readonly NovelSessionOption[] | undefined,
  rememberedSessionID: string | undefined,
): string {
  const target = resolveBookTabTarget(cachedSessions, rememberedSessionID)
  return target ? `${novelHref(tab)}/session/${target}` : novelHref(tab)
}

let workspaceQueryClient: QueryClient | undefined

/**
 * QueryProvider 挂载时注册当前工作台 QueryClient（参照 setNavigate 桥接模式：
 * TabsProvider 位于 QueryClientProvider 外层，无法直接 useQueryClient）。
 */
export function registerWorkspaceQueryClient(client: QueryClient): () => void {
  workspaceQueryClient = client
  return () => {
    if (workspaceQueryClient === client) workspaceQueryClient = undefined
  }
}

/** 读取目标书在当前运行期的绑定会话缓存（无缓存或目录非法时返回 undefined）。 */
export function readBookBoundSessions(tab: BookTabTarget): NovelSessionOption[] | undefined {
  const directory = decode64(tab.dir)
  if (!directory || !workspaceQueryClient) return undefined
  return workspaceQueryClient.getQueryData<NovelSessionOption[]>(novelKeys["bound-sessions"](directory, tab.novelID))
}

/** 供 tabs 导航在触发瞬间实时解析目标书直达地址。 */
export function resolveBookTabNavigation(tab: BookTabTarget): string {
  return resolveBookTabHref(tab, readBookBoundSessions(tab), recallBookSession(tab))
}

/**
 * 订阅目标书绑定会话的 QueryCache 快照（不创建 QueryObserver）。
 * 注意：不能用同 key + 占位 queryFn 的 createQuery(enabled: false) 订阅——
 * TanStack Query 同一 queryKey 共享一个 Query 实例，后挂载 observer 的 setOptions
 * 会覆盖共享 Query.options.queryFn，真实请求重试时会误执行占位函数并写入假空列表。
 */
export function subscribeBookBoundSessions(
  queryClient: QueryClient,
  tab: BookTabTarget,
  listener: (sessions: NovelSessionOption[] | undefined) => void,
): () => void {
  const directory = decode64(tab.dir)
  if (!directory) {
    listener(undefined)
    return () => {}
  }
  const key = novelKeys["bound-sessions"](directory, tab.novelID)
  listener(queryClient.getQueryData<NovelSessionOption[]>(key))
  return queryClient.getQueryCache().subscribe((event) => {
    const qk = event.query.queryKey
    if (qk[0] === "novel" && qk[1] === "bound-sessions" && qk[2] === directory && qk[3] === tab.novelID) {
      listener(queryClient.getQueryData<NovelSessionOption[]>(key))
    }
  })
}
