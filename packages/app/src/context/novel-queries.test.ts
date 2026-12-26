import { describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/solid-query"
import type { Session, SessionV2Info } from "@opennovel-ai/sdk/v2/client"
import {
  boundNovelSessions,
  fetchBoundNovelSessions,
  flattenNovelSessionOptions,
  loadDirectorySessions,
  loadBoundSessionsWithEmptyGuard,
  novelNotFoundAsNull,
  resolveAutoAdoptTarget,
  settleRememberedSession,
  type NovelSessionBinding,
  type NovelSessionOption,
} from "./novel-queries"

function session(id: string, title?: string, archived?: boolean, parentID?: string): Session {
  return {
    id,
    parentID,
    title: title ?? `会话 ${id}`,
    time: { created: 1, updated: 1, archived: archived ? 1 : undefined },
  } as unknown as Session
}

function v2Session(id: string, parentID?: string): SessionV2Info {
  return {
    id,
    parentID,
    projectID: "project-1",
    location: { directory: "dir-1" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    title: `会话 ${id}`,
    time: { created: 1, updated: 1 },
  } as unknown as SessionV2Info
}

function sessionPage(ids: string[], next?: string | null, previous?: string | null) {
  const cursor =
    next === null
      ? { previous: null, next: null }
      : next === undefined
        ? {}
        : { previous: previous === undefined ? "prev-cursor" : previous, next }
  return {
    data: {
      data: ids.map((id) => v2Session(id)),
      cursor,
    },
  }
}

function binding(sessionID: string, novelID = "novel-1"): NovelSessionBinding {
  return { sessionID, novelID, novelTitle: "测试书籍" }
}

describe("boundNovelSessions", () => {
  test("交集只含该书绑定的会话，未绑定会话不出现", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("s2"), binding("s3", "novel-2")],
      sessions: [session("s1"), session("s2"), session("s3"), session("s4")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1", "s2"])
  })

  test("已归档会话被剔除", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("s2")],
      sessions: [session("s1"), session("s2", undefined, true)],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1"])
  })

  test("列表按绑定顺序排列，跟随绑定关系而非会话列表顺序", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s2"), binding("s1")],
      sessions: [session("s1"), session("s2")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s2", "s1"])
  })

  test("标题取自会话本身", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1", "我的草稿")],
    })
    expect(result[0]?.title).toBe("我的草稿")
  })

  test("指向不存在会话的绑定被剔除", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("ghost")],
      sessions: [session("s1")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1"])
  })

  test("同一会话的重复绑定只出现一次", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("s1")],
      sessions: [session("s1")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1"])
  })

  test("绑定变更后列表跟随刷新：新增绑定即出现在列表", () => {
    const before = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("s2")],
    })
    expect(before.map((item) => item.sessionID)).toEqual(["s1"])

    const after = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("s2")],
      sessions: [session("s1"), session("s2")],
    })
    expect(after.map((item) => item.sessionID)).toEqual(["s1", "s2"])
  })

  test("无绑定时返回空列表", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [],
      sessions: [session("s1")],
    })
    expect(result).toEqual([])
  })

  test("子代理会话不占顶层，归组到其父会话之下", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("sub1"), binding("s2")],
      sessions: [session("s1"), session("sub1", "审查第二章连续性（@auditor subagent）", false, "s1"), session("s2")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1", "s2"])
    expect(result[0]?.children.map((item) => item.sessionID)).toEqual(["sub1"])
    expect(result[0]?.children[0]?.title).toBe("审查第二章连续性（@auditor subagent）")
    expect(result[1]?.children).toEqual([])
  })

  test("孤儿子代理不展示：父会话缺失于会话列表", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("orphan")],
      sessions: [session("s1"), session("orphan", "悬空子代理", false, "ghost-parent")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1"])
    expect(result[0]?.children).toEqual([])
  })

  test("孤儿子代理不展示：父会话已归档", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("s2")],
      sessions: [session("s1", undefined, true), session("sub1", "子代理", false, "s1"), session("s2")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s2"])
    expect(result[0]?.children).toEqual([])
  })

  test("孤儿子代理不展示：父会话未绑定本书", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("sub1")],
      sessions: [session("s1"), session("sub1", "别书的子代理", false, "other-book-main")],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1"])
    expect(result[0]?.children).toEqual([])
  })

  test("已归档子代理被剔除，未归档兄弟保留", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("sub1", "活跃子代理", false, "s1"), session("sub2", "已归档子代理", true, "s1")],
    })
    expect(result[0]?.children.map((item) => item.sessionID)).toEqual(["sub1"])
  })

  test("列表超过默认分页窗口（>50 条）时绑定会话仍完整保留", () => {
    // 模拟 roots+limit 查询返回的完整根会话列表：按 updated 倒序共 60 条，
    // 绑定指向窗口首、中、尾三处，任何一处的绑定都不得丢失（novel-session-list-cutoff 回归）
    const sessions = Array.from({ length: 60 }, (_, i) => session(`s${i}`))
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s59"), binding("s30"), binding("s0")],
      sessions,
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s59", "s30", "s0"])
  })

  test("孙级子代理挂接父级链：任意层级嵌套且后代不要求自身绑定行", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("sub1", "一级子代理", false, "s1"), session("sub2", "孙级子代理", false, "sub1")],
    })
    expect(result[0]?.children.map((item) => item.sessionID)).toEqual(["sub1"])
    expect(result[0]?.children[0]?.children.map((item) => item.sessionID)).toEqual(["sub2"])
  })

  test("嵌套列表排序稳定：主会话按绑定顺序，子节点按会话列表顺序", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s2"), binding("s1")],
      sessions: [
        session("s1"),
        session("sub1-b", "第二子代理", false, "s1"),
        session("sub1-a", "第一子代理", false, "s1"),
        session("s2"),
        session("sub2", "s2 的子代理", false, "s2"),
      ],
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s2", "s1"])
    expect(result[0]?.children.map((item) => item.sessionID)).toEqual(["sub2"])
    expect(result[1]?.children.map((item) => item.sessionID)).toEqual(["sub1-b", "sub1-a"])
  })

  test("孙级孤儿不展示：链中间层缺失", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("sub2", "悬空孙级", false, "ghost-mid")],
    })
    expect(result[0]?.children).toEqual([])
  })

  test("孙级孤儿不展示：中间层已归档导致链断", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("sub1", "已归档中间层", true, "s1"), session("sub2", "孙级子代理", false, "sub1")],
    })
    expect(result[0]?.children).toEqual([])
  })

  test("深层已归档后代被剔除，未归档节点保留", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("sub1", "一级子代理", false, "s1"), session("sub2", "已归档孙级", true, "sub1")],
    })
    expect(result[0]?.children.map((item) => item.sessionID)).toEqual(["sub1"])
    expect(result[0]?.children[0]?.children).toEqual([])
  })

  test("环状 parent 数据不会死循环，也不挂接", () => {
    const result = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [session("s1"), session("cyc-a", "环 a", false, "cyc-b"), session("cyc-b", "环 b", false, "cyc-a")],
    })
    expect(result[0]?.children).toEqual([])
  })
})

