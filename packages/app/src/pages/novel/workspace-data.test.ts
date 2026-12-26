import { describe, expect, test } from "bun:test"
import {
  createAndBindSession,
  currentModelRef,
  findBoundNovelSession,
  formatRejectionRewritePrompt,
  interruptBoundNovelSession,
  openBoundNovelSession,
  sendNovelSessionInstruction,
} from "./workspace-data"
import type { useLocal } from "@/context/local"
import type { useNovel } from "@/context/novel"
import type { useSDK } from "@/context/sdk"
import type { useBindSession } from "@/context/novel-queries"

type Deps = {
  calls: string[]
  listArgs: unknown[]
  createArgs: unknown[]
  sdk: ReturnType<typeof useSDK>
  novel: ReturnType<typeof useNovel>
  bindSession: ReturnType<typeof useBindSession>
}

function createDeps(
  opts: {
    failAt?: "create" | "bind" | "bindings"
    boundSessionID?: string
    sessions?: unknown[]
    sessionsByPage?: unknown[][]
    failListPage?: number
    bindingResponse?: unknown
    emptyNextNull?: boolean
    includeCreatedInList?: boolean
    failPromptsBeforeSuccess?: number
    listImpl?: (args: unknown, callIndex: number) => unknown
  } = {},
): Deps {
  const calls: string[] = []
  const listArgs: unknown[] = []
  const createArgs: unknown[] = []
  const boundRecords: { novelID: string; sessionID: string }[] = opts.boundSessionID
    ? [{ novelID: "novel-1", sessionID: opts.boundSessionID }]
    : []
  const createdList: { id: string; parentID: null; time: { archived: boolean } }[] = []
  let promptAttempts = 0
  const novel = {
    listSessionBindings: async () => {
      if (opts.failAt === "bindings") throw new Error("bindings failed")
      if ("bindingResponse" in opts) return opts.bindingResponse
      return [...boundRecords]
    },
  } as unknown as ReturnType<typeof useNovel>
  const bindSession = {
    mutateAsync: async (input: { novelID: string; sessionID: string }) => {
      calls.push(`bind:${input.novelID}:${input.sessionID}`)
      if (opts.failAt === "bind") throw new Error("bind failed")
      boundRecords.push({ novelID: input.novelID, sessionID: input.sessionID })
    },
  } as unknown as ReturnType<typeof useBindSession>
  const sdk = (() => ({
    directory: "dir-1",
    client: {
      v2: {
        session: {
          list: async (args?: unknown) => {
            listArgs.push(args)
            const page = listArgs.length
            if (opts.failListPage === page) throw new Error(`list page ${page} failed`)
            if (opts.listImpl) return opts.listImpl(args, page)
            const pages = opts.sessionsByPage ?? [
              opts.sessions ??
                (opts.includeCreatedInList
                  ? [...createdList]
                  : opts.boundSessionID
                    ? [{ id: opts.boundSessionID, parentID: null, time: { archived: false } }]
                    : []),
            ]
            const sessions = pages[Math.min(page - 1, pages.length - 1)] ?? []
            const next = page < pages.length ? `page-${page + 1}` : sessions.length > 0 ? "tail" : undefined
            return {
              data: {
                data: sessions,
                cursor:
                  next === undefined
                    ? opts.emptyNextNull && sessions.length === 0
                      ? { previous: null, next: null }
                      : {}
                    : { next },
              },
            }
          },
          create: async (args?: unknown) => {
            calls.push("create")
            createArgs.push(args)
            if (opts.failAt === "create") throw new Error("create failed")
            if (opts.includeCreatedInList) createdList.push({ id: "s-new", parentID: null, time: { archived: false } })
            return { data: { data: { id: "s-new" } } }
          },
          prompt: async (args: { sessionID: string; prompt: { text: string } }) => {
            calls.push(`prompt:${args.sessionID}:${args.prompt.text}`)
            promptAttempts++
            if (promptAttempts <= (opts.failPromptsBeforeSuccess ?? 0)) throw new Error("prompt failed")
            return {}
          },
          interrupt: async (args: { sessionID: string }) => {
            calls.push(`interrupt:${args.sessionID}`)
            return {}
          },
        },
      },
    },
  })) as unknown as ReturnType<typeof useSDK>
  return { calls, listArgs, createArgs, sdk, novel, bindSession }
}

