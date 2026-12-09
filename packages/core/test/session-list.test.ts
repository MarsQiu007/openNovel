import { describe, expect } from "bun:test"
import { DateTime, Effect, Layer } from "effect"
import { Database } from "@opennovel-ai/core/database/database"
import { AppNodeBuilder } from "@opennovel-ai/core/effect/app-node-builder"
import { LayerNode } from "@opennovel-ai/core/effect/layer-node"
import { EventV2 } from "@opennovel-ai/core/event"
import { Location } from "@opennovel-ai/core/location"
import { ProjectV2 } from "@opennovel-ai/core/project"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionExecution } from "@opennovel-ai/core/session/execution"
import { SessionProjector } from "@opennovel-ai/core/session/projector"
import { SessionStore } from "@opennovel-ai/core/session/store"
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

const fixture = Effect.fn("sessionListFixture")(function* () {
    const session = yield* SessionV2.Service
    const first = yield* session.create({ location, title: "first" })
    const second = yield* session.create({ location, title: "second" })
    const child = yield* session.create({ parentID: first.id, title: "child" })
    const archived = yield* session.create({ location, title: "archived" })
    const archivedChild = yield* session.create({ parentID: second.id, title: "archived-child" })
    yield* session.update({ sessionID: archived.id, archived: 100 })
    yield* session.update({ sessionID: archivedChild.id, archived: 100 })
    return { session, first, second, child, archived, archivedChild }
  })

function ids(sessions: readonly SessionV2.Info[]) {
  return sessions.map((session) => session.id)
}

describe("SessionV2.list filters", () => {
  it.effect("filters roots and archive status without changing defaults", () =>
    Effect.gen(function* () {
      const { session, first, second, child, archived, archivedChild } = yield* fixture()
      const all = [first.id, second.id, child.id, archived.id, archivedChild.id]

      expect(ids(yield* session.list()).sort()).toEqual(all.sort())
      expect(ids(yield* session.list({ roots: false })).sort()).toEqual(all.sort())
      expect(ids(yield* session.list({ roots: true })).sort()).toEqual([first.id, second.id, archived.id].sort())
      expect(ids(yield* session.list({ archived: false })).sort()).toEqual([first.id, second.id, child.id].sort())
      expect(ids(yield* session.list({ archived: true })).sort()).toEqual([archived.id, archivedChild.id].sort())
      expect(ids(yield* session.list({ roots: true, archived: false })).sort()).toEqual([first.id, second.id].sort())
      expect(ids(yield* session.list({ roots: true, archived: true }))).toEqual([archived.id])
    }),
  )

  it.effect("keeps combined filters across anchor pages", () =>
    Effect.gen(function* () {
      const { session, first, second } = yield* fixture()
      const firstPage = yield* session.list({ roots: true, archived: false, order: "asc", limit: 1 })
      expect(firstPage).toHaveLength(1)
      const last = firstPage[0]!
      const secondPage = yield* session.list({
        roots: true,
        archived: false,
        order: "asc",
        limit: 1,
        anchor: {
          id: last.id,
          time: DateTime.toEpochMillis(last.time.created),
          direction: "next",
        },
      })

      expect(ids(secondPage)).toHaveLength(1)
      expect(ids(firstPage).concat(ids(secondPage)).sort()).toEqual([first.id, second.id].sort())
      expect(secondPage[0]!.parentID).toBeUndefined()
      expect(secondPage[0]!.time.archived).toBeUndefined()
    }),
  )
})
