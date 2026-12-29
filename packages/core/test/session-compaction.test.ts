import { expect, test } from "bun:test"
import { DateTime, Effect, Stream } from "effect"
import { LLM, LLMError, LLMEvent, Message, Model, type LLMRequest } from "@opennovel-ai/llm"
import * as OpenAIChat from "@opennovel-ai/llm/protocols/openai-chat"
import { Config } from "@opennovel-ai/core/config"
import { ConfigCompaction } from "@opennovel-ai/core/config/compaction"
import type { EventV2 } from "@opennovel-ai/core/event"
import { ModelV2 } from "@opennovel-ai/core/model"
import { ProviderV2 } from "@opennovel-ai/core/provider"
import { SessionCompaction } from "@opennovel-ai/core/session/compaction"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionSchema } from "@opennovel-ai/core/session/schema"
import { Token } from "@opennovel-ai/core/util/token"

const makeCompaction = (auto: boolean) =>
  SessionCompaction.make({
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 纯函数用例不触发事件发布：完整 EventV2 接口与判定逻辑无关
    events: { publish: () => Effect.die("unused") } as unknown as EventV2.Interface,
    llm: { stream: () => Stream.empty },
    config: [
      new Config.Document({
        type: "document",
        info: new Config.Info({ compaction: new ConfigCompaction.Info({ auto }) }),
      }),
    ],
  })

test("auto:false disables threshold trigger and overflow recovery together", () => {
  const compact = Model.make({
    id: "compact",
    provider: "fake",
    route: OpenAIChat.route.with({ limits: { context: 4_000, output: 50 } }),
  })
  const input = {
    sessionID: SessionSchema.ID.make("ses_compact_auto"),
    messageID: SessionMessage.ID.make("msg_compact_auto"),
    entries: [],
    agent: "build",
    model: compact,
    request: LLM.request({
      model: compact,
      messages: [Message.user("Earlier question ".repeat(400))],
      tools: [],
    }),
  }

  const enabled = makeCompaction(true)
  expect(enabled.thresholdExceeded(input)).toBe(true)
  expect(enabled.overflowRecoveryEnabled).toBe(true)

  const disabled = makeCompaction(false)
  expect(disabled.thresholdExceeded(input)).toBe(false)
  expect(disabled.shouldAutoCompact(input)).toBe(false)
  expect(disabled.overflowRecoveryEnabled).toBe(false)
})

test("输出上限等于窗口时小水位不会触发自动压缩", () => {
  const wideModel = Model.make({
    id: "wide",
    provider: "fake",
    route: OpenAIChat.route.with({ limits: { context: 1_048_576, output: 1_048_576 } }),
  })
  const request = LLM.request({ model: wideModel, messages: [Message.user("继续拆章")], tools: [] })
  const compaction = makeCompaction(true)
  const input = {
    sessionID: SessionSchema.ID.make("ses_wide"),
    messageID: SessionMessage.ID.make("msg_wide"),
    entries: [],
    agent: "director",
    model: wideModel,
    request,
  }
  expect(compaction.thresholdExceeded(input)).toBe(false)
  expect(compaction.shouldAutoCompact(input)).toBe(false)
})

test("大窗口摘要输出预算为推理 token 留出空间并扣减输入预算", () => {
  const wideModel = Model.make({
    id: "wide",
    provider: "fake",
    route: OpenAIChat.route.with({ limits: { context: 1_048_576, output: 1_048_576 } }),
  })
  const entries = Array.from({ length: 40 }, (_, index) => entry(index + 1, `work item ${index + 1} `.repeat(120)))
  const compaction = makeSummarizer([]).compaction
  const wideInput = {
    ...ladderInput(entries),
    model: wideModel,
    request: LLM.request({ model: wideModel, messages: [Message.user("kickoff")], tools: [] }),
  }
  const planned = compaction.plan(wideInput)

  expect(planned?.summaryOutput).toBe(16_384)
  expect(planned?.trigger).toBe(524_288)
  expect(planned?.selected.head.length).toBeGreaterThan(0)
  expect(compaction.plan(ladderInput(entries))?.summaryOutput).toBe(4_096)

  const smallWindow = Model.make({
    id: "small-window",
    provider: "fake",
    route: OpenAIChat.route.with({ limits: { context: 8_192, output: 8_192 } }),
  })
  expect(
    compaction.plan({
      ...wideInput,
      model: smallWindow,
      request: LLM.request({ model: smallWindow, messages: [Message.user("kickoff")], tools: [] }),
    })?.summaryOutput,
  ).toBe(4_096)
})

