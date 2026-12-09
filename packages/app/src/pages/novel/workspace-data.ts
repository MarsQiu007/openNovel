import { type Accessor, createMemo } from "solid-js"
import { loadDirectorySessions, useNovelDetail, useVolumes, useChapters, useBindSession } from "@/context/novel-queries"
import type { useLocal } from "@/context/local"
import type { useNovel } from "@/context/novel"
import type { useSDK } from "@/context/sdk"
import { sessionTitle } from "@/utils/session-title"
import type {
  ServerNovelDetailOutput,
  ServerNovelVolumesOutput,
  ServerNovelChaptersOutput,
} from "@opennovel-ai/client"

export type WorkspaceDataState = {
  readonly loading: boolean
  readonly error: string | null
  readonly novel: ServerNovelDetailOutput | null
  readonly volumes: ServerNovelVolumesOutput
  readonly chapters: ServerNovelChaptersOutput
}

export function useWorkspaceData(novelID: Accessor<string>) {
  const detail = useNovelDetail(novelID)
  // detail 404 被归一为 null（stale-novel-recovery）：先确认书存在，再放行下属集合查询，
  // 避免失效 ID 首次进入工作台就触发一串必然 404。
  const novelReady = createMemo(() => detail.data != null)
  const volumes = useVolumes(novelID, novelReady)
  const chapters = useChapters(novelID, novelReady)

  // 张力不进首帧门（book-open-transition D4）：面板挂载时自查询同一 queryKey 并带自身加载态，
  // 不因它让整个工作台多等一项网络往返。
  const loading = createMemo(() => detail.isLoading || volumes.isLoading || chapters.isLoading)
  const error = createMemo(() => {
    const err = detail.error ?? volumes.error ?? chapters.error
    if (!err) return null
    if (err instanceof Error) return err.message
    if (
      typeof err === "object" &&
      err !== null &&
      "error" in err &&
      typeof (err as { error: unknown }).error === "string"
    ) {
      return (err as { error: string }).error
    }
    return String(err)
  })
  const novel = createMemo(() => detail.data ?? null)
  const volData = createMemo(() => volumes.data ?? [])
  const chapData = createMemo(() => chapters.data ?? [])

  return {
    get loading() {
      return loading()
    },
    get error() {
      return error()
    },
    get novel() {
      return novel()
    },
    get volumes() {
      return volData()
    },
    get chapters() {
      return chapData()
    },
  }
}

// ---- 会话操作（对话面板懒创建 / 生成中止共用） ----

/**
 * 切换器触发器的展示态：按绑定会话列表的来源状态区分展示——
 * pending/error 显示加载/失败占位（error 附带重试标记），仅"确认空列表"才禁用下拉；
 * ready 时显示当前会话标题（无法定位时回退面板名）。
 */
export function sessionSwitcherTrigger(input: {
  status: "pending" | "error" | "ready"
  sessions: readonly { sessionID: string; title: string }[]
  paramsID: string | undefined
  fallbackLabel: string
  emptyLabel: string
  pendingLabel: string
  errorLabel: string
}): { label: string; disabled: boolean; showRetry: boolean } {
  if (input.status === "pending") return { label: input.pendingLabel, disabled: true, showRetry: false }
  if (input.status === "error") return { label: input.errorLabel, disabled: true, showRetry: true }
  if (input.sessions.length === 0) return { label: input.emptyLabel, disabled: true, showRetry: false }
  const current = input.sessions.find((item) => item.sessionID === input.paramsID)
  return { label: sessionTitle(current?.title) ?? input.fallbackLabel, disabled: false, showRetry: false }
}

/**
 * 切换器子代理节点展开判定（subagent-session-visibility）：默认展开，手动收起保持收起，
 * 但当前打开会话所在的祖先链强制展开——手动收起不得遮挡活动位置。
 */
export function switcherChildrenVisible(input: { collapsed: boolean; containsActive: boolean }): boolean {
  return !input.collapsed || input.containsActive
}

/**
 * 子代理条目运行指示的展示判定（subagent-session-visibility）：仅子代理层级且运行中
 * （busy/retry，非 idle）显示，主会话条目不显示——运行指示是子代理专属标记。
 */
export function switcherWorkingDot(input: { depth: number; working: boolean }): boolean {
  return input.depth > 0 && input.working
}

/** 切换器节点结构（NovelSessionOption/NovelChildSessionOption 的递归最小形状）。 */
type SwitcherNode = { sessionID: string; children: readonly SwitcherNode[] }

/** 节点及其后代中是否包含当前打开的会话（祖先链强制展开的判定输入）。 */
export function switcherNodeContainsActive(node: SwitcherNode, activeSessionID: string | undefined): boolean {
  return (
    node.sessionID === activeSessionID || node.children.some((child) => switcherNodeContainsActive(child, activeSessionID))
  )
}

/**
 * 用批量绑定接口拿到该书的第一个未归档绑定会话（避免逐会话 N+1 查询）。
 * 写作流兜底与 cancelGeneration 使用；对话面板的常规切换走 useBoundNovelSessions。
 */
