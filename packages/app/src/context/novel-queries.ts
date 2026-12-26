import { createQuery, keepPreviousData, useMutation, useQueryClient } from "@tanstack/solid-query"
import { type Accessor, createMemo } from "solid-js"
import { OpenNovel } from "@opennovel-ai/client"
import type { Session, SessionV2Info } from "@opennovel-ai/sdk/v2/client"
import { useSDK } from "./sdk"
import { useServerSDK, type ServerSDK } from "./server-sdk"
import type {
  AnnotationExecutionSnapshot,
  CharacterProfile,
  ExportFormat,
  MemoryFactStatus,
  NovelImportEncoding,
  ReviewInboxSource,
  SettingImageOwnerType,
} from "@opennovel-ai/schema/novel"
import { authTokenFromCredentials } from "@/utils/server"
import { isNovelNotFoundError } from "@/utils/server-errors"
import { adaptInfo } from "@/utils/v2-adapter"

// ---- Internal client helper ----

/** Shared client factory so out-of-workspace consumers (titlebar novel tabs)
 * can reach the novel API through a ServerCtx instead of the workspace scope. */
export function novelClientFor(sdk: ServerSDK) {
  const auth = sdk.server.http.password
    ? {
        Authorization: `Basic ${authTokenFromCredentials({
          username: sdk.server.http.username,
          password: sdk.server.http.password,
        })}`,
      }
    : undefined
  return OpenNovel.make({
    baseUrl: sdk.url,
    headers: auth,
  })
}

export function useNovelClient() {
  const serverSDK = useServerSDK()
  return createMemo(() => novelClientFor(serverSDK()))
}

// ---- Session binding types & helpers ----

/** 书籍与会话的绑定关系（server.novel/session-bindings 返回项） */
export type NovelSessionBinding = {
  sessionID: string
  novelID: string
  novelTitle: string
}

/** 书内会话切换器的会话节点（主会话与任意层级子代理同形，children 递归收纳） */
export type NovelChildSessionOption = {
  sessionID: string
  title: string
  updatedAt: number
  children: NovelChildSessionOption[]
}

/** 书内会话切换器的列表项（标题取自会话本身，用户可在会话内改名） */
export type NovelSessionOption = {
  sessionID: string
  title: string
  /** 会话最近活跃时间（session.time.updated），供自动回跳选最近会话用 */
  updatedAt: number
  /** 子代理会话（parentID 指向主会话，任意层级），切换器中默认折叠收纳 */
  children: NovelChildSessionOption[]
}

/** 会话树递归拍平（主会话 + 全部层级后代，深度优先、保持列表顺序），供触发器标签、回跳记忆与活动判定共用。 */
export function flattenNovelSessionOptions(options: readonly NovelSessionOption[]): NovelChildSessionOption[] {
  const nodes: NovelChildSessionOption[] = []
  const visit = (node: NovelChildSessionOption) => {
    nodes.push(node)
    for (const child of node.children) visit(child)
  }
  for (const option of options) visit(option)
  return nodes
}

/** 在绑定会话树中定位指定会话节点（含主会话与任意层级子代理），未命中返回 undefined。 */
export function findNovelSessionNode(
  options: readonly NovelSessionOption[],
  sessionID: string,
): NovelSessionOption | NovelChildSessionOption | undefined {
  for (const option of options) {
    if (option.sessionID === sessionID) return option
    const hit = findNovelSessionNode(option.children, sessionID)
    if (hit) return hit
  }
  return undefined
}

/**
 * 未选中会话时的自动回跳目标（subagent-session-binding D5）：记忆会话在含后代的完整
 * 集合内查找，命中（任意层级，含子代理）即恢复；未命中回落到最近活跃（time.updated
 * 最大）的主会话（子代理是只读产物线，不作为回落落点）；零主会话返回 null（保持懒创建空态）。
 */
export function resolveAutoAdoptTarget(input: {
  sessions: readonly { sessionID: string; updatedAt: number }[]
  /** 含后代的全集合（记忆查找范围）；缺省时记忆仅在主会话集合内查找 */
  allSessions?: readonly { sessionID: string; updatedAt: number }[]
  rememberedSessionID: string | undefined
}): string | null {
  if (input.sessions.length === 0) return null
  const remembered = input.rememberedSessionID
  const memoryScope = input.allSessions ?? input.sessions
  if (remembered && memoryScope.some((item) => item.sessionID === remembered)) return remembered
  return input.sessions.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).sessionID
}

/**
 * 归属会话集合刷新后仍需保留的会话记忆（spec「删除当前打开会话的面板定位」）：记忆指向
 * 的会话已不在集合（含后代的完整树）中时清除；集合仍在刷新时保持原值，避免把刚新建、
 * 尚未进入列表的会话误清。回跳规则本身也会回落到有效会话，清记忆是为了不把死引用
 * 长期留在按书存档里。
 */
export function settleRememberedSession(input: {
  rememberedSessionID: string | undefined
  sessions: readonly NovelSessionOption[]
  fetching: boolean
}): string | undefined {
  if (!input.rememberedSessionID || input.fetching) return input.rememberedSessionID
  return findNovelSessionNode(input.sessions, input.rememberedSessionID) ? input.rememberedSessionID : undefined
}

/**
 * 书内会话列表组合（subagent-session-binding D4）：主会话 = 该书绑定行 ∩ 会话列表 ∩
 * 未归档 ∩ 无父会话，按绑定顺序排列（首个即主线写作流 findBoundNovelSession 指向的会话）；
 * 随后从每个主会话出发按 parentID 广度挂接全部未归档后代（任意层级），后代不要求自身
 * 绑定行；祖先行链无法到达任一棵树根的会话（父缺失/父归档/父未入树）不展示；
 * 子节点保持会话列表顺序。与 findBoundNovelSession 相同的查询模式，差异仅在返回列表而非第一个。
 */
export function boundNovelSessions(input: {
  novelID: string
  bindings: readonly NovelSessionBinding[]
  sessions: readonly Session[]
}): NovelSessionOption[] {
  const byId = new Map(input.sessions.map((session) => [session.id, session]))
  const seen = new Set<string>()
  const options: NovelSessionOption[] = []
  for (const binding of input.bindings) {
    if (binding.novelID !== input.novelID) continue
    if (seen.has(binding.sessionID)) continue
    const session = byId.get(binding.sessionID)
    if (!session || session.time.archived) continue
    if (session.parentID) continue
    seen.add(binding.sessionID)
    options.push({ sessionID: session.id, title: session.title, updatedAt: session.time.updated, children: [] })
  }

  const childrenByParent = new Map<string, Session[]>()
  for (const session of input.sessions) {
    if (!session.parentID || session.time.archived) continue
    const siblings = childrenByParent.get(session.parentID)
    if (siblings) siblings.push(session)
    else childrenByParent.set(session.parentID, [session])
  }
  // BFS 挂接未归档后代；visited 防护异常环状 parent 数据与跨路径重复挂接
  const seenDescendants = new Set<string>()
  const queue: Array<NovelSessionOption | NovelChildSessionOption> = [...options]
  while (queue.length > 0) {
    const parent = queue.shift()!
    for (const session of childrenByParent.get(parent.sessionID) ?? []) {
      if (seenDescendants.has(session.id)) continue
      seenDescendants.add(session.id)
      const child: NovelChildSessionOption = {
        sessionID: session.id,
        title: session.title,
        updatedAt: session.time.updated,
        children: [],
      }
      parent.children.push(child)
      queue.push(child)
    }
  }
  return options
}
// ---- Query keys ----