describe("resolveAutoAdoptTarget", () => {
  const sessions = [
    { sessionID: "s1", updatedAt: 100 },
    { sessionID: "s2", updatedAt: 300 },
    { sessionID: "s3", updatedAt: 200 },
  ]

  test("记忆会话仍有效：优先恢复记忆而非最近活跃", () => {
    expect(resolveAutoAdoptTarget({ sessions, rememberedSessionID: "s1" })).toBe("s1")
  })

  test("无记忆：回落到最近活跃的绑定会话", () => {
    expect(resolveAutoAdoptTarget({ sessions, rememberedSessionID: undefined })).toBe("s2")
  })

  test("记忆会话已被归档/删除（不在绑定列表）：回落最近活跃", () => {
    expect(resolveAutoAdoptTarget({ sessions, rememberedSessionID: "s-gone" })).toBe("s2")
  })

  test("零绑定会话：返回 null（保持懒创建空态）", () => {
    expect(resolveAutoAdoptTarget({ sessions: [], rememberedSessionID: "s1" })).toBeNull()
  })

  test("记忆指向子代理：在含后代全集合内命中恢复", () => {
    expect(
      resolveAutoAdoptTarget({
        sessions: [{ sessionID: "s1", updatedAt: 100 }],
        allSessions: [
          { sessionID: "s1", updatedAt: 100 },
          { sessionID: "sub1", updatedAt: 50 },
        ],
        rememberedSessionID: "sub1",
      }),
    ).toBe("sub1")
  })

  test("记忆失效回落主会话：即使子代理 updatedAt 更大也不选子代理", () => {
    expect(
      resolveAutoAdoptTarget({
        sessions: [{ sessionID: "s1", updatedAt: 100 }],
        allSessions: [
          { sessionID: "s1", updatedAt: 100 },
          { sessionID: "sub1", updatedAt: 999 },
        ],
        rememberedSessionID: "s-gone",
      }),
    ).toBe("s1")
  })

  test("零主会话返回 null：记忆指向后代也不恢复", () => {
    expect(
      resolveAutoAdoptTarget({
        sessions: [],
        allSessions: [{ sessionID: "sub1", updatedAt: 50 }],
        rememberedSessionID: "sub1",
      }),
    ).toBeNull()
  })
})