export async function findBoundNovelSession(
  sdk: ReturnType<typeof useSDK>,
  novel: ReturnType<typeof useNovel>,
  novelID: string,
): Promise<string | null> {
  const current = sdk()
  const sessionClient = current.client.v2.session
  const [sessionList, bindingResponse] = await Promise.all([
    loadDirectorySessions({
      directory: current.directory,
      list: (query, options) => sessionClient.list(query, options),
    }),
    novel.listSessionBindings(),
  ])
  if (!Array.isArray(bindingResponse)) throw new Error("Invalid session bindings response")
  const bindings = bindingResponse
  const boundIds = new Set(bindings.filter((b) => b.novelID === novelID).map((b) => b.sessionID))
  if (boundIds.size === 0) return null
  // 子代理会话（parentID 非空）会被上下文注入的懒绑定连带标记，不属于用户的对话线
  const session = sessionList.find((s) => boundIds.has(s.id) && !s.time.archived && !s.parentID)
  return session?.id ?? null
}

/** 直接导航入口只在完整定位成功后离开当前路由。 */
export async function openBoundNovelSession(input: {
  sdk: ReturnType<typeof useSDK>
  novel: ReturnType<typeof useNovel>
  novelID: string
  onFound: (sessionID: string) => void
  onError: (error: unknown) => void
}) {
  const boundID = await findBoundNovelSession(input.sdk, input.novel, input.novelID).catch((error) => {
    input.onError(error)
    return null
  })
  if (boundID) input.onFound(boundID)
}

/** 取消生成只中断完整定位到的主线；定位失败与既有中断失败保持分离。 */
export async function interruptBoundNovelSession(input: {
  sdk: ReturnType<typeof useSDK>
  novel: ReturnType<typeof useNovel>
  novelID: string
  onError: (error: unknown) => void
}) {
  const boundID = await findBoundNovelSession(input.sdk, input.novel, input.novelID).catch((error) => {
    input.onError(error)
    return null
  })
  if (!boundID) return
  await input.sdk().client.v2.session.interrupt({ sessionID: boundID }).catch(() => {})
}

/**
 * 从输入控件栏的当前模型选择构造 session.create 的 model 引用（agent-model-fallback D2）：
 * 编程式创建入口与用户手动提交共用同一事实来源，保证「看到什么模型就用什么模型」；
 * 无有效选择时返回 undefined，创建时不传 model，走服务端回落链。
 */
export function currentModelRef(local: ReturnType<typeof useLocal>) {
  const model = local.model.current()
  if (!model) return undefined
  const variant = local.model.variant.current()
  return {
    id: model.id,
    providerID: model.provider.id,
    ...(variant === undefined ? {} : { variant }),
  }
}

/**
 * 懒创建三步：创建会话 → 绑定书籍 → 以首条消息原文发送 prompt。
 * prompt 内容由调用方给定（用户输入或建议 chip 文本），本函数不做任何包装；
 * 任一步失败即抛出，由调用方负责 toast 与输入保留。
 */
export async function createAndBindSession(input: {
  sdk: ReturnType<typeof useSDK>
  bindSession: ReturnType<typeof useBindSession>
  novelID: string
  prompt: string
  model?: { id: string; providerID: string; variant?: string }
}): Promise<string> {
  // 钉住当前模型选择（agent-model-fallback D2）：编程式创建的会话不带模型会回落到
  // 目录默认模型，与用户在输入控件栏看到的选择不一致；为空则不传，走服务端回落链。
  const result = await input.sdk().client.v2.session.create({
    location: { directory: input.sdk().directory },
    ...(input.model ? { model: input.model } : {}),
  })
  if (!result.data?.data) throw new Error("No session data returned")
  await input.bindSession.mutateAsync({ novelID: input.novelID, sessionID: result.data.data.id })
  await input.sdk().client.v2.session.prompt({
    sessionID: result.data.data.id,
    prompt: { text: input.prompt },
  })
  return result.data.data.id
}

/**
 * 将小说相关的会话指令发送到最近绑定会话；没有绑定会话时创建并绑定新会话。
 * 返回实际接收指令的会话 ID，供调用方跳转 / 聚焦。
 */
export function formatRejectionRewritePrompt(input: {
  readonly novelID: string
  readonly chapterID: string
  readonly chapterTitle?: string | null | undefined
  readonly chapterOrder?: number | null | undefined
  readonly comment?: string | null | undefined
}): string {
  const sections = [
    "请处理章节审批驳回。",
    "\n## 驳回章节\n"
      + `- novel_id: ${input.novelID}\n`
      + `- chapter_id: ${input.chapterID}\n`
      + `- chapter_title: ${JSON.stringify(input.chapterTitle ?? "")}\n`
      + `- chapter_order: ${input.chapterOrder ?? "unknown"}` ,
    "\n## 驳回处理\n"
      + "- action: rewrite_after_reject\n"
      + `- rejection_comment: ${input.comment ? JSON.stringify(input.comment) : "未填写驳回意见"}`,
    "\n请走既有“驳回后重写指定章节”分支，结合驳回意见修订正文；完成后按当前写作模式进入待审批或推进。",
  ]
  return sections.join("\n")
}

export async function sendNovelSessionInstruction(input: {
  sdk: ReturnType<typeof useSDK>
  novel: ReturnType<typeof useNovel>
  bindSession: ReturnType<typeof useBindSession>
  novelID: string
  prompt: string
}): Promise<string> {
  const boundID = await findBoundNovelSession(input.sdk, input.novel, input.novelID)
  if (boundID) {
    await input.sdk().client.v2.session.prompt({
      sessionID: boundID,
      prompt: { text: input.prompt },
    })
    return boundID
  }
  return createAndBindSession(input)
}
