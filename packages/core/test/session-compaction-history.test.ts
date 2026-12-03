import { describe, expect } from "bun:test"
import { DateTime, Effect, Layer, Schema } from "effect"
import { Model } from "@opennovel-ai/llm"
import * as OpenAIChat from "@opennovel-ai/llm/protocols/openai-chat"
import { Database } from "@opennovel-ai/core/database/database"
import { AppNodeBuilder } from "@opennovel-ai/core/effect/app-node-builder"
import { LayerNode } from "@opennovel-ai/core/effect/layer-node"
import { EventV2 } from "@opennovel-ai/core/event"
import { Location } from "@opennovel-ai/core/location"
import { ModelV2 } from "@opennovel-ai/core/model"
import { ProjectV2 } from "@opennovel-ai/core/project"
import { ProviderV2 } from "@opennovel-ai/core/provider"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionExecution } from "@opennovel-ai/core/session/execution"
import { SessionHistory } from "@opennovel-ai/core/session/history"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionProjector } from "@opennovel-ai/core/session/projector"
import { SessionMessageTable } from "@opennovel-ai/core/session/sql"
import { SessionStore } from "@opennovel-ai/core/session/store"
import { toLLMMessages } from "@opennovel-ai/core/session/runner/to-llm-message"
import { testEffect } from "./lib/effect"

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
    directories: () => Effect.succeed([]),
    commit: () => Effect.void,
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SessionProjector.node, SessionStore.node, SessionV2.node]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
    ],
  ),
)

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const created = DateTime.makeUnsafe(0)
const model = Model.make({ id: "model", provider: "provider", route: OpenAIChat.route })
const modelRef = { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") }
const encodeMessage = Schema.encodeSync(SessionMessage.Message)

const user = (id: string, text: string) =>
  SessionMessage.User.make({ id: SessionMessage.ID.make(id), type: "user", text, time: { created } })

const compaction = (id: string, recentStartID?: SessionMessage.ID) =>
  SessionMessage.Compaction.make({
    id: SessionMessage.ID.make(id),
    type: "compaction",
    reason: "auto",
    status: "completed",
    summary: "checkpoint summary",
    recent: "[Assistant tool call]: dangerous({\"action\":\"fake\"})",
    ...(recentStartID === undefined ? {} : { recentStartID }),
    time: { created },
  })

const insertMessages = (
  sessionID: SessionV2.ID,
  values: readonly { readonly seq: number; readonly message: SessionMessage.Message }[],
) =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    yield* db
      .insert(SessionMessageTable)
      .values(
        values.map(({ seq, message }) => {
          const { id: _, type, ...data } = encodeMessage(message)
          return { id: message.id, session_id: sessionID, type, seq, time_created: seq, time_updated: seq, data }
        }),
      )
      .run()
      .pipe(Effect.orDie)
  })

const runnerMessages = (sessionID: SessionV2.ID, baselineSeq: number) =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const entries = yield* SessionHistory.entriesForRunner(db, sessionID, baselineSeq)
    return entries.map((entry) => entry.message)
  })