describe("settleRememberedSession", () => {
  const options: NovelSessionOption[] = [
    {
      sessionID: "s1",
      title: "主线",
      updatedAt: 100,
      children: [{ sessionID: "sub1", title: "子代理", updatedAt: 50, children: [] }],
    },
    { sessionID: "s2", title: "设定", updatedAt: 300, children: [] },
  ]

  test("记忆会话仍在归属集合中：保持不变", () => {
    expect(settleRememberedSession({ rememberedSessionID: "s1", sessions: options, fetching: false })).toBe("s1")
  })

  test("记忆指向已删除会话：清除记忆（返回 undefined）", () => {
    expect(
      settleRememberedSession({ rememberedSessionID: "s-gone", sessions: options, fetching: false }),
    ).toBeUndefined()
  })

  test("记忆指向仍挂接在树中的子代理：保持不变", () => {
    expect(settleRememberedSession({ rememberedSessionID: "sub1", sessions: options, fetching: false })).toBe("sub1")
  })

  test("集合仍在刷新：暂不清除记忆，避免误清新会话", () => {
    expect(settleRememberedSession({ rememberedSessionID: "s-gone", sessions: options, fetching: true })).toBe("s-gone")
  })

  test("无记忆：保持无记忆", () => {
    expect(settleRememberedSession({ rememberedSessionID: undefined, sessions: options, fetching: false })).toBeUndefined()
  })
})

describe("删除当前会话后的回跳定位", () => {
  test("删除后仍有其他会话：刷新后的集合与清理后的记忆不选中被删除会话", () => {
    const list = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1"), binding("s2")],
      sessions: [session("s2")],
    })
    const remembered = settleRememberedSession({ rememberedSessionID: "s1", sessions: list, fetching: false })
    expect(remembered).toBeUndefined()
    expect(
      resolveAutoAdoptTarget({
        sessions: list,
        allSessions: flattenNovelSessionOptions(list),
        rememberedSessionID: remembered,
      }),
    ).toBe("s2")
  })

  test("删除最后一个会话：定位为空，保持懒创建空态", () => {
    const list = boundNovelSessions({
      novelID: "novel-1",
      bindings: [binding("s1")],
      sessions: [],
    })
    const remembered = settleRememberedSession({ rememberedSessionID: "s1", sessions: list, fetching: false })
    expect(remembered).toBeUndefined()
    expect(
      resolveAutoAdoptTarget({
        sessions: list,
        allSessions: flattenNovelSessionOptions(list),
        rememberedSessionID: remembered,
      }),
    ).toBeNull()
  })
})

describe("flattenNovelSessionOptions", () => {
  test("递归拍平主会话与全部层级后代（深度优先、保持列表顺序）", () => {
    const tree: NovelSessionOption[] = [
      {
        sessionID: "s1",
        title: "主一",
        updatedAt: 1,
        children: [
          {
            sessionID: "sub1",
            title: "子一",
            updatedAt: 2,
            children: [{ sessionID: "sub2", title: "孙一", updatedAt: 3, children: [] }],
          },
        ],
      },
      { sessionID: "s2", title: "主二", updatedAt: 4, children: [] },
    ]
    expect(flattenNovelSessionOptions(tree).map((item) => item.sessionID)).toEqual(["s1", "sub1", "sub2", "s2"])
  })

  test("空列表拍平为空", () => {
    expect(flattenNovelSessionOptions([])).toEqual([])
  })
})