export const novelKeys = {
  all: ["novel"] as const,
  list: (directory: string) => ["novel", "list", directory] as const,
  detail: (directory: string, novelID: string) => ["novel", "detail", directory, novelID] as const,
  volumes: (directory: string, novelID: string) => ["novel", "volumes", directory, novelID] as const,
  chapters: (directory: string, novelID: string) => ["novel", "chapters", directory, novelID] as const,
  chapter: (directory: string, novelID: string, chapterID: string) =>
    ["novel", "chapter", directory, novelID, chapterID] as const,
  "chapter-versions": (directory: string, novelID: string, chapterID: string) =>
    ["novel", "chapter-versions", directory, novelID, chapterID] as const,
  "chapter-reviews": (directory: string, novelID: string, chapterID: string) =>
    ["novel", "chapter-reviews", directory, novelID, chapterID] as const,
  characters: (directory: string, novelID: string) => ["novel", "characters", directory, novelID] as const,
  "plot-threads": (directory: string, novelID: string) => ["novel", "plot-threads", directory, novelID] as const,
  foreshadowing: (directory: string, novelID: string) => ["novel", "foreshadowing", directory, novelID] as const,
  "world-entries": (directory: string, novelID: string) => ["novel", "world-entries", directory, novelID] as const,
  outline: (directory: string, novelID: string) => ["novel", "outline", directory, novelID] as const,
  tension: (directory: string, novelID: string) => ["novel", "tension", directory, novelID] as const,
  "ai-artifacts": (directory: string, novelID: string) => ["novel", "ai-artifacts", directory, novelID] as const,
  relationships: (directory: string, novelID: string) => ["novel", "relationships", directory, novelID] as const,
  "character-states": (directory: string, novelID: string, characterID: string) =>
    ["novel", "character-states", directory, novelID, characterID] as const,
  "all-character-states": (directory: string, novelID: string) =>
    ["novel", "all-character-states", directory, novelID] as const,
  "style-guide": (directory: string, novelID: string) => ["novel", "style-guide", directory, novelID] as const,
  soul: (directory: string, novelID: string) => ["novel", "soul", directory, novelID] as const,
  search: (directory: string, novelID: string, q: string) => ["novel", "search", directory, novelID, q] as const,
  "for-session": (directory: string, sessionID: string) => ["novel", "for-session", directory, sessionID] as const,
  mode: (directory: string) => ["novel", "mode", directory] as const,
  structure: (directory: string, novelID: string) => ["novel", "structure", directory, novelID] as const,
  arcs: (directory: string, novelID: string) => ["novel", "arcs", directory, novelID] as const,
  "arc-beats": (directory: string, novelID: string, arcID: string) =>
    ["novel", "arc-beats", directory, novelID, arcID] as const,
  "volume-reviews": (directory: string, novelID: string, volumeID: string) =>
    ["novel", "volume-reviews", directory, novelID, volumeID] as const,
  "editorial-reports": (directory: string, novelID: string) =>
    ["novel", "editorial-reports", directory, novelID] as const,
  annotations: (directory: string, novelID: string, targetType: string, targetId: string) =>
    ["novel", "annotations", directory, novelID, targetType, targetId] as const,
  "canvas-layout": (directory: string, novelID: string) =>
    ["novel", "canvas-layout", directory, novelID] as const,
  "bound-sessions": (directory: string, novelID: string) =>
    ["novel", "bound-sessions", directory, novelID] as const,
  "annotation-rounds": (directory: string, novelID: string, targetType: string, targetId: string) =>
    ["novel", "annotation-rounds", directory, novelID, targetType, targetId] as const,
  "upgrade-status": (directory: string, novelID: string) =>
    ["novel", "upgrade-status", directory, novelID] as const,
  "upgrade-progress": (directory: string, novelID: string) =>
    ["novel", "upgrade-progress", directory, novelID] as const,
  "writing-batch": (directory: string, novelID: string) =>
    ["novel", "writing-batch", directory, novelID] as const,
  "review-inbox-counts": (directory: string, novelID: string) =>
    ["novel", "review-inbox-counts", directory, novelID] as const,
  "review-inbox-items": (directory: string, novelID: string, source: string, limit: number, showProcessed: boolean) =>
    ["novel", "review-inbox-items", directory, novelID, source, limit, showProcessed] as const,
  "cleanup-proposal-counts": (directory: string, novelID: string) =>
    ["novel", "cleanup-proposal-counts", directory, novelID] as const,
  "cleanup-proposal-items": (directory: string, novelID: string, status: string) =>
    ["novel", "cleanup-proposal-items", directory, novelID, status] as const,
  "pending-summary": (directory: string) => ["novel", "pending-summary", directory] as const,
  "memory-fact-counts": (directory: string, novelID: string) =>
    ["novel", "memory-fact-counts", directory, novelID] as const,
  "memory-fact-items": (directory: string, novelID: string, filter: string, limit: number) =>
    ["novel", "memory-fact-items", directory, novelID, filter, limit] as const,
  "memory-maintenance": (directory: string, novelID: string) =>
    ["novel", "memory-maintenance", directory, novelID] as const,
  "setting-images": (directory: string, novelID: string, ownerType: string, ownerID: string) =>
    ["novel", "setting-images", directory, novelID, ownerType, ownerID] as const,
  "setting-image-content": (directory: string, novelID: string, imageID: string) =>
    ["novel", "setting-image-content", directory, novelID, imageID] as const,
  techniques: (directory: string, library: string = "all") => ["novel", "techniques", directory, library] as const,
  technique: (directory: string, techniqueID: string) => ["novel", "technique", directory, techniqueID] as const,
  "technique-injection": (directory: string) => ["novel", "technique-injection", directory] as const,
}

/**
 * 读取类小说查询的缓存保留时长（book-open-transition D6）：离开工作台后缓存保留 30 分钟，
 * 数分钟内重开书籍直接复用缓存数据、首帧直出。不改变 staleTime（挂载仍会后台刷新）。
 * 实时类查询（bound-sessions / sync-status）不应用本常量，保持默认 gcTime 与既有重拉语义。
 */
export const NOVEL_READ_QUERY_GC_TIME = 30 * 60_000

// ---- createQuery hooks (13) ----

export function useNovels(directory: Accessor<string>) {
  const client = useNovelClient()
  return createQuery(() => ({
    queryKey: novelKeys.list(directory()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client()["server.novel"].list({ location: { directory: directory() } }),
    enabled: !!directory(),
  }))
}

/**
 * novel 读查询统一把 NotFound 归一为 null；调用方把 null 当作失效引用/无绑定空态。
 * 放成纯函数让两类查询共享同一错误分支，也便于不用全局模块 mock 直接覆盖三类结果。
 */
export async function novelNotFoundAsNull<T>(fetch: () => Promise<T>) {
  try {
    return await fetch()
  } catch (cause) {
    if (isNovelNotFoundError(cause)) return null
    throw cause
  }
}

export function useNovelDetail(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.detail(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // 指向已删除小说的持久化引用（stale-novel-recovery）：NotFound 归一为 null 成功态，
    // 调用方按空态展示并自愈引用；其余错误照常抛出保留重试与错误提示语义。
    queryFn: () =>
      novelNotFoundAsNull(() =>
        client()["server.novel"].detail({ novelID: novelID(), location: { directory: sdk().directory } }),
      ),
    enabled: !!novelID(),
  }))
}

export function useVolumes(novelID: Accessor<string>, enabled?: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.volumes(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // solid-query 默认关闭 structuralSharing 且不 reconcile；按 id 复用未变卷引用，避免侧栏 <For> 整树重建
    reconcile: "id",
    queryFn: () => client()["server.novel"].volumes({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID() && (enabled ? enabled() : true),
  }))
}

