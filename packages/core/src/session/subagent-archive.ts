export * as SubagentArchive from "./subagent-archive"

import { Context, DateTime, Effect, Layer, Ref, Stream } from "effect"
import { BackgroundJob } from "../background-job"
import { KeyedMutex } from "../effect/keyed-mutex"
import { makeLocationNode, Node } from "../effect/app-node"
import { KV } from "../kv"
import { EventV2 } from "../event"
import { SessionEvent } from "./event"
import { SessionExecution } from "./execution"
import { SessionV2 } from "../session"
import { SessionSchema } from "./schema"
import { SessionStore } from "./store"
import { SessionWorkRun } from "./work-run"

type Recovery = Extract<BackgroundJob.Recovery, { kind: "subagent" }>
export type Settlement = "archived" | "deferred" | "superseded" | "failed"

export const latestGenerationKey = (sessionID: SessionSchema.ID) => `job.subagent-generation/${sessionID}`

export interface Interface {
  readonly settle: (recovery: Recovery, generation: string) => Effect.Effect<Settlement>
  readonly review: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly admit: <A, E, R>(
    input: {
      readonly sessionID?: SessionSchema.ID
      readonly parentSessionID?: SessionSchema.ID
      readonly committed?: Ref.Ref<boolean>
    },
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | Error, R>
}

export class Service extends Context.Service<Service, Interface>()("@opennovel/v2/SubagentArchive") {}

const sameLocation = (left: SessionSchema.Info["location"], right: SessionSchema.Info["location"]) =>
  left.directory === right.directory && left.workspaceID === right.workspaceID

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* SessionV2.Service
    const store = yield* SessionStore.Service
    const execution = yield* SessionExecution.Service
    const workrun = yield* SessionWorkRun.Service
    const jobs = yield* BackgroundJob.Service
    const events = yield* EventV2.Service
    const kv = yield* KV.Service
    const locks = KeyedMutex.makeUnsafe<string>()

    const chain = (sessionID: SessionSchema.ID): Effect.Effect<SessionSchema.Info[], Error> =>
      Effect.gen(function* () {
        const result: SessionSchema.Info[] = []
        const visited = new Set<string>()
        let current = yield* store.get(sessionID)
        if (!current) return yield* Effect.fail(new Error(`子代理家族会话缺失: ${sessionID}`))
        const location = current.location
        while (current) {
          if (visited.has(current.id)) return yield* Effect.fail(new Error(`子代理父链成环: ${current.id}`))
          if (!sameLocation(current.location, location))
            return yield* Effect.fail(new Error(`子代理家族跨 Location: ${current.id}`))
          visited.add(current.id)
          result.push(current)
          if (!current.parentID) break
          current = yield* store.get(current.parentID)
          if (!current) return yield* Effect.fail(new Error(`子代理父会话缺失: ${result.at(-1)?.parentID}`))
        }
        return result
      })

    const latest = (sessionID: SessionSchema.ID) =>
      kv.get(latestGenerationKey(sessionID)).pipe(
        Effect.map((record) => {
          if (!record || typeof record !== "object" || Array.isArray(record)) return undefined
          return "generation" in record && typeof record.generation === "string" ? record.generation : undefined
        }),
      )

    const descendants = (sessionID: SessionSchema.ID) =>
      Effect.gen(function* () {
        const result: SessionSchema.Info[] = []
        const queue = [sessionID]
        while (queue.length > 0) {
          const parent = queue.shift()!
          const children = yield* store.list({ parentID: parent })
          for (const child of children) {
            if (result.some((item) => item.id === child.id)) return yield* Effect.fail(new Error("子代理后代关系成环"))
            result.push(child)
            queue.push(child.id)
          }
        }
        return result
      })