describe("loadDirectorySessions", () => {
  type List = Parameters<typeof loadDirectorySessions>[0]["list"]

  test("完整读取 1001 条，首页过滤未归档，后续页仅携带游标并透传 signal", async () => {
    const controller = new AbortController()
    const calls: unknown[] = []
    const first = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    const list: List = async (query, options) => {
      calls.push({ query, signal: options.signal })
      return "cursor" in query && query.cursor ? sessionPage(["s-1000"], "tail") : sessionPage(first, "page-2")
    }

    const result = await loadDirectorySessions({ list, directory: "dir-1", signal: controller.signal })

    expect(result.map((item) => item.id)).toEqual([...first, "s-1000"])
    expect(calls).toEqual([
      {
        query: { directory: "dir-1", limit: 1000, order: "desc", archived: false },
        signal: controller.signal,
      },
      { query: { cursor: "page-2" }, signal: controller.signal },
    ])
  })

  test("页大小整数倍时多拉一个空页确认结束", async () => {
    const ids = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    const list: List = async (query) =>
      "cursor" in query && query.cursor ? sessionPage([]) : sessionPage(ids, "page-2")

    await expect(loadDirectorySessions({ list, directory: "dir-1" })).resolves.toHaveLength(1000)
  })

  test("首页为空且没有后续游标时返回真实空集合", async () => {
    const list: List = async () => sessionPage([])
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).resolves.toEqual([])
  })

  test.each([
    ["旧版 null 游标", null],
    ["新版省略键", undefined],
  ])("空首页游标为%s时正常返回空数组且只请求一次", async (_label, nextValue) => {
    const calls: unknown[] = []
    const list: List = async (query) => {
      calls.push(query)
      return sessionPage([], nextValue)
    }
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).resolves.toEqual([])
    expect(calls).toEqual([{ directory: "dir-1", limit: 1000, order: "desc", archived: false }])
  })

  test.each([
    ["旧版 null 尾游标", null],
    ["新版省略键尾游标", undefined],
  ])("1000 整数倍后%s空尾页正常返回全部结果且只请求两页", async (_label, tailValue) => {
    const ids = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    let calls = 0
    const list: List = async (query) => {
      calls++
      return "cursor" in query && query.cursor ? sessionPage([], tailValue) : sessionPage(ids, "page-2")
    }
    const result = await loadDirectorySessions({ list, directory: "dir-1" })
    expect(result).toHaveLength(1000)
    expect(calls).toBe(2)
  })

  test("非空页 next 为 null 时仍判定游标异常而不返回截断数组", async () => {
    const list: List = async () => sessionPage(["s-1"], null)
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("cursor")
  })

  test("空页 next 为非字符串数值时仍判定游标异常", async () => {
    const list: List = async () => JSON.parse('{"data":{"data":[],"cursor":{"next":123}}}')
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow(
      "empty, repeated, or cyclic next",
    )
  })

  test("非空短尾页携带游标时作为正常尾页完成", async () => {
    const list: List = async () => sessionPage(["s-1"], "tail")
    const result = await loadDirectorySessions({ list, directory: "dir-1" })
    expect(result.map((item) => item.id)).toEqual(["s-1"])
  })

  test("跨页重复 ID 保持首次出现顺序并去重", async () => {
    const first = Array.from({ length: 1000 }, (_, index) => (index === 0 ? "duplicate" : `s-${index}`))
    const list: List = async (query) =>
      "cursor" in query && query.cursor
        ? sessionPage(["duplicate", "last"], "tail")
        : sessionPage(first, "page-2")

    const result = await loadDirectorySessions({ list, directory: "dir-1" })
    expect(result).toHaveLength(1001)
    expect(result[0]?.id).toBe("duplicate")
    expect(result.at(-1)?.id).toBe("last")
    expect(result.filter((item) => item.id === "duplicate")).toHaveLength(1)
  })

  test("非空页缺失 next 时失败，不把短页当完整集合", async () => {
    const list: List = async () => sessionPage(["partial"])
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("cursor")
  })

  test("空串游标失败", async () => {
    const list: List = async () => sessionPage([], "")
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("cursor")
  })

  test("重复游标失败且不无限请求", async () => {
    let calls = 0
    const ids = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    const list: List = async () => {
      calls++
      return sessionPage(ids, "repeat")
    }

    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("cursor")
    expect(calls).toBe(2)
  })

  test("循环游标失败且不无限请求", async () => {
    let calls = 0
    const ids = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    const cursors = ["a", "b", "a"]
    const list: List = async () => sessionPage(ids, cursors[Math.min(calls++, 2)])

    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("cursor")
    expect(calls).toBe(3)
  })

  test("后续页失败时抛错，不返回首页部分数组", async () => {
    const ids = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    const list: List = async (query) => {
      if ("cursor" in query && query.cursor) throw new Error("second page failed")
      return sessionPage(ids, "page-2")
    }

    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("second page failed")
  })

  test.each([
    ["缺少成功响应", {}],
    ["缺少数据数组", { data: { cursor: {} } }],
    ["缺少分页游标信封", { data: { data: [] } }],
  ])("%s时失败", async (_name, response) => {
    const list: List = async () => response as never
    await expect(loadDirectorySessions({ list, directory: "dir-1" })).rejects.toThrow("page")
  })

  test("请求前已中止时不发起请求", async () => {
    const controller = new AbortController()
    controller.abort(new Error("query aborted"))
    let calls = 0
    const list: List = async () => {
      calls++
      return sessionPage([])
    }

    await expect(
      loadDirectorySessions({ list, directory: "dir-1", signal: controller.signal }),
    ).rejects.toThrow("query aborted")
    expect(calls).toBe(0)
  })

  test("请求期间中止后不继续翻页", async () => {
    const controller = new AbortController()
    const ids = Array.from({ length: 1000 }, (_, index) => `s-${index}`)
    let calls = 0
    const list: List = async () => {
      calls++
      controller.abort(new Error("query aborted"))
      return sessionPage(ids, "page-2")
    }

    await expect(
      loadDirectorySessions({ list, directory: "dir-1", signal: controller.signal }),
    ).rejects.toThrow("query aborted")
    expect(calls).toBe(1)
  })
})

