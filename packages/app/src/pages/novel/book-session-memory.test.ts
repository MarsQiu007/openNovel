import { afterEach, describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/solid-query"
import { base64Encode } from "@opennovel-ai/core/util/encode"
import { novelKeys, type NovelSessionOption } from "@/context/novel-queries"
import {
  bookSessionMemoryVersion,
  clearBookSessionMemory,
  hydrateBookSessionMemory,
  recallBookSession,
  registerWorkspaceQueryClient,
  rememberBookSession,
  resolveBookTabHref,
  resolveBookTabNavigation,
  resolveBookTabTarget,
  subscribeBookBoundSessions,
} from "./book-session-memory"

const dir = "/home/user/TabBooks"
const encodedDir = base64Encode(dir)
const server = "local\nhttp://localhost:4096"
const remote = "remote\nhttp://localhost:4097"
const bookA = { server, dir: encodedDir, novelID: "novel-a" }
const bookB = { server, dir: encodedDir, novelID: "novel-b" }

function session(sessionID: string, updatedAt: number, children: NovelSessionOption["children"] = []): NovelSessionOption {
  return { sessionID, title: sessionID, updatedAt, children }
}

function child(sessionID: string, updatedAt = 1): NovelSessionOption["children"][number] {
  return { sessionID, title: sessionID, updatedAt, children: [] }
}

afterEach(() => {
  clearBookSessionMemory()
})

describe("resolveBookTabTarget 标签直达目标解析", () => {
  test("记忆会话在主会话集合内命中时直达记忆会话", () => {
    const cached = [session("ses_old", 10), session("ses_remembered", 5)]
    expect(resolveBookTabTarget(cached, "ses_remembered")).toBe("ses_remembered")
  })

  test("记忆会话为子代理会话时同样命中直达", () => {
    const cached = [session("ses_main", 10, [child("ses_sub", 8)])]
    expect(resolveBookTabTarget(cached, "ses_sub")).toBe("ses_sub")
  })

  test("记忆会话已不在集合内时回落最近活跃主会话", () => {
    const cached = [session("ses_old", 10), session("ses_latest", 30)]
    expect(resolveBookTabTarget(cached, "ses_archived")).toBe("ses_latest")
  })

  test("无记忆时回落最近活跃主会话", () => {
    const cached = [session("ses_old", 10), session("ses_latest", 30)]
    expect(resolveBookTabTarget(cached, undefined)).toBe("ses_latest")
  })

  test("缓存缺失或空集合时返回 null（交由首帧门处理）", () => {
    expect(resolveBookTabTarget(undefined, "ses_any")).toBeNull()
    expect(resolveBookTabTarget([], "ses_any")).toBeNull()
  })

  test("直达地址拼接会话段，回退地址保持书籍基础地址", () => {
    const cached = [session("ses_a", 10)]
    expect(resolveBookTabHref(bookA, cached, "ses_a")).toBe(`/${encodedDir}/novel/novel-a/session/ses_a`)
    expect(resolveBookTabHref(bookA, undefined, "ses_a")).toBe(`/${encodedDir}/novel/novel-a`)
    expect(resolveBookTabHref(bookA, [], undefined)).toBe(`/${encodedDir}/novel/novel-a`)
  })
})

describe("book-session-memory 运行期记忆与缓存桥接", () => {
  test("记忆按服务与目录隔离，互不串书", () => {
    rememberBookSession(bookA, "ses_a_local")
    rememberBookSession({ ...bookA, server: remote }, "ses_a_remote")
    rememberBookSession({ ...bookA, dir: base64Encode("/home/user/Other") }, "ses_a_other")
    rememberBookSession(bookB, "ses_b_local")

    expect(recallBookSession(bookA)).toBe("ses_a_local")
    expect(recallBookSession({ ...bookA, server: remote })).toBe("ses_a_remote")
    expect(recallBookSession({ ...bookA, dir: base64Encode("/home/user/Other") })).toBe("ses_a_other")
    expect(recallBookSession(bookB)).toBe("ses_b_local")
  })

  test("存档水合填充缺失记忆，但不覆盖运行期内已更新的记忆", () => {
    rememberBookSession(bookA, "ses_fresh")
    hydrateBookSessionMemory(
      { server, directory: dir },
      { "novel-a": { sessionId: "ses_stale" }, "novel-b": { sessionId: "ses_b_saved" }, "novel-c": {} },
    )
    expect(recallBookSession(bookA)).toBe("ses_fresh")
    expect(recallBookSession(bookB)).toBe("ses_b_saved")
    expect(recallBookSession({ ...bookA, novelID: "novel-c" })).toBeUndefined()
  })

  test("注册 QueryClient 后导航解析读取对应书缓存，卸载注册后回退基础地址", () => {
    const client = new QueryClient()
    client.setQueryData(novelKeys["bound-sessions"](dir, "novel-a"), [session("ses_a", 10)])
    client.setQueryData(novelKeys["bound-sessions"](dir, "novel-b"), [session("ses_b", 20)])
    rememberBookSession(bookB, "ses_b")

    const dispose = registerWorkspaceQueryClient(client)
    expect(resolveBookTabNavigation(bookA)).toBe(`/${encodedDir}/novel/novel-a/session/ses_a`)
    expect(resolveBookTabNavigation(bookB)).toBe(`/${encodedDir}/novel/novel-b/session/ses_b`)
    // 跨目录同书 ID 不命中当前缓存
    expect(resolveBookTabNavigation({ ...bookA, dir: base64Encode("/home/user/Other") })).toBe(
      `/${base64Encode("/home/user/Other")}/novel/novel-a`,
    )

    dispose()
    expect(resolveBookTabNavigation(bookA)).toBe(`/${encodedDir}/novel/novel-a`)
  })

  test("重复注册时旧清理函数不误清新注册", () => {
    const first = new QueryClient()
    const second = new QueryClient()
    second.setQueryData(novelKeys["bound-sessions"](dir, "novel-a"), [session("ses_second", 10)])
    const disposeFirst = registerWorkspaceQueryClient(first)
    registerWorkspaceQueryClient(second)
    disposeFirst()
    expect(resolveBookTabNavigation(bookA)).toBe(`/${encodedDir}/novel/novel-a/session/ses_second`)
  })

  test("订阅绑定会话缓存不覆盖共享 Query 的 queryFn，也不触发额外拉取", async () => {
    const client = new QueryClient()
    const key = novelKeys["bound-sessions"](dir, "novel-a")
    const realFetch = async () => [session("ses_real", 10)]
    await client.fetchQuery({ queryKey: key, queryFn: realFetch })
    const cachedQuery = client.getQueryCache().find({ queryKey: key })!

    const seen: Array<readonly NovelSessionOption[] | undefined> = []
    const dispose = subscribeBookBoundSessions(client, bookA, (list) => seen.push(list))
    expect(cachedQuery.options.queryFn).toBe(realFetch)
    expect(seen.at(-1)?.[0]?.sessionID).toBe("ses_real")

    // 失效重拉仍执行真实 queryFn，不会误执行占位函数写入假空列表
    await client.invalidateQueries({ queryKey: key })
    expect(cachedQuery.options.queryFn).toBe(realFetch)
    expect(client.getQueryData<NovelSessionOption[]>(key)?.[0]?.sessionID).toBe("ses_real")

    client.setQueryData(key, [session("ses_updated", 20)])
    expect(seen.at(-1)?.[0]?.sessionID).toBe("ses_updated")
    dispose()
    client.setQueryData(key, [session("ses_after_dispose", 30)])
    expect(seen.at(-1)?.[0]?.sessionID).toBe("ses_updated")
  })

  test("记忆变更递增版本号，相同值重复写入不重复触发", () => {
    const initial = bookSessionMemoryVersion()
    rememberBookSession(bookA, "ses_v1")
    expect(bookSessionMemoryVersion()).toBe(initial + 1)
    rememberBookSession(bookA, "ses_v1")
    expect(bookSessionMemoryVersion()).toBe(initial + 1)
    hydrateBookSessionMemory({ server, directory: dir }, { "novel-b": { sessionId: "ses_v2" } })
    expect(bookSessionMemoryVersion()).toBe(initial + 2)
  })
})