test("compaction prompt preserves detailed work state and relevant files", () => {
  const prompt = SessionCompaction.buildPrompt({ context: ["conversation history"] })

  expect(prompt).toContain("## Work State\n### Completed")
  expect(prompt).toContain("### Active")
  expect(prompt).toContain("### Blocked")
  expect(prompt).toContain("## Relevant Files")
})

test("compaction prompt puts the final-output cue after the history", () => {
  const prompt = SessionCompaction.buildPrompt({ context: ["[User]: tail of the history"] })
  const historyIndex = prompt.indexOf("[User]: tail of the history")
  const cueIndex = prompt.indexOf("Now return the complete anchored summary")

  expect(historyIndex).toBeGreaterThan(-1)
  expect(cueIndex).toBeGreaterThan(historyIndex)
  expect(prompt.slice(cueIndex)).toContain("do not stop at analysis")
})

test("compaction describes tool media without embedding base64", () => {
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"
  const serialized = SessionCompaction.serializeToolContent([
    { type: "text", text: "Image read successfully" },
    {
      type: "file",
      uri: `data:image/png;base64,${base64}`,
      mime: "image/png",
      name: "pixel.png",
    },
  ])

  expect(serialized).toBe("Image read successfully\n[Attached image/png: pixel.png]")
  expect(serialized).not.toContain(base64)
})

// ---- 4.1 有界摘要：输出预算、四级溢出缩减、工具裁剪层级与一次结构 nudge ----

const SUMMARY_GOOD = "## Objective\n- Ship the fix"

type LiveWork = NonNullable<Parameters<typeof SessionCompaction.make>[0]["liveWork"]>

const makeSummarizer = (script: Stream.Stream<LLMEvent, LLMError>[], options: { readonly liveWork?: LiveWork } = {}) => {
  const published: { type: string; data: Record<string, unknown> }[] = []
  const requests: LLMRequest[] = []
  let call = 0
  const compaction = SessionCompaction.make({
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 与 makeCompaction 相同：纯函数用例只需捕获发布的事件载荷
    events: {
      publish: (definition: { readonly type: string }, data: Record<string, unknown>) =>
        Effect.sync(() => {
          published.push({ type: definition.type, data })
        }),
    } as unknown as EventV2.Interface,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        return script[call++] ?? Stream.empty
      },
    },
    config: [
      new Config.Document({
        type: "document",
        info: new Config.Info({ compaction: new ConfigCompaction.Info({ auto: true }) }),
      }),
    ],
    ...(options.liveWork === undefined ? {} : { liveWork: options.liveWork }),
  })
  return { compaction, published, requests }
}

const ladderModel = Model.make({
  id: "ladder",
  provider: "fake",
  route: OpenAIChat.route.with({ limits: { context: 50_000, output: 4_096 } }),
})

const entry = (seq: number, text: string) => ({
  seq,
  message: SessionMessage.User.make({
    id: SessionMessage.ID.make(`msg_ladder_${seq}`),
    type: "user",
    text,
    time: { created: DateTime.makeUnsafe(0) },
  }),
})

const ladderInput = (entries: readonly { seq: number; message: SessionMessage.Message }[]) => ({
  sessionID: SessionSchema.ID.make("ses_ladder"),
  messageID: SessionMessage.ID.make("msg_ladder_op"),
  entries,
  agent: "build",
  model: ladderModel,
  request: LLM.request({ model: ladderModel, messages: [Message.user("kickoff")], tools: [] }),
})

