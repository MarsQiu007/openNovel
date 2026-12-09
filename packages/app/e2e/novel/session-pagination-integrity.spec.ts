import { expect, test, type Page } from "@playwright/test"
import { base64Encode } from "@opennovel-ai/core/util/encode"
import { mockOpenNovelServer, type MockSession } from "../utils/mock-server"
import { mockNovelWorkspaceAPIs } from "../utils/novel-workspace"
import { installSseTransport } from "../utils/sse-transport"
import { v2Event, type V2SseFrame } from "../utils/v2-fixture"
import { APP_READY_TIMEOUT } from "../utils/waits"

const directory = "/home/user/PaginatedBook"
const novelID = "novel-e2e-paginated-book"
const firstID = "ses_paginated_first"
const lateID = "ses_paginated_late"
const childID = "ses_paginated_child"
const activeChildID = "ses_paginated_active_child"
const firstTitle = "首页主会话"
const lateTitle = "后续页主会话"
const childTitle = "后续页完成子代理"
const activeChildTitle = "活动后代保持可见"
const workspaceURL = `/${base64Encode(directory)}/novel/${novelID}`
const now = 1700000000000

type PageRequest = { offset: number; size: number; archived: string | null; cursorOnly: boolean }
type State = {
  archived: Set<string>
  failSecondPage: boolean
  pages: PageRequest[]
  archivedResponses: number
}

function createState(): State {
  return { archived: new Set(["ses_paginated_archived_noise"]), failSecondPage: false, pages: [], archivedResponses: 0 }
}

function session(id: string, title: string, index: number, parentID?: string): MockSession {
  return {
    id,
    title,
    parentID,
    projectID: "proj-paginated-book",
    directory,
    version: "dev",
    time: { created: now + index, updated: now + index },
  }
}

function createSessions() {
  const active = Array.from({ length: 997 }, (_, index) =>
    session(`ses_paginated_filler_${index}`, `未绑定 ${index}`, index),
  )
  return [
    session("ses_paginated_archived_noise", "归档记录不参与分页", -1),
    session(firstID, firstTitle, 0),
    ...active,
    session(childID, childTitle, 999, lateID),
    session(activeChildID, activeChildTitle, 1000, lateID),
    session(lateID, lateTitle, 1001),
  ]
}

function payload(record: MockSession, state: State, rejectArchived: boolean) {
  const value = record.time && typeof record.time === "object" ? record.time : {}
  const time = {
    created: "created" in value && typeof value.created === "number" ? value.created : 0,
    updated: "updated" in value && typeof value.updated === "number" ? value.updated : 0,
  }
  const archived = state.archived.has(record.id)
  if (archived && rejectArchived) state.archivedResponses++
  return {
    id: record.id,
    parentID: record.parentID,
    projectID: "proj-paginated-book",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { ...time, ...(archived ? { archived: now + 5000 } : {}) },
    title: record.title,
    location: { directory },
  }
}

async function installSessionPages(page: Page, state: State, sessions: MockSession[]) {
  const cursors = new Map<string, { offset: number; limit: number; archived: boolean | undefined }>()
  let sequence = 0
  await page.route(/\/api\/session(?:\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    const url = new URL(route.request().url())
    const token = url.searchParams.get("cursor")
    const previous = token ? cursors.get(token) : undefined
    if (token && !previous)
      return route.fulfill({ status: 400, contentType: "application/json", body: '{"error":"bad cursor"}' })
    const archivedParam = url.searchParams.get("archived")
    const archived = previous ? previous.archived : archivedParam === null ? undefined : archivedParam === "true"
    const limit = previous?.limit ?? Number(url.searchParams.get("limit") ?? 1000)
    const offset = previous?.offset ?? 0
    const visible = sessions.filter((item) => {
      const isArchived = state.archived.has(item.id)
      return archived === undefined || isArchived === archived
    })
    if (offset === 1000 && state.failSecondPage) {
      return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"second page failed"}' })
    }
    const items = visible.slice(offset, offset + limit)
    state.pages.push({
      offset,
      size: items.length,
      archived: previous ? null : archivedParam,
      cursorOnly: previous !== undefined,
    })
    const body = items.map((item) => payload(item, state, archived === false))
    const next = body.length > 0 ? `paginated_${++sequence}` : undefined
    if (next) cursors.set(next, { offset: offset + limit, limit, archived })
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ data: body, cursor: next ? { next } : {} }),
    })
  })
}