describe("findBoundNovelSession", () => {
  test("既有绑定主会话位于后续页时仍返回它，后续请求仅携带游标", async () => {
    const deps = createDeps({
      boundSessionID: "s-old",
      sessionsByPage: [
        Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })),
        [{ id: "s-old", parentID: null, time: {} }],
      ],
    })

    await expect(findBoundNovelSession(deps.sdk, deps.novel, "novel-1")).resolves.toBe("s-old")
    expect(deps.listArgs).toEqual([
      { directory: "dir-1", limit: 1000, order: "desc", archived: false },
      { cursor: "page-2" },
    ])
  })

  test("完整查询为真实空集合时返回 null", async () => {
    const deps = createDeps()
    await expect(findBoundNovelSession(deps.sdk, deps.novel, "novel-1")).resolves.toBeNull()
    expect(deps.listArgs).toHaveLength(1)
  })

  test("绑定响应不是数组时抛错而不是确认零绑定", async () => {
    const deps = createDeps({ bindingResponse: null })
    await expect(findBoundNovelSession(deps.sdk, deps.novel, "novel-1")).rejects.toThrow("bindings")
  })

  test("绑定请求失败保留原错误", async () => {
    const deps = createDeps({ failAt: "bindings" })
    await expect(findBoundNovelSession(deps.sdk, deps.novel, "novel-1")).rejects.toThrow("bindings failed")
  })

  test("后续页失败抛错而不是使用首页候选或确认空集合", async () => {
    const deps = createDeps({
      boundSessionID: "s-old",
      sessionsByPage: [Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })), []],
      failListPage: 2,
    })
    await expect(findBoundNovelSession(deps.sdk, deps.novel, "novel-1")).rejects.toThrow("list page 2 failed")
  })
})

describe("openBoundNovelSession", () => {
  test("后续页定位成功才跳转当前路由到既有会话", async () => {
    const deps = createDeps({
      boundSessionID: "s-old",
      sessionsByPage: [
        Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })),
        [{ id: "s-old", parentID: null, time: {} }],
      ],
    })
    const opened: string[] = []
    const errors: unknown[] = []

    await openBoundNovelSession({
      sdk: deps.sdk,
      novel: deps.novel,
      novelID: "novel-1",
      onFound: (sessionID) => opened.push(sessionID),
      onError: (error) => errors.push(error),
    })

    expect(opened).toEqual(["s-old"])
    expect(errors).toEqual([])
  })

  test("后续页定位失败经既有反馈通道报告且保持当前路由", async () => {
    const deps = createDeps({
      sessionsByPage: [Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })), []],
      failListPage: 2,
    })
    const opened: string[] = []
    const errors: unknown[] = []

    await openBoundNovelSession({
      sdk: deps.sdk,
      novel: deps.novel,
      novelID: "novel-1",
      onFound: (sessionID) => opened.push(sessionID),
      onError: (error) => errors.push(error),
    })

    expect(opened).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(Error)
    expect((errors[0] as Error).message).toBe("list page 2 failed")
  })
})

describe("interruptBoundNovelSession", () => {
  test("后续页定位成功后只中断完整候选指向的会话", async () => {
    const deps = createDeps({
      boundSessionID: "s-old",
      sessionsByPage: [
        Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })),
        [{ id: "s-old", parentID: null, time: {} }],
      ],
    })
    const errors: unknown[] = []

    await interruptBoundNovelSession({
      sdk: deps.sdk,
      novel: deps.novel,
      novelID: "novel-1",
      onError: (error) => errors.push(error),
    })

    expect(deps.calls).toEqual(["interrupt:s-old"])
    expect(errors).toEqual([])
  })

  test("后续页失败不中断首页部分候选并反馈定位错误", async () => {
    const deps = createDeps({
      sessionsByPage: [Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })), []],
      failListPage: 2,
    })
    const errors: unknown[] = []

    await interruptBoundNovelSession({
      sdk: deps.sdk,
      novel: deps.novel,
      novelID: "novel-1",
      onError: (error) => errors.push(error),
    })

    expect(deps.calls).toEqual([])
    expect(errors).toHaveLength(1)
  })
})