export function useChapters(novelID: Accessor<string>, enabled?: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.chapters(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // 后台轮询/SSE 刷新返回新 JSON 时按 id 复用既有章节代理，仅更新变化字段，保持行 DOM 与视口稳定
    reconcile: "id",
    queryFn: () => client()["server.novel"].chapters({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID() && (enabled ? enabled() : true),
  }))
}

export function useChapterDetail(novelID: Accessor<string>, chapterID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.chapter(sdk().directory, novelID(), chapterID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // 切章保留上一章内容渲染（isPlaceholderData），数据到达后静默替换；
    // 否则 key 变化瞬间 data 为 undefined、编辑/阅读视图整体卸载，深色背景裸露成全屏黑闪
    placeholderData: keepPreviousData,
    queryFn: () =>
      client()["server.novel"].chapter({
        novelID: novelID(),
        chapterID: chapterID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && !!chapterID(),
  }))
}

export function useChapterVersions(novelID: Accessor<string>, chapterID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["chapter-versions"](sdk().directory, novelID(), chapterID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // keepPreviousData：key 随切章变化时保留旧数据，避免 isLoading 翻真导致 solid-query 内部
    // resource 挂起——阅读/写作区挂在布局层 Suspense 下，任何挂起都会整树摘插（全屏黑闪）
    placeholderData: keepPreviousData,
    queryFn: () =>
      client()["server.novel"]["chapter-versions"]({
        novelID: novelID(),
        chapterID: chapterID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && !!chapterID(),
  }))
}

export function useChapterReviews(novelID: Accessor<string>, chapterID: Accessor<string>, enabled?: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["chapter-reviews"](sdk().directory, novelID(), chapterID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // keepPreviousData：同 useChapterVersions，防切章 key 变化时挂起冒泡布局层 Suspense 整树摘插
    placeholderData: keepPreviousData,
    queryFn: () =>
      client()["server.novel"]["chapter-reviews"]({
        novelID: novelID(),
        chapterID: chapterID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && !!chapterID() && (enabled ? enabled() : true),
  }))
}

export function useCharacters(novelID: Accessor<string>, enabled?: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.characters(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].characters({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID() && (enabled ? enabled() : true),
  }))
}

export function usePlotThreads(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["plot-threads"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["plot-threads"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

export function useForeshadowing(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.foreshadowing(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].foreshadowing({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useWorldEntries(novelID: Accessor<string>, enabled?: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["world-entries"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["world-entries"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && (enabled ? enabled() : true),
  }))
}

export function useOutline(novelID: Accessor<string>, enabled?: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.outline(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client()["server.novel"].outline({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID() && (enabled ? enabled() : true),
  }))
}

export function useUpdateOutline() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      section: "master" | "volume" | "chapter"
      id?: string
      markdown: string
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-outline"]({
        novelID: input.novelID,
        location: { directory: dir },
        section: input.section,
        id: input.id,
        markdown: input.markdown,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.outline(dir, variables.novelID) })
    },
  }))
}