async function setup(page: Page, state: State, remembered = true) {
  const sessions = createSessions()
  await mockOpenNovelServer(page, {
    sessions,
    provider: { id: "opennovel", model: "gpt-4", provider: "opennovel" },
    directory,
    project: { id: "proj-paginated-book", directory },
    v2Active: { [activeChildID]: { busy: true } },
    v2WorkRun: (sessionID) =>
      sessionID === lateID
        ? {
            id: "wr_paginated_late",
            sessionID: lateID,
            goal: "后续页未完成工作队列",
            status: "paused",
            progressNote: "第 2 单元等待继续",
            continuationCount: 0,
            noProgressCount: 0,
            timeCreated: "2026-12-09T00:00:00.000Z",
            timeUpdated: "2026-12-09T00:00:00.000Z",
            items: [
              { seq: 1, title: "已完成单元", status: "done" },
              { seq: 2, title: "未完成单元保持可读", status: "in_progress" },
            ],
          }
        : null,
  })
  await mockNovelWorkspaceAPIs(page, { directory, novelID, boundSessionIDs: [firstID, lateID] })
  await installSessionPages(page, state, sessions)
  await page.addInitScript(
    ({ novelID, lateID, remembered }) => {
      localStorage.setItem(
        "opennovel.global.dat:novel.workspace.state.v1",
        JSON.stringify({ [novelID]: remembered ? { sessionId: lateID } : {} }),
      )
      localStorage.setItem(
        "opennovel.global.dat:novel.workspace.layout.v1",
        JSON.stringify({ railPanel: "chat", railWidth: 1100 }),
      )
    },
    { novelID, lateID, remembered },
  )
}

async function openSwitcher(page: Page) {
  const trigger = page.getByRole("button", { name: "Novel sessions" })
  await expect(trigger).toBeVisible({ timeout: APP_READY_TIMEOUT })
  await trigger.click()
  const menu = page.locator('[data-component="menu-v2-content"]')
  await expect(menu).toBeVisible()
  return menu
}

test.use({ viewport: { width: 1440, height: 900 } })

test("1001 条元数据跨页恢复按书记忆、完整归属树与 paused WorkRun", async ({ page }) => {
  const state = createState()
  await setup(page, state)
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "POST") return
    const path = new URL(request.url()).pathname
    if (path === "/api/session" || path.endsWith("/prompt") || path.includes("provider")) writes.push(path)
  })

  await page.goto(workspaceURL, { waitUntil: "load" })
  await expect(page).toHaveURL(new RegExp(`/novel/${novelID}/session/${lateID}$`), { timeout: 15_000 })
  await expect(page.locator('[data-component="session-workrun-dock"]')).toHaveAttribute("data-status", "paused")
  await expect(page.locator('[data-slot="session-workrun-goal"]')).toHaveText("后续页未完成工作队列")
  await expect(page.locator('[data-slot="session-workrun-status"]')).toContainText("Paused · 1/2")
  await expect(page.locator('[data-slot="session-workrun-items"] > li')).toHaveCount(2)

  const menu = await openSwitcher(page)
  await expect(menu.getByRole("menuitemradio", { name: firstTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio", { name: lateTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio", { name: childTitle })).toBeVisible()
  const active = menu.getByRole("menuitemradio", { name: activeChildTitle })
  await expect(active).toBeVisible()
  await expect(active.locator('[data-action="novel-switcher-working-dot"]')).toBeVisible()
  await expect(menu.getByRole("menuitemradio")).toHaveCount(4)
  await expect(menu.getByRole("menuitemradio", { name: /未绑定/ })).toHaveCount(0)
  await expect(menu.getByRole("menuitemradio", { name: "归档记录不参与分页" })).toHaveCount(0)

  expect(state.pages.some((entry) => entry.offset === 0 && entry.size === 1000 && entry.archived === "false")).toBe(
    true,
  )
  expect(state.pages.some((entry) => entry.offset === 1000 && entry.size === 1 && entry.cursorOnly)).toBe(true)
  expect(state.archivedResponses).toBe(0)
  expect(writes).toEqual([])
})