const overflow = (message = "prompt too long") =>
  Stream.make(LLMEvent.providerError({ message, classification: "context-overflow" }))
const textReply = (text: string) => Stream.make(LLMEvent.textDelta({ id: "text", text }), LLMEvent.finish({ reason: "stop" }))

const requestSize = (request: LLMRequest) => JSON.stringify(request.messages).length

const failedMessage = (published: { type: string; data: Record<string, unknown> }[]) => {
  const failed = published.find((event) => event.type === "session.next.compaction.failed")
  const error = failed?.data.error
  return error && typeof error === "object" && "message" in error ? String(error.message) : ""
}

test("summary ladder shrinks the request step by step after provider overflow rejections", async () => {
  const entries = Array.from({ length: 40 }, (_, index) =>
    entry(index + 1, `work item ${index + 1} `.repeat(120)),
  )
  const { compaction, published, requests } = makeSummarizer([overflow(), overflow(), textReply(SUMMARY_GOOD)])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome).toEqual({ status: "completed", messageID: SessionMessage.ID.make("msg_ladder_op") })
  expect(requests).toHaveLength(3)
  expect(requestSize(requests[1])).toBeLessThan(requestSize(requests[0]))
  expect(requestSize(requests[2])).toBeLessThan(requestSize(requests[1]))
  // 丢弃的较旧消息以注记明示，不静默从摘要输入与最近尾部同时丢弃
  expect(JSON.stringify(requests[2].messages)).toContain("earlier messages omitted from the summary")
  const ended = published.find((event) => event.type === "session.next.compaction.ended")
  expect(ended?.data.text).toBe(SUMMARY_GOOD)
  expect(published.some((event) => event.type === "session.next.compaction.failed")).toBe(false)
})

test("foreground and candidate completion persist the native recent boundary", async () => {
  const entries = Array.from({ length: 40 }, (_, index) => entry(index + 1, `work item ${index + 1} `.repeat(120)))
  const input = ladderInput(entries)

  const foreground = makeSummarizer([textReply(SUMMARY_GOOD)])
  const expected = foreground.compaction.plan(input)?.keepStartID
  expect(expected).toBeDefined()
  await Effect.runPromise(foreground.compaction.compactAfterOverflow(input))
  const foregroundEnded = foreground.published.find((event) => event.type === "session.next.compaction.ended")
  expect(foregroundEnded?.data.recentStartID).toBe(expected)

  const candidate = makeSummarizer([])
  await Effect.runPromise(candidate.compaction.applyCandidate(input, { text: SUMMARY_GOOD, usage: undefined }, "auto"))
  const candidateEnded = candidate.published.find((event) => event.type === "session.next.compaction.ended")
  expect(candidateEnded?.data.recentStartID).toBe(expected)
})

test("compaction publishes the application-time live work snapshot with completion", async () => {
  const entries = Array.from({ length: 40 }, (_, index) => entry(index + 1, `work item ${index + 1} `.repeat(120)))
  const input = ladderInput(entries)
  let calls = 0
  const foreground = makeSummarizer([textReply(SUMMARY_GOOD)], {
    liveWork: () => {
      calls++
      return Effect.succeed({
        subagents: [{ id: SessionSchema.ID.make("ses_foreground_child"), title: "前台快照", status: "running" as const }],
      })
    },
  })

  await Effect.runPromise(foreground.compaction.compactAfterOverflow(input))
  expect(calls).toBe(1)
  const foregroundEnded = foreground.published.find((event) => event.type === "session.next.compaction.ended")
  expect(foregroundEnded?.data.subagents).toEqual([
    { id: "ses_foreground_child", title: "前台快照", status: "running" },
  ])
  expect(foregroundEnded?.data.background).toBeUndefined()

  let candidateCalls = 0
  const candidate = makeSummarizer([], {
    liveWork: () => {
      candidateCalls++
      return Effect.succeed({
        subagents: [{ id: SessionSchema.ID.make("ses_applied_child"), title: "应用时快照", status: "idle" as const }],
      })
    },
  })
  expect(candidateCalls).toBe(0)
  await Effect.runPromise(candidate.compaction.applyCandidate(input, { text: SUMMARY_GOOD, usage: undefined }, "auto"))
  expect(candidateCalls).toBe(1)
  const candidateEnded = candidate.published.find((event) => event.type === "session.next.compaction.ended")
  expect(candidateEnded?.data.subagents).toEqual([
    { id: "ses_applied_child", title: "应用时快照", status: "idle" },
  ])
})

