import { expect, test, type Page } from "@playwright/test"
import { base64Encode } from "@opennovel-ai/core/util/encode"
import { mockOpenNovelServer } from "../utils/mock-server"
import { mockNovelWorkspaceAPIs } from "../utils/novel-workspace"

// 书籍导入「AI 拆章」建队与分页游标契约回归（api-optional-wire-consistency）：
// ① 目录内未归档会话为空且 wire 游标为 { previous: null, next: null }（旧版 sidecar 形态）时，
//    确认导入后自动 create → bind → prompt 成功并跳转工作台会话路由；
// ② 后续页非空但缺 next（畸形游标）时安全失败：不建会话/不发指令，报告保留、展示中文失败与原因、按钮可重试；
// ③ 恢复分页后点击「启动 AI 拆章」重试成功，且仅创建一个会话、发送一次拆章指令。

const directory = "D:\\OpenNovelE2E\\import-ai-split"
const NOVEL_ID = "novel_e2e_ai_split"
const BOOK_TITLE = "AI 拆章测试书"

const cleanSummary = {
  whitespaceTrimmed: 0,
  blankLinesCollapsed: 0,
  punctuationNormalized: 0,
  linesMerged: 0,
  adsRemoved: 0,
  duplicatesRemoved: 0,
}

const aiPreview = {
  suggestedTitle: BOOK_TITLE,
  encoding: "utf-8",
  volumes: [],
  issues: [],
  cleanSummary,
  previewToken: "tok_e2e_ai_split",
  splitMode: "ai",
  aiEstimate: { estimatedChapters: 12, llmCalls: 36, tokenEstimate: 96000 },
}

const aiReport = {
  novelId: NOVEL_ID,
  title: BOOK_TITLE,
  volumeCount: 0,
  chapterCount: 0,
  cleanSummary,
  issues: [],
  splitMode: "ai",
}

const boundNovel = {
  id: NOVEL_ID,
  title: BOOK_TITLE,
  genre: "玄幻",
  synopsis: "",
  status: "draft",
  contentNature: "general",
  createdAt: Date.now(),
  updatedAt: Date.now(),
}

function bodyRecord(raw: string | null): Record<string, unknown> {
  if (raw === null) return {}
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
  const record: Record<string, unknown> = {}
  for (const key of Object.keys(parsed)) {
    const value: unknown = Reflect.get(parsed, key)
    record[key] = value
  }
  return record
}

function splitRangeRecord(value: unknown): { min: number; max: number } {
  if (typeof value !== "object" || value === null) return { min: 2000, max: 3000 }
  const min: unknown = Reflect.get(value, "min")
  const max: unknown = Reflect.get(value, "max")
  return { min: typeof min === "number" ? min : 2000, max: typeof max === "number" ? max : 3000 }
}