test("第二页失败保留原记忆与失败占位，手动重试前不误跳、不懒建、不显示部分树", async ({ page }) => {
  const state = createState()
  state.failSecondPage = true
  await setup(page, state)
  let creates = 0
  await page.route(/\/api\/session$/, (route) => {
    if (route.request().method() === "POST") creates++
    return route.fallback()
  })

  await page.goto(workspaceURL, { waitUntil: "load" })
  const trigger = page.getByRole("button", { name: "Novel sessions" })
  await expect(trigger).toContainText("会话列表加载失败", { timeout: 20_000 })
  await expect(page).toHaveURL(new RegExp(`/novel/${novelID}$`))
  await expect(page.getByRole("button", { name: "重试" }).first()).toBeVisible()
  await expect(page.getByRole("menuitemradio")).toHaveCount(0)
  expect(creates).toBe(0)
  const remembered = await page.evaluate((novelID) => {
    const raw = localStorage.getItem("opennovel.global.dat:novel.workspace.state.v1")
    if (!raw) return undefined
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return undefined
    const book = Reflect.get(parsed, novelID)
    if (!book || typeof book !== "object") return undefined
    const sessionId = Reflect.get(book, "sessionId")
    return typeof sessionId === "string" ? sessionId : undefined
  }, novelID)
  expect(remembered).toBe(lateID)

  state.failSecondPage = false
  await page.getByRole("button", { name: "重试" }).first().click()
  await expect(page).toHaveURL(new RegExp(`/novel/${novelID}/session/${lateID}$`), { timeout: 15_000 })
  expect(creates).toBe(0)
  const menu = await openSwitcher(page)
  await expect(menu.getByRole("menuitemradio")).toHaveCount(4)
})

test("完成子代理归档后移出未归档树，当前路由仍可读，续用与活动祖先链重新可见", async ({ page }) => {
  const state = createState()
  const transport = await installSseTransport<V2SseFrame>(page, {
    server: `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`,
    retry: 20,
  })
  await setup(page, state, false)
  await page.goto(`${workspaceURL}/session/${childID}`, { waitUntil: "load" })
  await expect(page.getByText("Subagent sessions cannot be prompted.")).toBeVisible({ timeout: APP_READY_TIMEOUT })
  const menu = await openSwitcher(page)
  await expect(menu.getByRole("menuitemradio", { name: childTitle })).toBeVisible()

  state.archived.add(childID)
  await transport.send(
    v2Event(directory, "session.next.updated", { timestamp: Date.now(), sessionID: childID, archived: now + 6000 }),
  )
  await expect(menu.getByRole("menuitemradio", { name: childTitle })).toHaveCount(0)
  await expect(menu.getByRole("menuitemradio", { name: lateTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio", { name: activeChildTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio")).toHaveCount(3)
  await expect(page).toHaveURL(new RegExp(`/novel/${novelID}/session/${childID}$`))
  await expect(page.getByText("Subagent sessions cannot be prompted.")).toBeVisible()

  state.archived.delete(childID)
  await transport.send(
    v2Event(directory, "session.next.updated", { timestamp: Date.now(), sessionID: childID, archived: null }),
  )
  await expect(menu.getByRole("menuitemradio", { name: childTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio", { name: lateTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio", { name: activeChildTitle })).toBeVisible()
  await expect(menu.getByRole("menuitemradio")).toHaveCount(4)
  expect(state.archivedResponses).toBe(0)
})
