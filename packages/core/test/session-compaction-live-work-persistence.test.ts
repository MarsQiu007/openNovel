import { describe, expect } from "bun:test"
import { DateTime, Effect, Stream } from "effect"
import { Database } from "@opennovel-ai/core/database/database"
import { EventV2 } from "@opennovel-ai/core/event"
import { ProjectV2 } from "@opennovel-ai/core/project"
import { ProjectTable } from "@opennovel-ai/core/project/sql"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionEvent } from "@opennovel-ai/core/session/event"
import { SessionCompactionState } from "@opennovel-ai/core/session/compaction-state"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionSchema } from "@opennovel-ai/core/session/schema"
import { SessionTable } from "@opennovel-ai/core/session/sql"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"

const it = testEffect(PluginTestLayer)
const sessionID = SessionSchema.ID.make("ses_work_durable")
const childID = SessionSchema.ID.make("ses_work_child")
const messageID = SessionMessage.ID.make("msg_work_durable")

describe("durable compaction live work", () => {
  it.effect("survives EventV2 durable replay and lands in checkpoint metadata", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const projectID = ProjectV2.ID.make("proj_work_durable")
      yield* db
        .insert(ProjectTable)
        .values({
          id: projectID,
          worktree: AbsolutePath.make(process.platform === "win32" ? "C:\\work" : "/work"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
        })
        .run()
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: projectID,
          slug: "work",
          directory: process.platform === "win32" ? "C:\\work" : "/work",
          title: "work",
          version: "test",
          time_created: 1,
          time_updated: 1,
        })
        .run()
      const events = yield* EventV2.Service
      const work = {
        subagents: [{ id: childID, agent: "writer", title: "审阅", status: "running" as const }],
        background: [{ kind: "shell" as const, shellID: "shell_1", command: "npm test" }],
      }
      const ended = yield* events.publish(SessionEvent.Compaction.Ended, {
        sessionID,
        messageID,
        timestamp: DateTime.makeUnsafe(1_000),
        reason: "manual",
        text: "summary",
        recent: "recent",
        ...work,
      })

      const replayed = Array.from(
        yield* events.durable({ aggregateID: sessionID }).pipe(Stream.take(1), Stream.runCollect),
      )
      expect(replayed[0]).toMatchObject({ type: "session.next.compaction.ended", data: work })

      const message = SessionCompactionState.transition(undefined, ended)
      expect(message?.metadata).toMatchObject(work)

      const oldEvent = yield* events.publish(SessionEvent.Compaction.Ended, {
        sessionID,
        messageID: SessionMessage.ID.make("msg_work_legacy"),
        timestamp: DateTime.makeUnsafe(1_001),
        reason: "manual",
        text: "legacy summary",
        recent: "legacy recent",
      })
      const oldMessage = SessionCompactionState.transition(undefined, oldEvent)
      expect(oldMessage?.metadata).toBeUndefined()
    }),
  )
})