export function useTension(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.tension(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client()["server.novel"].tension({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useAiArtifacts(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["ai-artifacts"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["ai-artifacts"]({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}
export function useNovelForSession(sessionID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["for-session"](sdk().directory, sessionID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // 绑定指向已删除小说按无绑定处理（stale-novel-recovery）：NotFound 归一为 null，不呈现为错误
    queryFn: () =>
      novelNotFoundAsNull(() =>
        client()["server.novel"]["for-session"]({
          sessionID: sessionID(),
          location: { directory: sdk().directory },
        }),
      ),
    enabled: !!sessionID(),
  }))
}

// 1000 只是传输批次；不滤 roots，未绑定后代也必须进入同一份完整快照。
const DIRECTORY_SESSION_PAGE_LIMIT = 1000

/** 完整读取固定目录的未归档会话；任何分页异常都使整次读取失败，不暴露部分数组。 */
export async function loadDirectorySessions(input: {
  list: (
    query: {
      directory?: string
      limit?: number
      order?: "desc"
      archived?: false
      cursor?: string
    },
    options: { signal?: AbortSignal },
  ) => Promise<{
    data?: {
      data?: SessionV2Info[]
      cursor?: { next?: string | null }
    }
  }>
  directory: string
  signal?: AbortSignal
}): Promise<SessionV2Info[]> {
  const sessions: SessionV2Info[] = []
  const seenSessions = new Set<string>()
  const usedCursors = new Set<string>()
  let cursor: string | undefined

  for (;;) {
    input.signal?.throwIfAborted()
    const response = await input.list(
      cursor === undefined
        ? {
            directory: input.directory,
            limit: DIRECTORY_SESSION_PAGE_LIMIT,
            order: "desc",
            archived: false,
          }
        : { cursor },
      { signal: input.signal },
    )
    input.signal?.throwIfAborted()

    const page = response.data
    if (!page || !Array.isArray(page.data) || !page.cursor || typeof page.cursor !== "object") {
      throw new Error("Invalid session page envelope")
    }
    const next = page.cursor.next ?? undefined
    if (next !== undefined && (typeof next !== "string" || next.length === 0 || usedCursors.has(next))) {
      throw new Error("Invalid session cursor: empty, repeated, or cyclic next")
    }
    if (next === undefined) {
      if (page.data.length > 0) throw new Error("Invalid session cursor: missing next")
      return sessions
    }

    for (const session of page.data) {
      if (seenSessions.has(session.id)) continue
      seenSessions.add(session.id)
      sessions.push(session)
    }
    if (page.data.length < DIRECTORY_SESSION_PAGE_LIMIT) return sessions
    usedCursors.add(next)
    cursor = next
  }
}

/**
 * 书内会话列表空守卫：桌面端 server 启动窗口期内，session-bindings 与 session.list
 * 可能已可访问但内部初始化滞后，首拉组合结果为空是"结果不确定"而非"真零绑定"。
 * 当组合为空但 bindings 中存在该书记录时，按 delayMs 间隔重拉，直至结果非空或
 * 总拉取次数达到 maxAttempts；真零绑定（无该书记录）立即返回空。
 */
export async function loadBoundSessionsWithEmptyGuard(input: {
  novelID: string
  maxAttempts: number
  delayMs: number
  signal?: AbortSignal
  fetchOnce: (
    signal?: AbortSignal,
  ) => Promise<{ options: NovelSessionOption[]; bindings: readonly NovelSessionBinding[] }>
}): Promise<NovelSessionOption[]> {
  for (let attempt = 1; ; attempt++) {
    input.signal?.throwIfAborted()
    const { options, bindings } = await input.fetchOnce(input.signal)
    input.signal?.throwIfAborted()
    const uncertain = options.length === 0 && bindings.some((b) => b.novelID === input.novelID)
    if (!uncertain || attempt >= input.maxAttempts) return options
    await new Promise<void>((resolve, reject) => {
      const signal = input.signal
      if (!signal) {
        setTimeout(resolve, input.delayMs)
        return
      }
      const onDone = () => {
        signal.removeEventListener("abort", onAbort)
        resolve()
      }
      const onAbort = () => {
        clearTimeout(timer)
        signal.removeEventListener("abort", onAbort)
        reject(signal.reason)
      }
      const timer = setTimeout(onDone, input.delayMs)
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }
}

/** 拉取一次完整的书内会话查询；绑定与分页响应都必须真实成功。 */
export async function fetchBoundNovelSessions(input: {
  novelID: string
  directory: string
  listBindings: () => Promise<unknown>
  list: Parameters<typeof loadDirectorySessions>[0]["list"]
  signal?: AbortSignal
}): Promise<NovelSessionOption[]> {
  return loadBoundSessionsWithEmptyGuard({
    novelID: input.novelID,
    maxAttempts: 4,
    delayMs: 1000,
    signal: input.signal,
    fetchOnce: async (signal) => {
      const [bindingResponse, sessions] = await Promise.all([
        input.listBindings(),
        loadDirectorySessions({ list: input.list, directory: input.directory, signal }),
      ])
      if (!Array.isArray(bindingResponse)) throw new Error("Invalid session bindings response")
      const bindings = bindingResponse as readonly NovelSessionBinding[]
      return {
        options: boundNovelSessions({
          novelID: input.novelID,
          bindings,
          sessions: sessions.map(adaptInfo),
        }),
        bindings,
      }
    },
  })
}

/** 书内会话列表：绑定关系 × 会话列表取交集并过滤已归档（组合逻辑见 boundNovelSessions，供切换器使用） */
export function useBoundNovelSessions(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => {
    // 选项求值内一次性读取：queryKey 与 queryFn 捕获的 book / dir 必须同源同瞬间。
    // 切书经过路由 transition 时，live accessor 在在途请求 await 之后可能读到回摆的旧值，
    // queryFn 若在 await 后重新读取，会把旧书会话列表写进新书缓存 key（book-open-transition）。
    const book = novelID()
    const dir = sdk().directory
    return {
      queryKey: novelKeys["bound-sessions"](dir, book),
      enabled: !!book,
      queryFn: async ({ signal }) => {
        const session = sdk().client.v2.session
        const novel = client()
        return fetchBoundNovelSessions({
          novelID: book,
          directory: dir,
          signal,
          listBindings: () => novel["server.novel"]["session-bindings"]({ location: { directory: dir } }),
          list: (query, options) => session.list(query, options),
        })
      },
      // staleTime 0 + refetchOnMount：重新打开书籍工作台总是 background refetch，
      // 不依赖用户强制刷新整窗（session-list-first-pull-stuck D3）
      staleTime: 0,
      refetchOnMount: true,
      // 打开书籍时服务端可能仍在启动窗口期，首拉失败以有限退避重试自愈，
      // 避免错误态滞留到用户发出首条消息才被 invalidate 救回
      retry: 2,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 4000),
    }
  })
}

export function useRelationships(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.relationships(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].relationships({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useCharacterStates(novelID: Accessor<string>, characterID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["character-states"](sdk().directory, novelID(), characterID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["character-states"]({
        novelID: novelID(),
        characterID: characterID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && !!characterID(),
  }))
}

export function useAllCharacterStates(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["all-character-states"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["all-character-states"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

export function useStyleGuide(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["style-guide"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["style-guide"]({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useSoul(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.soul(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].soul({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useNovelSearch(novelID: Accessor<string>, q: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.search(sdk().directory, novelID(), q()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].search({
        novelID: novelID(),
        q: q(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && q().trim().length > 0,
  }))
}

export function useUpgradeStatus(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["upgrade-status"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["upgrade-status"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

export function useUpgradeProgress(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["upgrade-progress"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["upgrade-progress"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
    // 活跃 run 存在时（total > 0）每 5 秒轮询；run 终态后停止。
    // pending 不再作为轮询信号：waiting_retry 章节 pending = 0 但 run 仍活跃。
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data) return false
      const hasActiveRun = data.total > 0
      return hasActiveRun ? 5000 : false
    },
  }))
}

/** 批量写作任务进度（agent-background-job-recovery D6）：interrupted 由服务端查询期派生。 */
export function useWritingBatch(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["writing-batch"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["writing-batch"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
    // running 批量的 interrupted 依赖会话活性：轮询保持横幅与会话状态对账
    refetchInterval: (query) => (query.state.data?.status === "running" ? 10_000 : false),
  }))
}

export function useCancelWritingBatch() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string }) =>
      client()["server.novel"]["writing-batch-cancel"]({
        novelID: input.novelID,
        location: { directory: sdk().directory },
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: novelKeys["writing-batch"](sdk().directory, variables.novelID) })
    },
  }))
}

// ---- createMutation hooks (5) ----

export function useCreateNovel() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      title: string
      genre: "玄幻" | "都市" | "仙侠" | "历史" | "科幻" | "悬疑" | "言情" | "游戏"
      synopsis: string
      contentNature?: "general" | "adult"
    }) => {
      const dir = sdk().directory
      return client()["server.novel"].create({
        location: { directory: dir },
        title: input.title,
        genre: input.genre,
        synopsis: input.synopsis,
        contentNature: input.contentNature,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: novelKeys.list(sdk().directory) })
    },
  }))
}

// ---- 书籍导入（book-import）----

export function useAnalyzeImport() {
  const client = useNovelClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      dataUrl: string
      filename: string
      cleanEnabled: boolean
      encoding?: NovelImportEncoding
      fallbackFixedLength?: boolean
    }) => {
      const dir = sdk().directory
      return client()["server.novel"].analyzeImport({ location: { directory: dir }, ...input })
    },
  }))
}

export function useApplyImport() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      previewToken: string
      title: string
      dataUrl: string
      filename: string
      cleanEnabled: boolean
      encoding?: NovelImportEncoding
      fallbackFixedLength?: boolean
    }) => {
      const dir = sdk().directory
      return client()["server.novel"].applyImport({ location: { directory: dir }, ...input })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: novelKeys.list(sdk().directory) })
    },
  }))
}

export function useUpdateChapterContent() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterID: string; content: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-content"]({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
        content: input.content,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys.chapters(dir, variables.novelID),
      })
      queryClient.invalidateQueries({
        queryKey: novelKeys.chapter(dir, variables.novelID, variables.chapterID),
      })
      queryClient.invalidateQueries({
        queryKey: novelKeys["chapter-versions"](dir, variables.novelID, variables.chapterID),
      })
    },
  }))
}

export function useRollbackChapter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"].rollback({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys.chapters(dir, variables.novelID),
      })
      queryClient.invalidateQueries({
        queryKey: novelKeys.chapter(dir, variables.novelID, variables.chapterID),
      })
      queryClient.invalidateQueries({
        queryKey: novelKeys["chapter-versions"](dir, variables.novelID, variables.chapterID),
      })
    },
  }))
}

export function useSubmitApproval() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterID: string; action: "approve" | "reject"; comment?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"].approval({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
        action: input.action,
        comment: input.comment,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys.chapters(dir, variables.novelID),
      })
      queryClient.invalidateQueries({
        queryKey: novelKeys.chapter(dir, variables.novelID, variables.chapterID),
      })
      queryClient.invalidateQueries({
        queryKey: novelKeys["chapter-reviews"](dir, variables.novelID, variables.chapterID),
      })
    },
  }))
}

// ─── Project mode（项目级，无 novelID 维度）───

/** 读取项目级写作模式与初始化模式。project-level，不依赖当前打开的 book。 */
export function useMode() {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.mode(sdk().directory),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client().novelModes.get({ location: { directory: sdk().directory } }),
    enabled: !!sdk().directory,
    staleTime: 30_000,
  }))
}

/** 更新项目级模式（PATCH 语义：只传需要改的字段）。切换后 invalidate mode query。 */
export function useSetMode() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      writing_mode?: "auto" | "review"
      setup_mode?: "interactive" | "auto"
    }) => {
      const dir = sdk().directory
      return client().novelModes.set({
        location: { directory: dir },
        writing_mode: input.writing_mode,
        setup_mode: input.setup_mode,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: novelKeys.mode(sdk().directory) })
    },
  }))
}