    const archiveOne = (
      recovery: Recovery,
      generation: string,
      pending: readonly BackgroundJob.Background[],
    ): Effect.Effect<Settlement, Error> =>
      Effect.gen(function* () {
        const [currentGeneration, target, activeJobs] = yield* Effect.all([
          latest(recovery.childSessionID),
          store.get(recovery.childSessionID),
          jobs.get(recovery.childSessionID),
        ])
        if (currentGeneration !== undefined && currentGeneration !== generation) return "superseded"
        const activeGeneration = activeJobs?.metadata?.generation
        if (typeof activeGeneration === "string" && activeGeneration !== generation) return "superseded"
        if (activeJobs?.status === "running") return "deferred"
        if (
          !target ||
          !target.parentID ||
          target.parentID !== recovery.parentSessionID ||
          target.agent !== recovery.agent
        )
          return "failed"

        const lineage = yield* chain(target.id)
        const root = lineage.at(-1)!
        if (!root.parentID && root.id === target.id) return "failed"
        const pendingForTarget = pending.filter(
          (record) => record.recovery.kind === "subagent" && record.recovery.childSessionID === target.id,
        )
        if (pendingForTarget.some((record) => record.status === "running" || record.delivered !== true))
          return "deferred"
        if ((yield* execution.active).has(target.id) || (yield* workrun.current(target.id)) !== undefined)
          return "deferred"

        const children = yield* descendants(target.id)
        for (const child of children) {
          if (!sameLocation(child.location, target.location))
            return yield* Effect.fail(new Error("子代理后代跨 Location"))
          const job = yield* jobs.get(child.id)
          if (job?.status === "running" || (yield* execution.active).has(child.id)) return "deferred"
          if ((yield* workrun.current(child.id)) !== undefined) return "deferred"
          if (child.time.archived === undefined) return "deferred"
          if (
            pending.some(
              (record) =>
                record.recovery.kind === "subagent" &&
                record.recovery.childSessionID === child.id &&
                (record.status === "running" || record.delivered !== true),
            )
          )
            return "deferred"
        }

        if (target.time.archived === undefined) {
          const archived = DateTime.toEpochMillis(yield* DateTime.now)
          yield* sessions
            .update({ sessionID: target.id, archived })
            .pipe(Effect.mapError((error) => new Error(String(error))))
        }

        const parentRecord = pending.find(
          (record): record is BackgroundJob.Background & { recovery: Recovery } =>
            record.recovery.kind === "subagent" &&
            record.recovery.childSessionID === target.parentID &&
            record.status !== "running" &&
            record.delivered === true,
        )
        if (parentRecord) {
          const outcome = yield* archiveOne(
            parentRecord.recovery,
            parentRecord.generation ?? parentRecord.notificationID,
            pending,
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("子代理祖先归档重评失败", {
                cause,
                sessionID: parentRecord.recovery.childSessionID,
              }).pipe(Effect.as("failed" as const)),
            ),
          )
          if (outcome !== "deferred") yield* jobs.completeBackground(parentRecord.notificationID)
        }
        return "archived"
      })

    const settle = (recovery: Recovery, generation: string) =>
      chain(recovery.childSessionID).pipe(
        Effect.flatMap((lineage) => {
          const root = lineage.at(-1)!
          return locks.withLock(`${root.location.directory}:${root.id}`)(
            Effect.gen(function* () {
              const pending = yield* jobs.pendingBackground
              const outcome = yield* archiveOne(recovery, generation, pending)
              const record = pending.find(
                (item) =>
                  item.recovery.kind === "subagent" &&
                  item.recovery.childSessionID === recovery.childSessionID &&
                  (item.generation ?? item.notificationID) === generation,
              )
              if (outcome !== "deferred" && record?.delivered === true)
                yield* jobs.completeBackground(record.notificationID)
              return outcome
            }),
          )
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("子代理归档资格检查失败", { cause, recovery, generation }).pipe(
            Effect.as("failed" as const),
          ),
        ),
      )

    const restoreAndRun = <A, E, R>(
      input: {
        readonly sessionID?: SessionSchema.ID
        readonly parentSessionID?: SessionSchema.ID
        readonly committed?: Ref.Ref<boolean>
      },
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const anchor = input.sessionID ?? input.parentSessionID
        if (!anchor) return yield* Effect.fail(new Error("恢复子代理可见性缺少会话 ID"))
        const lineage = yield* chain(anchor)
        const root = lineage.at(-1)!
        return yield* locks.withLock(`${root.location.directory}:${root.id}`)(
          Effect.gen(function* () {
            const target = input.sessionID ? yield* store.get(input.sessionID) : undefined
            if (input.sessionID && !target) return yield* Effect.fail(new Error(`续用会话不存在: ${input.sessionID}`))
            if (target && input.parentSessionID && target.parentID !== input.parentSessionID)
              return yield* Effect.fail(new Error(`续用会话父级不匹配: ${target.id}`))
            const family = target ? yield* chain(target.id) : lineage
            const rootInfo = family.at(-1)!
            const restorable = yield* Effect.forEach(family, (info) =>
              info.id === target?.id
                ? Effect.succeed(true)
                : latest(info.id).pipe(Effect.map((generation) => generation !== undefined)),
            )
            const changed: Array<{ id: SessionSchema.ID; archived: number }> = []
            const restore = Effect.forEach(
              family.toReversed(),
              (info) =>
                Effect.gen(function* () {
                  const index = family.findIndex((item) => item.id === info.id)
                  if (info.id === rootInfo.id || info.time.archived === undefined || !restorable[index]) return
                  changed.push({ id: info.id, archived: DateTime.toEpochMillis(info.time.archived) })
                  yield* sessions.update({ sessionID: info.id, archived: null })
                }),
              { discard: true },
            )
            return yield* restore.pipe(
              Effect.andThen(effect),
              Effect.catchCause((cause) =>
                Effect.gen(function* () {
                  if (input.committed && (yield* Ref.get(input.committed))) return yield* Effect.failCause(cause)
                  yield* Effect.forEach(
                    changed.toReversed(),
                    (info) =>
                      sessions
                        .update({ sessionID: info.id, archived: info.archived })
                        .pipe(
                          Effect.catchCause((rollbackCause) =>
                            Effect.logWarning("子代理可见性回滚失败", { rollbackCause, sessionID: info.id }),
                          ),
                        ),
                    { discard: true },
                  )
                  return yield* Effect.failCause(cause)
                }),
              ),
            )
          }),
        )
      })

    const review = (sessionID: SessionSchema.ID) =>
      Effect.gen(function* () {
        const pending = yield* jobs.pendingBackground
        const related = yield* Effect.filter(pending, (record) => {
          if (record.recovery.kind !== "subagent" || record.status === "running" || record.delivered !== true)
            return Effect.succeed(false)
          return chain(record.recovery.childSessionID).pipe(
            Effect.map((lineage) => lineage.some((info) => info.id === sessionID)),
            Effect.orElseSucceed(() => false),
          )
        })
        yield* Effect.forEach(
          related,
          (record) => {
            if (record.recovery.kind !== "subagent") return Effect.void
            return settle(record.recovery, record.generation ?? record.notificationID).pipe(
              Effect.tap((outcome) =>
                outcome === "deferred" ? Effect.void : jobs.completeBackground(record.notificationID),
              ),
              Effect.ignore,
            )
          },
          { discard: true },
        )
      })

    const queuedReviews = new Set<string>()
    const runningReviews = new Set<string>()
    const scheduleReview = (sessionID: SessionSchema.ID) => {
      queuedReviews.add(sessionID)
      if (runningReviews.has(sessionID)) return Effect.void
      runningReviews.add(sessionID)
      const drain: Effect.Effect<void> = Effect.suspend(() => {
        if (!queuedReviews.delete(sessionID)) return Effect.void
        return review(sessionID).pipe(
          Effect.catchCause((cause) => Effect.logWarning("子代理事件归档重评失败", { cause, sessionID })),
          Effect.andThen(drain),
        )
      })
      return drain.pipe(
        Effect.ensuring(Effect.sync(() => runningReviews.delete(sessionID))),
        Effect.forkScoped({ startImmediately: true }),
        Effect.asVoid,
      )
    }

    yield* events.subscribe(SessionWorkRun.Event.Updated).pipe(
      Stream.runForEach((event) => scheduleReview(event.data.sessionID)),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* events.subscribe(SessionEvent.Updated).pipe(
      Stream.runForEach((event) =>
        event.data.archived === undefined ? Effect.void : scheduleReview(event.data.sessionID),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )

    return Service.of({
      settle,
      review,
      admit: restoreAndRun,
    })
  }),
)

export const node: Node.LocationNode<Service> = makeLocationNode({
  service: Service,
  layer,
  deps: [
    SessionV2.node,
    SessionStore.node,
    SessionExecution.node,
    SessionWorkRun.node,
    BackgroundJob.node,
    EventV2.node,
    KV.node,
  ],
})