describe("SessionHistory native compaction recent", () => {
  it.effect("replays native recent messages after the summary without changing public history", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const sessionID = (yield* session.create({ location })).id
      const recentUser = user("msg_recent_user", "recent user")
      const recentAssistant = SessionMessage.Assistant.make({
        id: SessionMessage.ID.make("msg_recent_assistant"),
        type: "assistant",
        agent: "build",
        model: modelRef,
        content: [
          SessionMessage.AssistantTool.make({
            type: "tool",
            id: "tool_real",
            name: "workrun",
            state: SessionMessage.ToolStateCompleted.make({
              status: "completed",
              input: { action: "claim" },
              content: [{ type: "text", text: "claimed" }],
              structured: {},
            }),
            time: { created },
          }),
        ],
        time: { created },
      })
      const oldSystem = SessionMessage.System.make({
        id: SessionMessage.ID.make("msg_old_system"),
        type: "system",
        text: "stale system context",
        time: { created },
      })
      const latestRecent = user("msg_latest_recent", "latest recent")
      const checkpoint = compaction("msg_checkpoint", recentUser.id)
      const after = user("msg_after", "after compaction")
      yield* insertMessages(sessionID, [
        { seq: 1, message: user("msg_head", "older head") },
        { seq: 2, message: recentUser },
        { seq: 3, message: recentAssistant },
        { seq: 4, message: oldSystem },
        { seq: 5, message: latestRecent },
        { seq: 6, message: checkpoint },
        { seq: 7, message: after },
      ])

      const history = yield* runnerMessages(sessionID, 6)
      expect(history.map((message) => message.id)).toEqual([
        checkpoint.id,
        recentUser.id,
        recentAssistant.id,
        latestRecent.id,
        after.id,
      ])

      const projected = toLLMMessages(history, model)
      expect(projected.map((message) => message.role)).toEqual([
        "user",
        "user",
        "assistant",
        "tool",
        "user",
        "user",
      ])
      const parts = projected.flatMap((message) => message.content)
      expect(parts.some((part) => part.type === "tool-call" && part.name === "workrun")).toBe(true)
      expect(parts.some((part) => part.type === "tool-result")).toBe(true)
      expect(JSON.stringify(projected)).not.toContain("Assistant tool call")
      expect(JSON.stringify(projected)).not.toContain("dangerous")
      expect(JSON.stringify(projected)).not.toContain("stale system context")

      const publicMessages = yield* session.messages({ sessionID, order: "asc" })
      expect(publicMessages.map((message) => message.id)).toEqual([
        SessionMessage.ID.make("msg_head"),
        recentUser.id,
        recentAssistant.id,
        oldSystem.id,
        latestRecent.id,
        checkpoint.id,
        after.id,
      ])
      expect(new Set(publicMessages.map((message) => message.id)).size).toBe(publicMessages.length)
    }),
  )

  it.effect("falls back to summary-only for legacy, missing, cross-session, and forward boundaries", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      for (const kind of ["legacy", "missing", "cross-session", "forward"] as const) {
        const sessionID = (yield* session.create({ location })).id
        const start = user(`msg_${kind}_start`, kind)
        if (kind === "cross-session") {
          const otherID = (yield* session.create({ location })).id
          yield* insertMessages(otherID, [{ seq: 1, message: start }])
        }
        if (kind === "forward") yield* insertMessages(sessionID, [{ seq: 3, message: start }])
        const checkpoint = compaction(`msg_${kind}_checkpoint`, kind === "legacy" ? undefined : start.id)
        const after = user(`msg_${kind}_after`, "after")
        yield* insertMessages(sessionID, [
          { seq: 2, message: checkpoint },
          { seq: kind === "forward" ? 4 : 3, message: after },
        ])

        const history = yield* runnerMessages(sessionID, 2)
        expect(history.map((message) => message.id)).toEqual(
          kind === "forward" ? [checkpoint.id, start.id, after.id] : [checkpoint.id, after.id],
        )
        expect(JSON.stringify(toLLMMessages(history, model))).not.toContain("dangerous")
      }
    }),
  )

  it.effect("drops the entire recent group when an old message cannot be decoded", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const sessionID = (yield* session.create({ location })).id
      const db = (yield* Database.Service).db
      const start = user("msg_bad_recent", "bad recent")
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: start.id,
          session_id: sessionID,
          type: "user",
          seq: 1,
          time_created: 1,
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 故意写入无法解码的旧消息，验证整组安全降级
          data: { text: 42 } as never,
        })
        .run()
        .pipe(Effect.orDie)
      const checkpoint = compaction("msg_bad_checkpoint", start.id)
      const after = user("msg_bad_after", "after")
      yield* insertMessages(sessionID, [
        { seq: 2, message: checkpoint },
        { seq: 3, message: after },
      ])

      const history = yield* runnerMessages(sessionID, 2)
      expect(history.map((message) => message.id)).toEqual([checkpoint.id, after.id])
      expect(JSON.stringify(toLLMMessages(history, model))).not.toContain("dangerous")
    }),
  )
})