describe("createAndBindSession", () => {
  test("成功路径按 create → bind → prompt 顺序执行，prompt 为用户输入原文", async () => {
    const deps = createDeps()
    const sessionID = await createAndBindSession({
      sdk: deps.sdk,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "帮我看看这本书的设定",
    })
    expect(sessionID).toBe("s-new")
    expect(deps.calls).toEqual(["create", "bind:novel-1:s-new", "prompt:s-new:帮我看看这本书的设定"])
  })

  test("创建失败：不绑定、不发送 prompt，异常向上抛出", async () => {
    const deps = createDeps({ failAt: "create" })
    expect(
      createAndBindSession({ sdk: deps.sdk, bindSession: deps.bindSession, novelID: "novel-1", prompt: "hi" }),
    ).rejects.toThrow("create failed")
    expect(deps.calls).toEqual(["create"])
  })

  test("绑定失败：不发送 prompt，异常向上抛出", async () => {
    const deps = createDeps({ failAt: "bind" })
    expect(
      createAndBindSession({ sdk: deps.sdk, bindSession: deps.bindSession, novelID: "novel-1", prompt: "hi" }),
    ).rejects.toThrow("bind failed")
    expect(deps.calls).toEqual(["create", "bind:novel-1:s-new"])
  })

  test("传入 model 时原样透传到 session.create", async () => {
    const deps = createDeps()
    await createAndBindSession({
      sdk: deps.sdk,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "hi",
      model: { id: "chat", providerID: "good", variant: "high" },
    })
    expect(deps.createArgs).toEqual([
      {
        location: { directory: "dir-1" },
        model: { id: "chat", providerID: "good", variant: "high" },
      },
    ])
  })

  test("不传 model 时创建入参不含 model 字段（走服务端回落链）", async () => {
    const deps = createDeps()
    await createAndBindSession({ sdk: deps.sdk, bindSession: deps.bindSession, novelID: "novel-1", prompt: "hi" })
    expect(deps.createArgs).toEqual([{ location: { directory: "dir-1" } }])
  })
})

describe("currentModelRef", () => {
  const localWith = (model: { id: string; provider: { id: string } } | undefined, variant?: string) =>
    ({
      model: {
        current: () => model,
        variant: { current: () => variant },
      },
    }) as unknown as ReturnType<typeof useLocal>

  test("有模型选择与档位时返回完整引用", () => {
    const local = localWith({ id: "chat", provider: { id: "good" } }, "high")
    expect(currentModelRef(local)).toEqual({ id: "chat", providerID: "good", variant: "high" })
  })

  test("无档位时引用不含 variant 字段", () => {
    const local = localWith({ id: "chat", provider: { id: "good" } })
    expect(currentModelRef(local)).toEqual({ id: "chat", providerID: "good" })
  })

  test("无模型选择时返回 undefined", () => {
    expect(currentModelRef(localWith(undefined))).toBeUndefined()
  })
})

describe("formatRejectionRewritePrompt", () => {
  test("包含章节字段、驳回意见和驳回后重写动作", () => {
    const prompt = formatRejectionRewritePrompt({
      novelID: "novel-1",
      chapterID: "ch-1",
      chapterTitle: "第一章",
      chapterOrder: 1,
      comment: "对话节奏太慢",
    })

    expect(prompt).toContain("novel_id: novel-1")
    expect(prompt).toContain("chapter_id: ch-1")
    expect(prompt).toContain("chapter_title: \"第一章\"")
    expect(prompt).toContain("chapter_order: 1")
    expect(prompt).toContain("action: rewrite_after_reject")
    expect(prompt).toContain("rejection_comment: \"对话节奏太慢\"")
  })

  test("驳回意见为空时明确说明", () => {
    const prompt = formatRejectionRewritePrompt({
      novelID: "novel-1",
      chapterID: "ch-1",
      chapterTitle: "第一章",
      chapterOrder: 1,
    })

    expect(prompt).toContain("action: rewrite_after_reject")
    expect(prompt).toContain("rejection_comment: 未填写驳回意见")
  })
})