export function useBindSession() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; sessionID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"].bind({
        novelID: input.novelID,
        location: { directory: dir },
        sessionID: input.sessionID,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys["for-session"](dir, variables.sessionID),
      })
      // 同步刷新会话页侧边栏的书籍分组数据与书内会话切换器列表
      queryClient.invalidateQueries({ queryKey: ["sessions-novel-bindings"] })
      queryClient.invalidateQueries({ queryKey: ["novel", "bound-sessions"] })
    },
  }))
}

export function useCreateChapter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; title: string; volumeId?: string; order?: number }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-chapter"]({
        novelID: input.novelID,
        location: { directory: dir },
        title: input.title,
        volumeId: input.volumeId,
        order: input.order,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.chapters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.volumes(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeleteChapter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-chapter"]({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.chapters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.volumes(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.detail(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useExportNovel() {
  const client = useNovelClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; format: ExportFormat }) =>
      client()["server.novel"].export({
        novelID: input.novelID,
        location: { directory: sdk().directory },
        format: input.format,
      }),
  }))
}

export function useCreateVolume() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; title: string; summary?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-volume"]({
        novelID: input.novelID,
        location: { directory: dir },
        title: input.title,
        summary: input.summary,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.volumes(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.outline(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdateVolume() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; volumeID: string; title?: string; summary?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-volume"]({
        novelID: input.novelID,
        volumeID: input.volumeID,
        location: { directory: dir },
        title: input.title,
        summary: input.summary,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.volumes(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.outline(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeleteVolume() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; volumeID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-volume"]({
        novelID: input.novelID,
        volumeID: input.volumeID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.volumes(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.chapters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.outline(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useRestoreChapterVersion() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterID: string; version: number }) => {
      const dir = sdk().directory
      return client()["server.novel"]["restore-version"]({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
        version: input.version,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.chapter(dir, variables.novelID, variables.chapterID) })
      queryClient.invalidateQueries({
        queryKey: novelKeys["chapter-versions"](dir, variables.novelID, variables.chapterID),
      })
      queryClient.invalidateQueries({ queryKey: novelKeys.chapters(dir, variables.novelID) })
    },
  }))
}

export function useMoveChapter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      chapterID: string
      action: "up" | "down" | "to-volume"
      volumeId?: string
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["move-chapter"]({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
        action: input.action,
        volumeId: input.volumeId,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.chapters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdateChapter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterID: string; title?: string; status?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-chapter"]({
        novelID: input.novelID,
        chapterID: input.chapterID,
        location: { directory: dir },
        title: input.title,
        status: input.status,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.chapters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.chapter(dir, variables.novelID, variables.chapterID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useCreateRelationship() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; charAId: string; charBId: string; type: string; description?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-relationship"]({
        novelID: input.novelID,
        location: { directory: dir },
        charAId: input.charAId,
        charBId: input.charBId,
        type: input.type,
        description: input.description,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.relationships(dir, variables.novelID) })
    },
  }))
}

export function useUpdateRelationship() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; relationshipID: string; type?: string; description?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-relationship"]({
        novelID: input.novelID,
        relationshipID: input.relationshipID,
        location: { directory: dir },
        type: input.type,
        description: input.description,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.relationships(dir, variables.novelID) })
    },
  }))
}

export function useDeleteRelationship() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; relationshipID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-relationship"]({
        novelID: input.novelID,
        relationshipID: input.relationshipID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.relationships(dir, variables.novelID) })
    },
  }))
}

export function useCreateCharacterState() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      characterID: string
      chapterId: string
      place?: string
      mood?: string
      summary?: string
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-character-state"]({
        novelID: input.novelID,
        characterID: input.characterID,
        location: { directory: dir },
        chapterId: input.chapterId,
        place: input.place,
        mood: input.mood,
        summary: input.summary,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys["character-states"](dir, variables.novelID, variables.characterID),
      })
    },
  }))
}

export function useUpdateCharacterState() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      characterID: string
      stateID: string
      active?: number
      place?: string
      mood?: string
      summary?: string
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-character-state"]({
        novelID: input.novelID,
        stateID: input.stateID,
        location: { directory: dir },
        active: input.active,
        place: input.place,
        mood: input.mood,
        summary: input.summary,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys["character-states"](dir, variables.novelID, variables.characterID),
      })
    },
  }))
}

export function useDeleteCharacterState() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; characterID: string; stateID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-character-state"]({
        novelID: input.novelID,
        stateID: input.stateID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys["character-states"](dir, variables.novelID, variables.characterID),
      })
    },
  }))
}

export function useUpdateStyleGuide() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      tone?: string
      pov?: string
      tense?: string
      rules?: Record<string, string>
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-style-guide"]({
        novelID: input.novelID,
        location: { directory: dir },
        tone: input.tone,
        pov: input.pov,
        tense: input.tense,
        rules: input.rules,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["style-guide"](dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.detail(dir, variables.novelID) })
    },
  }))
}

export function useUpdateSoul() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; content: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-soul"]({
        novelID: input.novelID,
        location: { directory: dir },
        content: input.content,
      })
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: novelKeys.soul(sdk().directory, variables.novelID) })
    },
  }))
}

export function useUpdateNovel() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      title?: string
      synopsis?: string
      genre?: "玄幻" | "都市" | "仙侠" | "历史" | "科幻" | "悬疑" | "言情" | "游戏"
      contentNature?: "general" | "adult"
    }) => {
      const dir = sdk().directory
      return client()["server.novel"].update({
        novelID: input.novelID,
        location: { directory: dir },
        title: input.title,
        synopsis: input.synopsis,
        genre: input.genre,
        contentNature: input.contentNature,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.list(dir) })
      queryClient.invalidateQueries({ queryKey: novelKeys.detail(dir, variables.novelID) })
    },
  }))
}

export function useDeleteNovel() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; directory: string }) =>
      client()["server.novel"].delete({
        novelID: input.novelID,
        location: { directory: input.directory },
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: novelKeys.list(variables.directory) })
    },
  }))
}

export function useCreateCharacter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; name: string; role?: string; description?: string; profile?: CharacterProfile }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-character"]({
        novelID: input.novelID,
        location: { directory: dir },
        name: input.name,
        role: input.role,
        description: input.description,
        profile: input.profile,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.characters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdateCharacter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      characterID: string
      name?: string
      role?: string
      description?: string
      status?: string
      profile?: CharacterProfile
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-character"]({
        novelID: input.novelID,
        characterID: input.characterID,
        location: { directory: dir },
        name: input.name,
        role: input.role,
        description: input.description,
        status: input.status,
        profile: input.profile,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.characters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeleteCharacter() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; characterID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-character"]({
        novelID: input.novelID,
        characterID: input.characterID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.characters(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useCreateTensionPoint() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; chapterNumber: number; level: number }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-tension"]({
        novelID: input.novelID,
        location: { directory: dir },
        chapterNumber: input.chapterNumber,
        level: input.level,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.tension(dir, variables.novelID) })
    },
  }))
}

export function useUpdateTensionPoint() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; pointID: string; level?: number }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-tension"]({
        novelID: input.novelID,
        pointID: input.pointID,
        location: { directory: dir },
        level: input.level,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.tension(dir, variables.novelID) })
    },
  }))
}

export function useDeleteTensionPoint() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; pointID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-tension"]({
        novelID: input.novelID,
        pointID: input.pointID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.tension(dir, variables.novelID) })
    },
  }))
}

