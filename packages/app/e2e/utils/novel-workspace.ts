import type { Page, Route } from "@playwright/test"
import { base64Encode } from "@opennovel-ai/core/util/encode"

/**
 * 书籍工作台 e2e 公共 mock 工具（session-book-only）：独立会话路由退役后，
 * 会话页宿主统一为 `/:dir/novel/:novelID/session/:id`，这些 spec 直接在
 * 工作台路由上导航，需要额外 mock 小说 API 系列（/api/novel*、/api/sync/run）。
 */

/** 工作台路由（书内会话面板）URL 构造 */
export function novelWorkspaceURL(directory: string, novelID: string, sessionID?: string) {
  const base = `/${base64Encode(directory)}/novel/${novelID}`
  return sessionID ? `${base}/session/${sessionID}` : base
}

export type NovelWorkspaceMockInput = {
  directory: string
  novelID: string
  novelTitle?: string
  /** 绑定到该书的会话（session-bindings 返回项的 sessionID 列表） */
  boundSessionIDs?: string[]
  /** 章节列表条数（或返回条数的函数，供测试中途模拟拆章追加）；>0 时补章节详情 mock */
  chapterCount?: number | (() => number)
  /** 卷列表（或返回卷列表的函数，供测试中途模拟新增卷）；未传时返回空卷 */
  volumes?: () => ReadonlyArray<{ id: string; title: string; order: number; summary?: string }>
  /** 按章节下标（0 起）指定所属卷 ID，供分卷列表场景使用 */
  chapterVolumeID?: (index: number) => string | undefined
  /** 批量写作任务（GET /api/novel/:id/writing-batch 返回体，null 表示无记录）；函数形态供测试中途翻转（如放弃后置 cancelled） */
  writingBatch?: () => unknown | null
  /** 批量放弃 POST（/writing-batch/cancel）捕获，供 spec 断言与状态翻转 */
  onWritingBatchCancel?: (novelID: string) => void
  /** 章节详情 GET 延迟（毫秒）：模拟真实服务端延迟，供黑闪类用例撑开加载窗口 */
  chapterDetailDelayMs?: number
  /** 批注 GET 延迟（毫秒）：同上，批注查询与详情查询同处阅读器渲染路径 */
  annotationsDelayMs?: number
  /** 会话 prompt POST（/api/session/:id/prompt）捕获，供 spec 断言续跑指令 */
  onSessionPrompt?: (input: { sessionID: string; body: { prompt?: { text?: string } } }) => void
}

/**
 * 注册小说 API 路由。需在 mockOpenNovelServer 之后调用——Playwright 后注册的
 * 路由优先匹配，覆盖其 /api/novel 空列表兜底。
 */
export async function mockNovelWorkspaceAPIs(page: Page, input: NovelWorkspaceMockInput) {
  const now = Date.now()
  const title = input.novelTitle ?? "E2E 走查书籍"
  const novel = {
    id: input.novelID,
    title,
    genre: "玄幻",
    synopsis: "novel workspace e2e",
    status: "draft",
    createdAt: now,
    updatedAt: now,
    styleGuide: {
      id: `sg-${input.novelID}`,
      novelId: input.novelID,
      rules: {},
      tone: "neutral",
      pov: "third",
      tense: "past",
    },
    stats: {
      chapterCount: typeof input.chapterCount === "function" ? input.chapterCount() : (input.chapterCount ?? 0),
      volumeCount: input.volumes?.().length ?? 0,
      characterCount: 0,
      wordCount: 0,
    },
  }
  const buildChapters = () =>
    Array.from({ length: typeof input.chapterCount === "function" ? input.chapterCount() : (input.chapterCount ?? 0) }, (_, index) => ({
      id: `ch-e2e-${String(index + 1).padStart(3, "0")}`,
      novelId: input.novelID,
      ...(input.chapterVolumeID?.(index) ? { volumeId: input.chapterVolumeID(index) } : {}),
      title: `第${index + 1}章`,
      order: index + 1,
      status: "drafting",
      wordCount: 0,
      createdAt: now,
      updatedAt: now,
    }))
  await page.route(/\/api\/novel/, async (route) => {
    const path = new URL(route.request().url()).pathname
    const method = route.request().method()
    if (method === "GET" && path === "/api/novel") return json(route, [novel])
    if (method === "GET" && path === `/api/novel/${input.novelID}`) return json(route, novel)
    if (method === "GET" && path.endsWith("/volumes"))
      return json(
        route,
        (input.volumes?.() ?? []).map((v) => ({ summary: "", createdAt: now, ...v, novelId: input.novelID })),
      )
    if (method === "GET" && path.endsWith("/chapters")) return json(route, buildChapters())
    if (method === "GET" && /\/chapters\/[^/]+$/.test(path)) {
      // 按请求路径返回对应章节（此前恒返回第一章，详情身份与选中章节不符）
      const id = path.split("/").pop()!
      const chapter = buildChapters().find((c) => c.id === id)
      if (input.chapterDetailDelayMs) await new Promise((resolve) => setTimeout(resolve, input.chapterDetailDelayMs))
      return json(route, { ...chapter, content: "", wordCount: 0 })
    }
    if (path === "/api/novel/session-bindings")
      return json(
        route,
        (input.boundSessionIDs ?? []).map((sessionID) => ({
          sessionID,
          novelID: input.novelID,
          novelTitle: title,
        })),
      )
    if (path === `/api/novel/${input.novelID}/writing-batch` && method === "GET")
      return json(route, input.writingBatch?.() ?? null)
    if (path === `/api/novel/${input.novelID}/writing-batch/cancel` && method === "POST") {
      input.onWritingBatchCancel?.(input.novelID)
      return json(route, input.writingBatch?.() ?? null)
    }
    if (path.endsWith("/annotations")) {
      if (input.annotationsDelayMs) await new Promise((resolve) => setTimeout(resolve, input.annotationsDelayMs))
      return json(route, [])
    }
    return json(route, [])
  })
  await page.route(/\/api\/sync\/run/, async (route) => json(route, { results: [] }))
  await page.route(/\/api\/session\/[^/]+\/prompt$/, async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as { prompt?: { text?: string } }
    const sessionID = new URL(route.request().url()).pathname.split("/").at(-2)!
    input.onSessionPrompt?.({ sessionID, body })
    return json(route, { data: { admittedSeq: 1, id: "msg_e2e_prompt", sessionID, prompt: body.prompt } })
  })
}

function json(route: Route, body: unknown) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify(body),
  })
}