async function setupImportAiSplitPage(
  page: Page,
  listPage: (cursor: string | null, limit: number) => { data: unknown[]; cursor: Record<string, unknown> },
  hooks?: { beforeAnalyzeRespond?: (callIndex: number) => Promise<void> },
) {
  const state = {
    createCount: 0,
    bindCount: 0,
    prompts: [] as Array<{ sessionID: string; text: string }>,
    analyzeBodies: [] as Array<Record<string, unknown>>,
    applyBodies: [] as Array<Record<string, unknown>>,
  }

  await mockOpenNovelServer(page, {
    directory,
    sessions: [{ id: "ses_archived", time: { created: 1, updated: 1, archived: 1700000000000 } }],
    provider: {
      all: [
        {
          id: "opennovel",
          name: "OpenNovel",
          models: { "claude-opus-4-6": { id: "claude-opus-4-6", name: "Claude Opus 4.6", limit: { context: 200_000 } } },
        },
      ],
      connected: ["opennovel"],
      default: { providerID: "opennovel", modelID: "claude-opus-4-6" },
    },
    project: { id: "proj_e2e_ai", name: "E2E", directory },
  })
  await mockNovelWorkspaceAPIs(page, {
    directory,
    novelID: NOVEL_ID,
    boundSessionIDs: [],
    onSessionPrompt: ({ sessionID, body }) => {
      state.prompts.push({ sessionID, text: body.prompt?.text ?? "" })
    },
  })

  // 后注册覆盖 /api/session 列表响应（GET），POST 创建交回 mockOpenNovelServer 登记新会话
  await page.route(/\/api\/session(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") {
      if (route.request().method() === "POST") state.createCount++
      return route.fallback()
    }
    const url = new URL(route.request().url())
    const body = listPage(url.searchParams.get("cursor"), Number(url.searchParams.get("limit") ?? 1000))
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify(body),
    })
  })
  await page.route(/\/api\/novel\/import\/analyze(\?|$)/, async (route) => {
    const body = bodyRecord(route.request().postData())
    state.analyzeBodies.push(body)
    if (hooks?.beforeAnalyzeRespond) await hooks.beforeAnalyzeRespond(state.analyzeBodies.length)
    const range = splitRangeRecord(body.splitRange)
    const preview =
      body.forceSplitRange === true
        ? {
            ...aiPreview,
            previewToken: `tok_force_${range.min}_${range.max}`,
            aiEstimate: { estimatedChapters: 8, llmCalls: 18, tokenEstimate: 80000 },
          }
        : aiPreview
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(preview) })
  })
  await page.route(/\/api\/novel\/import\/apply(\?|$)/, async (route) => {
    state.applyBodies.push(bodyRecord(route.request().postData()))
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(aiReport) })
  })
  await page.route(/\/api\/novel\/[^/]+\/bind(\?|$)/, async (route) => {
    state.bindCount++
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(boundNovel) })
  })
  await page.addInitScript((dir) => {
    localStorage.setItem("opennovel.global.dat:language", JSON.stringify({ locale: "zh" }))
    localStorage.setItem(
      "opennovel.global.dat:server",
      JSON.stringify({
        projects: { local: [{ worktree: dir, expanded: true }] },
        lastProject: { local: dir },
      }),
    )
    localStorage.setItem(
      "opennovel.global.dat:novel.workspace.layout.v1",
      JSON.stringify({ railPanel: "chat", railWidth: 1100 }),
    )
  }, directory)

  return state
}