describe("loadBoundSessionsWithEmptyGuard", () => {
  test("空结果重试等待响应 signal，中止后不再发起下一轮", async () => {
    const controller = new AbortController()
    let calls = 0
    const pending = loadBoundSessionsWithEmptyGuard({
      novelID: "novel-1",
      maxAttempts: 4,
      delayMs: 60_000,
      signal: controller.signal,
      fetchOnce: async (signal) => {
        expect(signal).toBe(controller.signal)
        calls++
        setTimeout(() => controller.abort(new Error("retry aborted")), 0)
        return { options: [], bindings: [binding("s1")] }
      },
    })

    await expect(pending).rejects.toThrow("retry aborted")
    expect(calls).toBe(1)
  })

  test("首拉为空但绑定存在（启动窗口期）：重拉至非空，fetcher 调用 2 次", async () => {
    let calls = 0
    const result = await loadBoundSessionsWithEmptyGuard({
      novelID: "novel-1",
      maxAttempts: 4,
      delayMs: 0,
      fetchOnce: async () => {
        calls++
        const sessions = calls < 2 ? [] : [session("s1")]
        const bindings = [binding("s1")]
        return {
          options: boundNovelSessions({ novelID: "novel-1", bindings, sessions }),
          bindings,
        }
      },
    })
    expect(result.map((item) => item.sessionID)).toEqual(["s1"])
    expect(calls).toBe(2)
  })

  test("持续为空（有绑定记录）：恰重拉到 maxAttempts 次后返回空，不无限循环", async () => {
    let calls = 0
    const result = await loadBoundSessionsWithEmptyGuard({
      novelID: "novel-1",
      maxAttempts: 4,
      delayMs: 0,
      fetchOnce: async () => {
        calls++
        const bindings = [binding("s1")]
        return {
          options: boundNovelSessions({ novelID: "novel-1", bindings, sessions: [] }),
          bindings,
        }
      },
    })
    expect(result).toEqual([])
    expect(calls).toBe(4)
  })

  test("真零绑定（无该书记录）：立即返回空，仅拉取 1 次", async () => {
    let calls = 0
    const result = await loadBoundSessionsWithEmptyGuard({
      novelID: "novel-1",
      maxAttempts: 4,
      delayMs: 0,
      fetchOnce: async () => {
        calls++
        return { options: [], bindings: [binding("s1", "novel-2")] }
      },
    })
    expect(result).toEqual([])
    expect(calls).toBe(1)
  })
})