export function useCreatePlotThread() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; title: string; priority?: string; description?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-plot-thread"]({
        novelID: input.novelID,
        location: { directory: dir },
        title: input.title,
        priority: input.priority,
        description: input.description,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["plot-threads"](dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdatePlotThread() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      threadID: string
      title?: string
      status?: string
      priority?: string
      description?: string
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-plot-thread"]({
        novelID: input.novelID,
        threadID: input.threadID,
        location: { directory: dir },
        title: input.title,
        status: input.status,
        priority: input.priority,
        description: input.description,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["plot-threads"](dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeletePlotThread() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; threadID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-plot-thread"]({
        novelID: input.novelID,
        threadID: input.threadID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["plot-threads"](dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useCreateForeshadowing() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; content: string; plantedChapterId?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-foreshadowing"]({
        novelID: input.novelID,
        location: { directory: dir },
        content: input.content,
        plantedChapterId: input.plantedChapterId,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.foreshadowing(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdateForeshadowing() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      entryID: string
      content?: string
      state?: string
      resolvedChapterId?: string
    }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-foreshadowing"]({
        novelID: input.novelID,
        entryID: input.entryID,
        location: { directory: dir },
        content: input.content,
        state: input.state,
        resolvedChapterId: input.resolvedChapterId,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.foreshadowing(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeleteForeshadowing() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; entryID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-foreshadowing"]({
        novelID: input.novelID,
        entryID: input.entryID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.foreshadowing(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useCreateWorldEntry() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; category: string; title: string; content?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["create-world-entry"]({
        novelID: input.novelID,
        location: { directory: dir },
        category: input.category,
        title: input.title,
        content: input.content,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["world-entries"](dir, variables.novelID) })
    },
  }))
}

export function useUpdateWorldEntry() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; entryID: string; category?: string; title?: string; content?: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["update-world-entry"]({
        novelID: input.novelID,
        entryID: input.entryID,
        location: { directory: dir },
        category: input.category,
        title: input.title,
        content: input.content,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["world-entries"](dir, variables.novelID) })
    },
  }))
}

export function useDeleteWorldEntry() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; entryID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["delete-world-entry"]({
        novelID: input.novelID,
        entryID: input.entryID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["world-entries"](dir, variables.novelID) })
    },
  }))
}


// ---- B/C: Structure & Collaboration hooks ----

export function useStructure(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.structure(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client()["server.novel"].structure({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useStoryArcs(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.arcs(sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client()["server.novel"].arcs({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useArcBeats(novelID: Accessor<string>, arcID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["arc-beats"](sdk().directory, novelID(), arcID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["arc-beats"]({ novelID: novelID(), arcID: arcID(), location: { directory: sdk().directory } }),
    enabled: !!novelID() && !!arcID(),
  }))
}

export function useAnnotations(novelID: Accessor<string>, targetType: Accessor<string>, targetId: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.annotations(sdk().directory, novelID(), targetType(), targetId()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // keepPreviousData：批注在阅读器渲染路径内消费，切章 key 变化若 isLoading 翻真，
    // solid-query 内部 resource 挂起会冒泡布局层 Suspense 整树摘插（全屏黑闪）
    placeholderData: keepPreviousData,
    queryFn: () =>
      client()["server.novel"].annotations({
        novelID: novelID(),
        targetType: targetType() as "chapter" | "world_entry",
        targetId: targetId(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && !!targetId(),
  }))
}

export function useCanvasLayout(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["canvas-layout"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["canvas-layout"]({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useEditorialReports(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["editorial-reports"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["editorial-reports"]({ novelID: novelID(), location: { directory: sdk().directory } }),
    enabled: !!novelID(),
  }))
}

export function useVolumeReviews(novelID: Accessor<string>, volumeID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["volume-reviews"](sdk().directory, novelID(), volumeID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["volume-reviews"]({
        novelID: novelID(),
        volumeID: volumeID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID() && !!volumeID(),
  }))
}

// ---- B/C mutations ----

export function useCreateArc() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; arcType: "narrative" | "character" | "subplot"; title: string; summary?: string; status?: "planned" | "active" | "completed" | "abandoned"; targetCharacterId?: string; plannedStartChapter?: number; plannedEndChapter?: number }) => {
      const dir = sdk().directory
      const { novelID, ...rest } = input
      return client()["server.novel"]["create-arc"]({ novelID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.arcs(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdateArc() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; arcID: string; title?: string; summary?: string; status?: "planned" | "active" | "completed" | "abandoned" }) => {
      const dir = sdk().directory
      const { novelID, arcID, ...rest } = input
      return client()["server.novel"]["update-arc"]({ novelID, arcID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.arcs(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeleteArc() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; arcID: string }) => {
      const dir = sdk().directory
      const { novelID, arcID } = input
      return client()["server.novel"]["delete-arc"]({ novelID, arcID, location: { directory: dir } })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.arcs(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useCreateBeat() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; arcId: string; label: string; kind?: "setup" | "rising" | "turn" | "midpoint" | "crisis" | "climax" | "resolution" | "note"; summary?: string; chapterId?: string; chapterOrder?: number }) => {
      const dir = sdk().directory
      const { novelID, ...rest } = input
      return client()["server.novel"]["create-beat"]({ novelID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.arcs(dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useUpdateBeat() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; beatID: string; label?: string; kind?: "setup" | "rising" | "turn" | "midpoint" | "crisis" | "climax" | "resolution" | "note"; summary?: string; status?: "planned" | "drafted" | "reviewed"; chapterId?: string; chapterOrder?: number }) => {
      const dir = sdk().directory
      const { novelID, beatID, ...rest } = input
      return client()["server.novel"]["update-beat"]({ novelID, beatID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useDeleteBeat() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; beatID: string }) => {
      const dir = sdk().directory
      const { novelID, beatID } = input
      return client()["server.novel"]["delete-beat"]({ novelID, beatID, location: { directory: dir } })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys.structure(dir, variables.novelID) })
    },
  }))
}

export function useCreateAnnotation() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      targetType: "chapter" | "world_entry"
      targetId: string
      field?: string
      source?: "user" | "ai"
      anchorType?: "paragraph" | "range" | "chapter"
      paragraphIndex?: number
      startOffset?: number
      endOffset?: number
      endParagraphIndex?: number
      quote?: string
      comment: string
      suggestedReplacement?: string
    }) => {
      const dir = sdk().directory
      const { novelID, targetType, targetId, field, ...rest } = input
      return client()["server.novel"]["create-annotation"]({
        novelID,
        location: { directory: dir },
        targetType,
        targetId,
        field: field ?? "content",
        ...rest,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys.annotations(dir, variables.novelID, variables.targetType, variables.targetId),
      })
    },
  }))
}

export function useUpdateAnnotation() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      targetType: "chapter" | "world_entry"
      targetId: string
      annotationID: string
      status?: "open" | "resolved" | "wontfix" | "applied"
      comment?: string
      suggestedReplacement?: string
      executionRoundId?: string | null
    }) => {
      const dir = sdk().directory
      const { novelID, annotationID, targetType: _targetType, targetId: _targetId, ...rest } = input
      return client()["server.novel"]["update-annotation"]({ novelID, annotationID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys.annotations(dir, variables.novelID, variables.targetType, variables.targetId),
      })
    },
  }))
}

export function useDeleteAnnotation() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; targetType: "chapter" | "world_entry"; targetId: string; annotationID: string }) => {
      const dir = sdk().directory
      const { novelID, annotationID } = input
      return client()["server.novel"]["delete-annotation"]({ novelID, annotationID, location: { directory: dir } })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys.annotations(dir, variables.novelID, variables.targetType, variables.targetId),
      })
    },
  }))
}

