import { describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/solid-query"
import { createSignal } from "solid-js"
import {
  createNovelInvalidator,
  createBoundSessionsInvalidator,
  isNovelLiveKey,
  refreshNovelBoundSessionIds,
  shouldInvalidateNovelSessionUpdate,
} from "./novel-live"

const directory = "C:/Novels/Live"

describe("isNovelLiveKey", () => {
  test("命中本目录本小说的读取族 key（含 bound-sessions）", () => {
    expect(isNovelLiveKey(["novel", "detail", directory, "book-a"], directory, "book-a")).toBe(true)
    expect(isNovelLiveKey(["novel", "bound-sessions", directory, "book-a"], directory, "book-a")).toBe(true)
  })

  test("单章正文/版本/批注也随事件失效；目录、小说不匹配的 key 不失效", () => {
    expect(isNovelLiveKey(["novel", "chapter", directory, "book-a", "ch-1"], directory, "book-a")).toBe(true)
    expect(
      isNovelLiveKey(["novel", "chapter-versions", directory, "book-a", "ch-1"], directory, "book-a"),
    ).toBe(true)
    expect(isNovelLiveKey(["novel", "annotations", directory, "book-a", "chapter", "ch-1"], directory, "book-a")).toBe(
      true,
    )
    expect(isNovelLiveKey(["novel", "detail", "C:/Other", "book-a"], directory, "book-a")).toBe(false)
    expect(isNovelLiveKey(["novel", "detail", directory, "book-b"], directory, "book-a")).toBe(false)
    expect(isNovelLiveKey(["session", directory, "book-a"], directory, "book-a")).toBe(false)
  })
})

describe("shouldInvalidateNovelSessionUpdate", () => {
  test("绑定会话的标题更新立即失效书内会话列表", () => {
    const bound = new Set(["ses-bound"])
    const updated = { type: "session.next.updated", properties: { sessionID: "ses-bound", title: "撰写" } }

    expect(shouldInvalidateNovelSessionUpdate(updated, bound)).toBe(true)
    expect(shouldInvalidateNovelSessionUpdate(updated, new Set(["ses-other"]))).toBe(false)
    expect(
      shouldInvalidateNovelSessionUpdate(
        { type: "session.next.text.delta", properties: { sessionID: "ses-bound" } },
        bound,
      ),
    ).toBe(false)
  })

  test("未绑定后代的归档与解归档也要求定向刷新书内会话树", () => {
    for (const archived of [100, null]) {
      expect(
        shouldInvalidateNovelSessionUpdate(
          { type: "session.next.updated", properties: { sessionID: "ses-unbound", archived } },
          new Set(),
        ),
      ).toBe(true)
    }
    expect(
      shouldInvalidateNovelSessionUpdate(
        { type: "session.next.updated", properties: { sessionID: "ses-unbound", title: "标题" } },
        new Set(),
      ),
    ).toBe(false)
  })
})

describe("createNovelInvalidator", () => {
  test("每次调用按当前位置失效：切书后命中新书、不再命中旧书", async () => {
    const queryClient = new QueryClient()
    const [current, setCurrent] = createSignal("book-a")
    const invalidate = createNovelInvalidator({
      queryClient,
      directory: () => directory,
      novelID: current,
    })

    const keyA = ["novel", "detail", directory, "book-a"] as const
    const keyB = ["novel", "detail", directory, "book-b"] as const

    // 阶段一：停在 book-a 时失效只命中 A
    queryClient.setQueryData(keyA, { id: "book-a" })
    queryClient.setQueryData(keyB, { id: "book-b" })
    await invalidate()
    expect(queryClient.getQueryState(keyA)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(keyB)?.isInvalidated).toBe(false)

    // 阶段二：切到 book-b 后清缓存重种，失效只命中 B——作用域随 accessor 移动
    queryClient.clear()
    queryClient.setQueryData(keyA, { id: "book-a" })
    queryClient.setQueryData(keyB, { id: "book-b" })
    setCurrent("book-b")
    await invalidate()
    expect(queryClient.getQueryState(keyB)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(keyA)?.isInvalidated).toBe(false)
  })
})

describe("createBoundSessionsInvalidator", () => {
  test("归档变化只失效当前书 bound-sessions，不做全小说 broad invalidation", async () => {
    const queryClient = new QueryClient()
    const invalidate = createBoundSessionsInvalidator({
      queryClient,
      directory: () => directory,
      novelID: () => "book-a",
    })
    const boundKey = ["novel", "bound-sessions", directory, "book-a"] as const
    const detailKey = ["novel", "detail", directory, "book-a"] as const
    const otherKey = ["novel", "bound-sessions", directory, "book-b"] as const
    queryClient.setQueryData(boundKey, [])
    queryClient.setQueryData(detailKey, { id: "book-a" })
    queryClient.setQueryData(otherKey, [])

    await invalidate()

    expect(queryClient.getQueryState(boundKey)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(false)
    expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false)
  })
})

describe("refreshNovelBoundSessionIds", () => {
  test("绑定读取失败跳过本轮并保留既有归属过滤", async () => {
    const bound = new Set(["ses-existing"])
    await expect(
      refreshNovelBoundSessionIds({
        list: async () => {
          throw new Error("bindings failed")
        },
        bound,
        novelID: () => "book-a",
      }),
    ).resolves.toBeUndefined()
    expect([...bound]).toEqual(["ses-existing"])
  })

  test("成功读取后仅保留当前书绑定", async () => {
    const bound = new Set(["ses-stale"])
    await refreshNovelBoundSessionIds({
      list: async () => [
        { sessionID: "ses-a", novelID: "book-a", novelTitle: "A" },
        { sessionID: "ses-b", novelID: "book-b", novelTitle: "B" },
      ],
      bound,
      novelID: () => "book-a",
    })
    expect([...bound]).toEqual(["ses-a"])
  })
})