test("native recent budget rejects a tool result hidden by serialized truncation", () => {
  const compaction = makeSummarizer([]).compaction
  const largeTool = SessionMessage.Assistant.make({
    id: SessionMessage.ID.make("msg_large_tool"),
    type: "assistant",
    agent: "writer",
    model: { id: ModelV2.ID.make("ladder"), providerID: ProviderV2.ID.make("fake") },
    content: [
      SessionMessage.AssistantTool.make({
        type: "tool",
        id: "tool_large",
        name: "read",
        state: SessionMessage.ToolStateCompleted.make({
          status: "completed",
          input: { path: "large.txt" },
          content: [{ type: "text", text: "x".repeat(40_000) }],
          structured: {},
        }),
        time: { created: DateTime.makeUnsafe(0) },
      }),
    ],
    time: { created: DateTime.makeUnsafe(0) },
  })

  const head = Array.from({ length: 40 }, (_, index) => entry(index + 1, `work item ${index + 1} `.repeat(120)))
  const planned = compaction.plan(ladderInput([...head, { seq: 41, message: largeTool }]))

  expect(planned?.keepStartID).toBeUndefined()
  expect(planned?.tailTokens).toBe(0)
  expect(planned?.selected.head.join("\n")).toContain("[Assistant tool call]: read")
})

test("compaction plan requires new ordinary content after the latest completed checkpoint", () => {
  const compaction = makeSummarizer([]).compaction
  const checkpoint = SessionMessage.Compaction.make({
    id: SessionMessage.ID.make("msg_existing_checkpoint"),
    type: "compaction",
    reason: "auto",
    status: "completed",
    summary: SUMMARY_GOOD,
    recent: "old recent",
    recentStartID: SessionMessage.ID.make("msg_ladder_1"),
    time: { created: DateTime.makeUnsafe(0) },
  })
  const replayed = entry(1, "replayed recent")
  const withoutNew = [{ seq: 2, message: checkpoint }, { ...replayed, seq: 1 }]
  expect(compaction.plan(ladderInput(withoutNew))).toBeUndefined()

  const withNew = [...withoutNew, entry(3, "new request")]
  expect(compaction.plan(ladderInput(withNew))).toBeDefined()
})

test("summary ladder gives up after the smallest shrink step", async () => {
  const entries = Array.from({ length: 40 }, (_, index) =>
    entry(index + 1, `work item ${index + 1} `.repeat(120)),
  )
  const secret = "sk-live-secret-should-not-leak"
  const { compaction, published, requests } = makeSummarizer([
    overflow(secret),
    overflow(secret),
    overflow(secret),
    overflow(secret),
    overflow(secret),
  ])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome.status).toBe("failed")
  expect(requests).toHaveLength(5)
  const message = failedMessage(published)
  expect(message).toBe("摘要请求已缩减到最小级别仍被模型拒绝")
  expect(message).not.toContain(secret)
})

test("nudges once when the reply misses the template, then accepts a corrected summary", async () => {
  const entries = Array.from({ length: 24 }, (_, index) => entry(index + 1, `topic ${index + 1} `.repeat(300)))
  const { compaction, published, requests } = makeSummarizer([
    textReply("随便聊聊，没有按模板输出"),
    textReply(SUMMARY_GOOD),
  ])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome.status).toBe("completed")
  expect(requests).toHaveLength(2)
  expect(requests[1].messages).toHaveLength(2)
  const ended = published.find((event) => event.type === "session.next.compaction.ended")
  expect(ended?.data.text).toBe(SUMMARY_GOOD)
})