export function useAnnotationRounds(novelID: Accessor<string>, targetType: Accessor<string>, targetId: Accessor<string>) {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["annotation-rounds"](sdk().directory, novelID(), targetType(), targetId()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    // keepPreviousData：同 useAnnotations，防切章/切目标 key 变化时挂起冒泡布局层 Suspense
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const dir = sdk().directory
      const result = await client()["server.novel"]["annotation-rounds"]({
        novelID: novelID(),
        targetType: targetType() as "chapter" | "world_entry",
        targetId: targetId(),
        location: { directory: dir },
      })
      if (targetType() === "world_entry" && result.some((round) => round.status === "completed")) {
        queryClient.invalidateQueries({ queryKey: novelKeys["world-entries"](dir, novelID()) })
      }
      return result
    },
    refetchInterval: (query) =>
      targetType() === "world_entry" && (query.state.data ?? []).some((round) => round.status === "running")
        ? 5000
        : false,
    enabled: !!novelID() && !!targetId(),
  }))
}

export function useCreateAnnotationRound() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      targetType: "chapter" | "world_entry"
      targetId: string
      promptSnapshot: string
      annotationsSnapshot: ReadonlyArray<AnnotationExecutionSnapshot>
      resultSummary?: string
    }) => {
      const dir = sdk().directory
      const { novelID, targetType, targetId, ...rest } = input
      return client()["server.novel"]["create-annotation-round"]({
        novelID,
        location: { directory: dir },
        targetType,
        targetId,
        ...rest,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys["annotation-rounds"](dir, variables.novelID, variables.targetType, variables.targetId),
      })
    },
  }))
}

export function useUpdateAnnotationRound() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: {
      novelID: string
      targetType: "chapter" | "world_entry"
      targetId: string
      roundID: string
      status?: "running" | "completed" | "failed" | "interrupted"
      resultSummary?: string
      resultRefId?: string | null
      promptSnapshot?: string
    }) => {
      const dir = sdk().directory
      const { novelID, roundID, targetType: _targetType, targetId: _targetId, ...rest } = input
      return client()["server.novel"]["update-annotation-round"]({ novelID, roundID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({
        queryKey: novelKeys["annotation-rounds"](dir, variables.novelID, variables.targetType, variables.targetId),
      })
      if (variables.targetType === "world_entry") {
        queryClient.invalidateQueries({ queryKey: novelKeys["world-entries"](dir, variables.novelID) })
      }
    },
  }))
}

export function useUpsertCanvasLayout() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; layout: { columns: Array<{ id: string; x: number; width: number }>; cards: Array<{ id: string; x: number; y: number; columnId?: string | null }>; viewport?: { x: number; y: number; zoom: number } } }) => {
      const dir = sdk().directory
      return client()["server.novel"]["upsert-canvas-layout"]({ novelID: input.novelID, location: { directory: dir }, layout: input.layout })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["canvas-layout"](dir, variables.novelID) })
    },
  }))
}

export function useCreateVolumeReview() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; volumeID: string; overall: string; score?: number; strengths?: string[]; weaknesses?: string[]; recommendations?: string[] }) => {
      const dir = sdk().directory
      const { novelID, volumeID, ...rest } = input
      return client()["server.novel"]["create-volume-review"]({ novelID, volumeID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["volume-reviews"](dir, variables.novelID, variables.volumeID) })
    },
  }))
}

export function useCreateEditorialReport() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; summary?: string }) => {
      const dir = sdk().directory
      const { novelID, ...rest } = input
      return client()["server.novel"]["create-editorial-report"]({ novelID, location: { directory: dir }, ...rest })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["editorial-reports"](dir, variables.novelID) })
    },
  }))
}

// ---- Techniques（技法库，项目级） ----

export type TechniqueEvidenceInput = {
  sourceTitle: string
  sourceLocation: string
  excerpt: string
  annotation: string
}

export type TechniqueInput = {
  name: string
  instruction: string
  principle?: string
  sceneTypes?: string[]
  level?: "paragraph" | "sentence" | "dialogue" | "description" | "transition"
  evidence?: TechniqueEvidenceInput[]
  commonMisuse?: string
  status?: "unverified" | "verified" | "shadow" | "archived"
  scope?: "general" | "adult"
}

export function useTechniques() {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.techniques(sdk().directory),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: async () => {
      return client()["server.technique"].list({ location: { directory: sdk().directory } })
    },
    enabled: !!sdk().directory,
    staleTime: 30_000,
  }))
}

export function useTechniqueDetail(techniqueID: Accessor<string | null>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys.technique(sdk().directory, techniqueID() ?? ""),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.technique"].detail({
        techniqueID: techniqueID()!,
        location: { directory: sdk().directory },
      }),
    enabled: !!techniqueID(),
  }))
}

export function useTechniqueInjection() {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["technique-injection"](sdk().directory),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () => client()["server.technique"].config({ location: { directory: sdk().directory } }),
    enabled: !!sdk().directory,
    staleTime: 30_000,
  }))
}

export function useCreateTechnique() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: TechniqueInput) => {
      const dir = sdk().directory
      return client()["server.technique"].create({
        location: { directory: dir },
        name: input.name,
        instruction: input.instruction,
        principle: input.principle,
        sceneTypes: input.sceneTypes,
        level: input.level,
        evidence: input.evidence,
        commonMisuse: input.commonMisuse,
        status: input.status,
        scope: input.scope,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: novelKeys.techniques(sdk().directory) })
    },
  }))
}

export function useUpdateTechnique() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: TechniqueInput & { techniqueID: string }) => {
      const dir = sdk().directory
      return client()["server.technique"].update({
        techniqueID: input.techniqueID,
        location: { directory: dir },
        name: input.name,
        instruction: input.instruction,
        principle: input.principle,
        sceneTypes: input.sceneTypes,
        level: input.level,
        evidence: input.evidence,
        commonMisuse: input.commonMisuse,
        status: input.status,
        scope: input.scope,
      })
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: novelKeys.techniques(sdk().directory) })
      queryClient.invalidateQueries({ queryKey: novelKeys.technique(sdk().directory, variables.techniqueID) })
    },
  }))
}

export function useDeleteTechnique() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { techniqueID: string }) => {
      const dir = sdk().directory
      return client()["server.technique"].delete({
        techniqueID: input.techniqueID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: novelKeys.techniques(sdk().directory) })
      queryClient.removeQueries({ queryKey: novelKeys.technique(sdk().directory, variables.techniqueID) })
    },
  }))
}

export function useSetTechniqueInjection() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { enabled: boolean }) => {
      const dir = sdk().directory
      return client()["server.technique"]["set-config"]({
        location: { directory: dir },
        enabled: input.enabled,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: novelKeys["technique-injection"](sdk().directory) })
    },
  }))
}


export function useRescopeTechniques() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: () => {
      const dir = sdk().directory
      return client()["server.technique"]["rescope"]({
        location: { directory: dir },
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: novelKeys.techniques(sdk().directory) })
    },
  }))
}

export function useSaveBookMeta() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: async (input: {
      novelID: string
      title?: string
      synopsis?: string
      genre?: "玄幻" | "都市" | "仙侠" | "历史" | "科幻" | "悬疑" | "言情" | "游戏"
      styleGuide?: { tone?: string; pov?: string; tense?: string; rules?: Record<string, string> }
    }) => {
      const dir = sdk().directory
      const result = await client()["server.novel"]["save-book-meta"]({
        novelID: input.novelID,
        location: { directory: dir },
        title: input.title,
        synopsis: input.synopsis,
        genre: input.genre,
        styleGuide: input.styleGuide,
      })
      void queryClient.invalidateQueries({ queryKey: ["novel", "detail", input.novelID] })
      return result
    },
  }))
}

export function useSyncStatus(novelID: () => string) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: ["novel", "sync-status", novelID()],
    queryFn: async () => {
      const dir = sdk().directory
      return client()["server.novel"]["sync-status"]({
        novelID: novelID(),
        location: { directory: dir },
      })
    },
    enabled: !!sdk().directory && !!novelID(),
    refetchInterval: 10_000,
  }))
}