describe("sendNovelSessionInstruction", () => {
  test("后续页既有会话接收指令，不创建替代会话", async () => {
    const deps = createDeps({
      boundSessionID: "s-old",
      sessionsByPage: [
        Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })),
        [{ id: "s-old", parentID: null, time: {} }],
      ],
    })
    const sessionID = await sendNovelSessionInstruction({
      sdk: deps.sdk,
      novel: deps.novel,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "annotation prompt",
    })

    expect(sessionID).toBe("s-old")
    expect(deps.calls).toEqual(["prompt:s-old:annotation prompt"])
  })

  test("后续页读取失败不创建会话也不发送指令", async () => {
    const deps = createDeps({
      sessionsByPage: [Array.from({ length: 1000 }, (_, index) => ({ id: `other-${index}`, time: {} })), []],
      failListPage: 2,
    })
    await expect(
      sendNovelSessionInstruction({
        sdk: deps.sdk,
        novel: deps.novel,
        bindSession: deps.bindSession,
        novelID: "novel-1",
        prompt: "annotation prompt",
      }),
    ).rejects.toThrow("list page 2 failed")
    expect(deps.calls).toEqual([])
  })

  test("绑定读取失败不创建会话也不发送指令", async () => {
    const deps = createDeps({ failAt: "bindings" })
    await expect(
      sendNovelSessionInstruction({
        sdk: deps.sdk,
        novel: deps.novel,
        bindSession: deps.bindSession,
        novelID: "novel-1",
        prompt: "annotation prompt",
      }),
    ).rejects.toThrow("bindings failed")
    expect(deps.calls).toEqual([])
  })

  test("优先发送到最近绑定会话并返回该会话 ID", async () => {
    const deps = createDeps({ boundSessionID: "s-existing" })
    const sessionID = await sendNovelSessionInstruction({
      sdk: deps.sdk,
      novel: deps.novel,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "annotation prompt",
    })

    expect(sessionID).toBe("s-existing")
    expect(deps.calls).toEqual(["prompt:s-existing:annotation prompt"])
  })

  test("无绑定会话时创建并绑定会话", async () => {
    const deps = createDeps()
    const sessionID = await sendNovelSessionInstruction({
      sdk: deps.sdk,
      novel: deps.novel,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "annotation prompt",
    })

    expect(sessionID).toBe("s-new")
    expect(deps.calls).toEqual([
      "create",
      "bind:novel-1:s-new",
      "prompt:s-new:annotation prompt",
    ])
  })
})

describe("目录空终止游标与委托重试幂等回归", () => {
  test.each([
    ["旧版 null 游标", true],
    ["省略键游标", false],
  ])("目录无未归档会话（%s空页）时 findBoundNovelSession 返回 null 不抛错", async (_label, emptyNextNull) => {
    const deps = createDeps({ emptyNextNull })
    await expect(findBoundNovelSession(deps.sdk, deps.novel, "novel-1")).resolves.toBeNull()
    expect(deps.listArgs).toEqual([{ directory: "dir-1", limit: 1000, order: "desc", archived: false }])
  })

  test.each([
    ["旧版 null 游标", true],
    ["省略键游标", false],
  ])("目录无未归档会话（%s空页）时 sendNovelSessionInstruction 正常建会话发指令", async (_label, emptyNextNull) => {
    const deps = createDeps({ emptyNextNull })
    const sessionID = await sendNovelSessionInstruction({
      sdk: deps.sdk,
      novel: deps.novel,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "拆章指令",
    })
    expect(sessionID).toBe("s-new")
    expect(deps.calls).toEqual(["create", "bind:novel-1:s-new", "prompt:s-new:拆章指令"])
  })

  test("仅有已归档绑定而目录无未归档会话时新建绑定并发送指令", async () => {
    const deps = createDeps({ boundSessionID: "s-archived", sessions: [], emptyNextNull: true })
    await expect(
      sendNovelSessionInstruction({
        sdk: deps.sdk,
        novel: deps.novel,
        bindSession: deps.bindSession,
        novelID: "novel-1",
        prompt: "拆章指令",
      }),
    ).resolves.toBe("s-new")
    expect(deps.calls).toEqual(["create", "bind:novel-1:s-new", "prompt:s-new:拆章指令"])
  })

  test("非空页缺失 next 的序列异常时拒绝且不创建会话、不发指令", async () => {
    const deps = createDeps({
      listImpl: () => ({ data: { data: [{ id: "s-1", parentID: null, time: {} }], cursor: {} } }),
    })
    await expect(
      sendNovelSessionInstruction({
        sdk: deps.sdk,
        novel: deps.novel,
        bindSession: deps.bindSession,
        novelID: "novel-1",
        prompt: "拆章指令",
      }),
    ).rejects.toThrow("cursor")
    expect(deps.calls).toEqual([])
  })

  test("建会话并绑定后 prompt 首次失败时，重试复用同一绑定会话且 create 只执行一次", async () => {
    const deps = createDeps({ includeCreatedInList: true, failPromptsBeforeSuccess: 1 })
    await expect(
      sendNovelSessionInstruction({
        sdk: deps.sdk,
        novel: deps.novel,
        bindSession: deps.bindSession,
        novelID: "novel-1",
        prompt: "拆章指令",
      }),
    ).rejects.toThrow("prompt failed")

    const sessionID = await sendNovelSessionInstruction({
      sdk: deps.sdk,
      novel: deps.novel,
      bindSession: deps.bindSession,
      novelID: "novel-1",
      prompt: "拆章指令",
    })

    expect(sessionID).toBe("s-new")
    expect(deps.calls).toEqual([
      "create",
      "bind:novel-1:s-new",
      "prompt:s-new:拆章指令",
      "prompt:s-new:拆章指令",
    ])
  })
})