test("empty first reply is nudged once and completes with a valid retry", async () => {
  const entries = Array.from({ length: 24 }, (_, index) => entry(index + 1, `topic ${index + 1} `.repeat(300)))
  const { compaction, published, requests } = makeSummarizer([Stream.empty, textReply(SUMMARY_GOOD)])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome.status).toBe("completed")
  expect(requests).toHaveLength(2)
  expect(requests[1].messages).toHaveLength(2)
  expect(published.some((event) => event.type === "session.next.compaction.failed")).toBe(false)
})

test("empty reply still fails after the one bounded nudge", async () => {
  const entries = Array.from({ length: 24 }, (_, index) => entry(index + 1, `topic ${index + 1} `.repeat(300)))
  const { compaction, published, requests } = makeSummarizer([Stream.empty, Stream.empty])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome.status).toBe("failed")
  expect(requests).toHaveLength(2)
  expect(failedMessage(published)).toBe("摘要为空，已中止压缩")
})

test("reply still missing the template after the nudge fails", async () => {
  const entries = Array.from({ length: 24 }, (_, index) => entry(index + 1, `topic ${index + 1} `.repeat(300)))
  const { compaction, published, requests } = makeSummarizer([
    textReply("第一段不符合结构"),
    textReply("第二段还是不符合结构"),
  ])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome.status).toBe("failed")
  expect(requests).toHaveLength(2)
  expect(failedMessage(published)).toBe("摘要不符合约定结构，已中止压缩")
})

test("non-overflow provider error fails without ladder retries and stays sanitized", async () => {
  const entries = Array.from({ length: 24 }, (_, index) => entry(index + 1, `topic ${index + 1} `.repeat(300)))
  const secret = "raw-provider-response-body-secret"
  const { compaction, published, requests } = makeSummarizer([
    Stream.make(LLMEvent.providerError({ message: `500 boom ${secret}` })),
  ])

  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))

  expect(outcome.status).toBe("failed")
  expect(requests).toHaveLength(1)
  const message = failedMessage(published)
  expect(message).toBe("摘要生成失败，请稍后重试")
  expect(message).not.toContain(secret)
})

test("实测锚点已达触发线时即使 chars/4 未达线也触发自动压缩", () => {
  const windowModel = Model.make({
    id: "ladder",
    provider: "fake",
    route: OpenAIChat.route.with({ limits: { context: 256_000, output: 8_192 } }),
  })
  const modelRef = ModelV2.Ref.make({
    id: ModelV2.ID.make("ladder"),
    providerID: ProviderV2.ID.make("fake"),
  })
  const anchor = {
    seq: 1,
    message: SessionMessage.Assistant.make({
      id: SessionMessage.ID.make("msg_measured_anchor"),
      type: "assistant",
      agent: "director",
      model: modelRef,
      content: [{ type: "text", id: "text-anchor", text: "继续" }],
      tokens: { input: 1_323, output: 181, reasoning: 130, cache: { read: 404_096, write: 0 } },
      time: { created: DateTime.makeUnsafe(1) },
    }),
  }
  const history = Array.from({ length: 20 }, (_, index) => entry(index + 1, `旧章节历史 ${index + 1} `))
  const tail = Array.from({ length: 20 }, (_, index) =>
    entry(30 + index, "最近拆章过程与正文工具输出。".repeat(150)),
  )
  const entries = [...history, { ...anchor, seq: 25 }, ...tail]
  const request = LLM.request({
    model: windowModel,
    messages: [...history.map((item) => Message.user(item.message.type === "user" ? item.message.text : "")), Message.assistant("继续"), ...tail.map((item) => Message.user(item.message.type === "user" ? item.message.text : ""))],
    tools: [],
  })
  // 复刻正式版《堕落天使之绿》seq 3080：实测 40.4 万 token，短请求字符估算远低于 236k 触发线
  expect(Token.estimate(JSON.stringify({ system: [], messages: request.messages, tools: [] }))).toBeLessThan(236_000)
  const compaction = makeCompaction(true)
  const input = {
    sessionID: SessionSchema.ID.make("ses_measured"),
    messageID: SessionMessage.ID.make("msg_measured_op"),
    entries,
    agent: "director",
    model: windowModel,
    request,
  }
  expect(compaction.thresholdExceeded(input)).toBe(true)
  expect(compaction.shouldAutoCompact(input)).toBe(true)
})