export function useSyncRetry() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string; entryIds?: string[]; chapterIds?: string[] }) => {
      const dir = sdk().directory
      return client()["server.novel"]["sync-retry"]({
        novelID: input.novelID,
        location: { directory: dir },
        entryIds: input.entryIds ?? [],
        chapterIds: input.chapterIds,
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      void queryClient.invalidateQueries({ queryKey: ["novel", "sync-status", variables.novelID] })
      void queryClient.invalidateQueries({ queryKey: novelKeys["upgrade-progress"](dir, variables.novelID) })
    },
  }))
}


export function useUpgradeStart() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["upgrade-start"]({
        novelID: input.novelID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["upgrade-status"](dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys["upgrade-progress"](dir, variables.novelID) })
    },
  }))
}

export function useUpgradePause() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["upgrade-pause"]({
        novelID: input.novelID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["upgrade-status"](dir, variables.novelID) })
    },
  }))
}

export function useUpgradeResume() {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { novelID: string }) => {
      const dir = sdk().directory
      return client()["server.novel"]["upgrade-resume"]({
        novelID: input.novelID,
        location: { directory: dir },
      })
    },
    onSuccess: (_data, variables) => {
      const dir = sdk().directory
      queryClient.invalidateQueries({ queryKey: novelKeys["upgrade-status"](dir, variables.novelID) })
      queryClient.invalidateQueries({ queryKey: novelKeys["upgrade-progress"](dir, variables.novelID) })
    },
  }))
}

export function useReviewInboxCounts(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["review-inbox-counts"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].counts({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

export function useReviewInboxItems(
  novelID: Accessor<string>,
  source: Accessor<ReviewInboxSource | null>,
  limit: Accessor<number>,
  showProcessed?: Accessor<boolean>,
) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["review-inbox-items"](sdk().directory, novelID(), source() ?? "all", limit(), showProcessed?.() ?? false),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].items({
        novelID: novelID(),
        location: { directory: sdk().directory },
        source: source() ?? undefined,
        limit: limit(),
        offset: 0,
        showProcessed: showProcessed?.() ? "true" : undefined,
      }),
    enabled: !!novelID(),
  }))
}

// ─── 章节清理修订提案（chapter-cleanup-review）───

export function useCleanupProposalCounts(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["cleanup-proposal-counts"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["proposal-counts"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

export function useCleanupProposals(novelID: Accessor<string>, status: Accessor<string | null>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["cleanup-proposal-items"](sdk().directory, novelID(), status() ?? "all"),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["proposal-list"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
        status: status() ?? undefined,
      }),
    enabled: !!novelID(),
  }))
}

/** 书级待审聚合（import-quality-visibility）：一次请求覆盖该目录全部书的书架角标数据。
 *  书架无 novel workspace SDK provider，走 novelClientFor（与 useNovels 同形态）。 */
export function usePendingSummary(bookshelfDirectory: Accessor<string>) {
  const client = useNovelClient()
  return createQuery(() => ({
    queryKey: novelKeys["pending-summary"](bookshelfDirectory()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["pending-summary"]({
        location: { directory: bookshelfDirectory() },
      }),
    enabled: !!bookshelfDirectory(),
  }))
}

// ─── 记忆卡（memory-panel）───

/** 记忆面板列表过滤（spec：状态 / 事实类型 / 所属章节 / 关键词） */
export interface MemoryFactListFilter {
  status: MemoryFactStatus | null
  factType: string
  chapterId: string | null
  q: string
}

export function useMemoryFactCounts(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["memory-fact-counts"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["fact-counts"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

export function useMemoryFactItems(novelID: Accessor<string>, filter: Accessor<MemoryFactListFilter>, limit: Accessor<number>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["memory-fact-items"](
      sdk().directory,
      novelID(),
      `${filter().status ?? "all"}|${filter().factType}|${filter().chapterId ?? ""}|${filter().q}`,
      limit(),
    ),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["fact-list"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
        status: filter().status ?? undefined,
        factType: filter().factType === "" ? undefined : filter().factType,
        chapterId: filter().chapterId ?? undefined,
        q: filter().q === "" ? undefined : filter().q,
        limit: limit(),
        offset: 0,
      }),
    enabled: !!novelID(),
  }))
}

export function useMemoryMaintenance(novelID: Accessor<string>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["memory-maintenance"](sdk().directory, novelID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["memory-maintenance"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
      }),
    enabled: !!novelID(),
  }))
}

// ─── 设定图片（画廊，setting-entry-gallery）───

export function useSettingImages(
  novelID: Accessor<string>,
  ownerType: Accessor<SettingImageOwnerType>,
  ownerID: Accessor<string>,
) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["setting-images"](sdk().directory, novelID(), ownerType(), ownerID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"]["image-list"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
        ownerType: ownerType(),
        ownerId: ownerID(),
      }),
    enabled: !!novelID() && !!ownerID(),
  }))
}

export function useUploadSettingImage(novelID: Accessor<string>) {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { ownerType: SettingImageOwnerType; ownerID: string; filename?: string; dataUrl: string }) =>
      client()["server.novel"].upload({
        novelID: novelID(),
        location: { directory: sdk().directory },
        ownerType: input.ownerType,
        ownerId: input.ownerID,
        filename: input.filename,
        dataUrl: input.dataUrl,
      }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: novelKeys["setting-images"](sdk().directory, novelID(), variables.ownerType, variables.ownerID),
      })
    },
  }))
}

export function useUpdateSettingImageNote(novelID: Accessor<string>) {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { ownerType: SettingImageOwnerType; ownerID: string; imageID: string; note: string }) =>
      client()["server.novel"]["update-note"]({
        novelID: novelID(),
        location: { directory: sdk().directory },
        imageID: input.imageID,
        note: input.note,
      }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: novelKeys["setting-images"](sdk().directory, novelID(), variables.ownerType, variables.ownerID),
      })
    },
  }))
}

export function useReorderSettingImages(novelID: Accessor<string>) {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { ownerType: SettingImageOwnerType; ownerID: string; orderedIds: readonly string[] }) =>
      client()["server.novel"].reorder({
        novelID: novelID(),
        location: { directory: sdk().directory },
        ownerType: input.ownerType,
        ownerId: input.ownerID,
        orderedIds: [...input.orderedIds],
      }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: novelKeys["setting-images"](sdk().directory, novelID(), variables.ownerType, variables.ownerID),
      })
    },
  }))
}

export function useDeleteSettingImage(novelID: Accessor<string>) {
  const client = useNovelClient()
  const queryClient = useQueryClient()
  const sdk = useSDK()
  return useMutation(() => ({
    mutationFn: (input: { ownerType: SettingImageOwnerType; ownerID: string; imageID: string }) =>
      client()["server.novel"].remove({
        novelID: novelID(),
        location: { directory: sdk().directory },
        imageID: input.imageID,
      }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: novelKeys["setting-images"](sdk().directory, novelID(), variables.ownerType, variables.ownerID),
      })
    },
  }))
}

export function useSettingImageContent(novelID: Accessor<string>, imageID: Accessor<string>, enabled: Accessor<boolean>) {
  const client = useNovelClient()
  const sdk = useSDK()
  return createQuery(() => ({
    queryKey: novelKeys["setting-image-content"](sdk().directory, novelID(), imageID()),
    gcTime: NOVEL_READ_QUERY_GC_TIME,
    queryFn: () =>
      client()["server.novel"].read({
        novelID: novelID(),
        location: { directory: sdk().directory },
        imageID: imageID(),
      }),
    enabled: enabled() && !!imageID(),
  }))
}