describe("fetchBoundNovelSessions", () => {
  type List = Parameters<typeof fetchBoundNovelSessions>[0]["list"]

  test("首页已有归属会话时仍读取后续页主会话与未绑定后代", async () => {
    const first = ["main-first", ...Array.from({ length: 999 }, (_, index) => `other-${index}`)]
    const list: List = async (query) => {
      if (!("cursor" in query && query.cursor)) return sessionPage(first, "page-2")
      return {
        data: {
          data: [v2Session("main-old"), v2Session("unbound-child", "main-old")],
          cursor: { next: "tail" },
        },
      }
    }

    const result = await fetchBoundNovelSessions({
      novelID: "novel-1",
      directory: "dir-1",
      listBindings: async () => [binding("main-first"), binding("main-old")],
      list,
    })

    expect(result.map((item) => item.sessionID)).toEqual(["main-first", "main-old"])
    expect(result[1]?.children.map((item) => item.sessionID)).toEqual(["unbound-child"])
  })

  test("第二页失败进入查询错误态且不提交首页部分结果", async () => {
    const queryClient = new QueryClient()
    const queryKey = ["test", "bound-sessions"] as const
    const first = Array.from({ length: 1000 }, (_, index) => `other-${index}`)
    const list: List = async (query) => {
      if ("cursor" in query && query.cursor) throw new Error("second page failed")
      return sessionPage(first, "page-2")
    }
    const pending = queryClient.fetchQuery({
      queryKey,
      queryFn: ({ signal }) =>
        fetchBoundNovelSessions({
          novelID: "novel-1",
          directory: "dir-1",
          signal,
          listBindings: async () => [binding("main-old")],
          list,
        }),
    })

    await expect(pending).rejects.toThrow("second page failed")
    expect(queryClient.getQueryState(queryKey)?.status).toBe("error")
    expect(queryClient.getQueryData(queryKey)).toBeUndefined()
  })

  test("绑定响应异常不让查询退化为真实空集合", async () => {
    await expect(
      fetchBoundNovelSessions({
        novelID: "novel-1",
        directory: "dir-1",
        listBindings: async () => null,
        list: async () => sessionPage([]),
      }),
    ).rejects.toThrow("bindings")
  })

  test("绑定请求抛错保留原错误且不返回部分列表", async () => {
    await expect(
      fetchBoundNovelSessions({
        novelID: "novel-1",
        directory: "dir-1",
        listBindings: async () => {
          throw new Error("bindings failed")
        },
        list: async () => sessionPage(["main-first"], "tail"),
      }),
    ).rejects.toThrow("bindings failed")
  })
})

describe("novelNotFoundAsNull", () => {
  const notFound = new Error("Request failed", {
    cause: {
      status: 404,
      body: { name: "NovelNotFoundError", data: { message: "小说不存在", novelId: "nov_missing" } },
    },
  })
  const serverError = new Error("Request failed", {
    cause: { status: 500, body: { name: "ServerError", data: { message: "database unavailable" } } },
  })

  test("keeps a successful novel payload unchanged", async () => {
    const novel = { id: "nov_1" }
    let requested = false
    await expect(novelNotFoundAsNull(() => {
      requested = true
      return Promise.resolve(novel)
    })).resolves.toBe(novel)
    expect(requested).toBe(true)
  })

  test("normalizes a detail or binding NotFound as null", async () => {
    let requested = false
    await expect(novelNotFoundAsNull(() => {
      requested = true
      return Promise.reject(notFound)
    })).resolves.toBeNull()
    expect(requested).toBe(true)
  })

  test("rethrows errors other than novel NotFound", async () => {
    await expect(novelNotFoundAsNull(() => Promise.reject(serverError))).rejects.toBe(serverError)
  })
})