test("无实测锚点的高密度中文工具输出按 CJK 保守估算触发自动压缩", () => {
  const cjkEntries = Array.from({ length: 18 }, (_, index) => {
    const seq = index + 1
    return {
      seq,
      message: SessionMessage.Assistant.make({
        id: SessionMessage.ID.make(`msg_cjk_${seq}`),
        type: "assistant",
        agent: "director",
        model: ModelV2.Ref.make({ id: ModelV2.ID.make("ladder"), providerID: ProviderV2.ID.make("fake") }),
        content: [
          SessionMessage.AssistantTool.make({
            type: "tool",
            id: `call_cjk_${seq}`,
            name: "extract",
            state: SessionMessage.ToolStateCompleted.make({
              status: "completed",
              input: { chapter: seq },
              content: [{ type: "text", text: "他推开门走进漆黑的房间。".repeat(160) }],
              structured: {},
            }),
            time: { created: DateTime.makeUnsafe(seq) },
          }),
        ],
        time: { created: DateTime.makeUnsafe(seq) },
      }),
    }
  })
  // 18 * 2000 中文字符 = 36,000 CJK tokens > 30,000 触发线；而 JSON 字符数 / 4 仅约 10,000
  const request = LLM.request({
    model: ladderModel,
    messages: cjkEntries.flatMap((item) =>
      item.message.type === "assistant"
        ? item.message.content.flatMap((part) =>
            part.type === "tool" && part.state.status === "completed"
              ? [Message.tool({ type: "tool-result", id: part.id, name: part.name, result: { type: "text", value: part.state.content[0]?.type === "text" ? part.state.content[0].text : "" } })]
              : [],
          )
        : [],
    ),
    tools: [],
  })
  expect(Token.estimate(JSON.stringify(request.messages))).toBeLessThan(30_000)
  const compaction = makeCompaction(true)
  expect(
    compaction.thresholdExceeded({
      sessionID: SessionSchema.ID.make("ses_cjk"),
      messageID: SessionMessage.ID.make("msg_cjk_op"),
      entries: cjkEntries,
      agent: "director",
      model: ladderModel,
      request,
    }),
  ).toBe(true)
})

test("摘要 head 中文按保守估算超预算时在首次请求前预缩减并保留省略注记", async () => {
  // 30 条 * 2000 中文字符 = 60,000 CJK tokens > 45,904 摘要预算；chars/4 仅约 15,000
  const entries = Array.from({ length: 50 }, (_, index) => entry(index + 1, "这是需要压缩的中文历史正文。".repeat(140)))
  const { compaction, requests } = makeSummarizer([textReply(SUMMARY_GOOD)])
  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))
  expect(outcome.status).toBe("completed")
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests[0]?.messages)).toContain("earlier messages omitted from the summary")
})

test("上次摘要自身已超预算时拒绝丢空新 head 的退化预缩减", async () => {
  const checkpoint = SessionMessage.Compaction.make({
    id: SessionMessage.ID.make("msg_oversized_checkpoint"),
    type: "compaction",
    reason: "auto",
    status: "completed",
    summary: "超长历史摘要".repeat(10_000),
    recent: "old recent",
    time: { created: DateTime.makeUnsafe(0) },
  })
  const entries = [
    { seq: 1, message: checkpoint },
    ...Array.from({ length: 20 }, (_, index) => entry(index + 2, `新增章节内容 ${index + 1} `.repeat(200))),
  ]
  const { compaction, requests } = makeSummarizer([textReply(SUMMARY_GOOD)])
  expect(compaction.plan(ladderInput(entries))).toBeUndefined()
  const outcome = await Effect.runPromise(compaction.compactAfterOverflow(ladderInput(entries)))
  expect(outcome).toEqual({ status: "skipped" })
  expect(requests).toHaveLength(0)
})