async function importAiBookToReport(page: Page) {
  await page.goto(`/${base64Encode(directory)}/novel/import`)
  await page.setInputFiles('input[type="file"]', {
    name: `${BOOK_TITLE}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from("第一章 起点\n\n正文内容。"),
  })
  await page.locator('select:has(option[value="ai"])').selectOption("ai")
  await page.getByRole("button", { name: "开始解析" }).click()
  const confirmButton = page.getByRole("button", { name: "确认导入" })
  await expect(confirmButton).toBeVisible()
  await confirmButton.click()
}

test("目录未归档会话空页 wire next 为 null 时 AI 拆章导入确认后自动建队并进入工作台会话", async ({ page }) => {
  const state = await setupImportAiSplitPage(page, () => ({
    data: [],
    cursor: { previous: null, next: null },
  }))

  await importAiBookToReport(page)

  await expect(page).toHaveURL(new RegExp(`/novel/${NOVEL_ID}/session/.+`))
  expect(state.createCount).toBe(1)
  expect(state.bindCount).toBe(1)
  expect(state.prompts).toHaveLength(1)
  expect(state.prompts[0]?.text).toContain("AI 拆章编排")
  expect(state.prompts[0]?.text).toContain(`小说 ID：${NOVEL_ID}`)
  expect(await page.getByText("AI 拆章启动失败。").count()).toBe(0)
})

test("分页后续页非空缺 next 时报告页保留错误原因且不建会话，恢复后点击启动 AI 拆章重试成功", async ({ page }) => {
  let failPage2 = true
  const state = await setupImportAiSplitPage(page, (cursor, limit) => {
    if (cursor === null) {
      return {
        data: Array.from({ length: limit }, (_, i) => ({
          id: `ses_existing_${i}`,
          parentID: null,
          time: { created: i + 1, updated: i + 1 },
        })),
        cursor: { previous: null, next: "page-2" },
      }
    }
    if (failPage2) {
      return {
        data: [{ id: "ses_tail", parentID: null, time: { created: 1, updated: 1 } }],
        cursor: {},
      }
    }
    return { data: [], cursor: {} }
  })

  await importAiBookToReport(page)

  await expect(page).toHaveURL(/\/novel\/import/)
  await expect(page.getByText(BOOK_TITLE, { exact: true })).toBeVisible()
  await expect(page.getByText("AI 拆章启动失败。")).toBeVisible()
  await expect(page.getByText("Invalid session cursor: missing next", { exact: true })).toBeVisible()
  const retryButton = page.getByRole("button", { name: "启动 AI 拆章" })
  await expect(retryButton).toBeEnabled()
  expect(state.createCount).toBe(0)
  expect(state.bindCount).toBe(0)
  expect(state.prompts).toHaveLength(0)

  failPage2 = false
  await retryButton.click()

  await expect(page).toHaveURL(new RegExp(`/novel/${NOVEL_ID}/session/.+`))
  expect(state.createCount).toBe(1)
  expect(state.bindCount).toBe(1)
  expect(state.prompts).toHaveLength(1)
  expect(state.prompts[0]?.text).toContain("AI 拆章编排")
})

test("AI 拆章强制按字数范围复选框：默认未勾选禁用输入，勾选与改范围重分析后 apply 携带新参数", async ({ page }) => {
  const state = await setupImportAiSplitPage(page, () => ({
    data: [],
    cursor: { previous: null, next: null },
  }))

  await page.goto(`/${base64Encode(directory)}/novel/import`)
  await page.setInputFiles('input[type="file"]', {
    name: `${BOOK_TITLE}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from("第一章 起点\n\n正文内容。"),
  })
  await page.locator('select:has(option[value="ai"])').selectOption("ai")

  const forceInput = page.getByLabel("强制按字数范围拆章")
  const forceLabel = page.locator('label[data-slot="switch-label"]', { hasText: "强制按字数范围拆章" })
  const rangeInputs = page.locator('input[type="number"]')
  await expect(forceLabel).toBeVisible()
  await expect(forceInput).not.toBeChecked()
  await expect(page.getByText("每章字数", { exact: true })).toBeVisible()
  await expect(rangeInputs).toHaveCount(2)
  await expect(rangeInputs.nth(0)).toBeDisabled()
  await expect(rangeInputs.nth(1)).toBeDisabled()

  await page.getByRole("button", { name: "开始解析" }).click()
  const confirmButton = page.getByRole("button", { name: "确认导入" })
  await expect(confirmButton).toBeVisible()

  await expect(forceLabel).toBeVisible()
  await expect(forceInput).not.toBeChecked()
  await expect(rangeInputs.nth(0)).toBeDisabled()
  await expect(rangeInputs.nth(1)).toBeDisabled()
  await expect(page.getByText("第一章 起点", { exact: true })).toHaveCount(0)
  expect(state.analyzeBodies).toHaveLength(1)
  expect(state.analyzeBodies[0]?.splitMode).toBe("ai")
  expect(state.analyzeBodies[0]?.forceSplitRange).toBe(false)
  expect(state.analyzeBodies[0]?.splitRange).toEqual({ min: 2000, max: 3000 })

  await forceLabel.click()
  await expect(forceInput).toBeChecked()
  await expect(rangeInputs.nth(0)).toBeEnabled()
  await expect(rangeInputs.nth(1)).toBeEnabled()
  await expect.poll(() => state.analyzeBodies.length).toBe(2)
  expect(state.analyzeBodies[1]?.forceSplitRange).toBe(true)
  expect(state.analyzeBodies[1]?.splitRange).toEqual({ min: 2000, max: 3000 })
  await expect(confirmButton).toBeEnabled()

  await rangeInputs.nth(0).fill("1800")
  await rangeInputs.nth(0).blur()
  await expect.poll(() => state.analyzeBodies.length).toBe(3)
  expect(state.analyzeBodies[2]?.forceSplitRange).toBe(true)
  expect(state.analyzeBodies[2]?.splitRange).toEqual({ min: 1800, max: 3000 })
  await expect(confirmButton).toBeEnabled()

  await confirmButton.click()
  await expect(page).toHaveURL(new RegExp(`/novel/${NOVEL_ID}/session/.+`))
  expect(state.applyBodies).toHaveLength(1)
  expect(state.applyBodies[0]?.splitMode).toBe("ai")
  expect(state.applyBodies[0]?.forceSplitRange).toBe(true)
  expect(state.applyBodies[0]?.splitRange).toEqual({ min: 1800, max: 3000 })
  expect(state.applyBodies[0]?.previewToken).toBe("tok_force_1800_3000")
  expect(state.prompts[0]?.text).toContain("强制按字数范围拆章")
  expect(state.prompts[0]?.text).toContain("1800")
})

test("强制范围重分析期间控件禁用防参数漂移，返回文件页改参数不自动抢跑解析", async ({ page }) => {
  let releaseSecond: () => void = () => {}
  let markSecondStarted: () => void = () => {}
  const secondStarted = new Promise<void>((resolve) => {
    markSecondStarted = resolve
  })
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve
  })
  const state = await setupImportAiSplitPage(
    page,
    () => ({ data: [], cursor: { previous: null, next: null } }),
    {
      beforeAnalyzeRespond: async (callIndex) => {
        if (callIndex !== 2) return
        markSecondStarted()
        await secondGate
      },
    },
  )

  await page.goto(`/${base64Encode(directory)}/novel/import`)
  await page.setInputFiles('input[type="file"]', {
    name: `${BOOK_TITLE}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from("第一章 起点\n\n正文内容。"),
  })
  await page.locator('select:has(option[value="ai"])').selectOption("ai")
  await page.getByRole("button", { name: "开始解析" }).click()
  const confirmButton = page.getByRole("button", { name: "确认导入" })
  await expect(confirmButton).toBeVisible()
  expect(state.analyzeBodies).toHaveLength(1)

  const forceInput = page.getByLabel("强制按字数范围拆章")
  const forceLabel = page.locator('label[data-slot="switch-label"]', { hasText: "强制按字数范围拆章" })
  const rangeInputs = page.locator('input[type="number"]')

  await forceLabel.click()
  await secondStarted
  await expect(forceInput).toBeChecked()
  await expect(forceInput).toBeDisabled()
  await expect(rangeInputs.nth(0)).toBeDisabled()
  await expect(rangeInputs.nth(1)).toBeDisabled()
  await expect(confirmButton).toBeDisabled()

  releaseSecond()
  await expect(confirmButton).toBeEnabled()
  await expect(forceInput).toBeEnabled()
  await expect(rangeInputs.nth(0)).toBeEnabled()
  expect(state.analyzeBodies).toHaveLength(2)

  await page.getByRole("button", { name: "返回", exact: true }).click()
  await expect(page.getByRole("button", { name: "开始解析" })).toBeVisible()
  await rangeInputs.nth(0).fill("1600")
  await rangeInputs.nth(0).blur()
  await forceLabel.click()
  await expect(forceInput).not.toBeChecked()
  await page.waitForTimeout(200)
  expect(state.analyzeBodies).toHaveLength(2)
  await expect(page.getByRole("button", { name: "开始解析" })).toBeVisible()

  await page.getByRole("button", { name: "开始解析" }).click()
  await expect(confirmButton).toBeVisible()
  expect(state.analyzeBodies).toHaveLength(3)
  expect(state.analyzeBodies[2]?.forceSplitRange).toBe(false)
  expect(state.analyzeBodies[2]?.splitRange).toEqual({ min: 1600, max: 3000 })
})
