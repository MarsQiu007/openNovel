export * as SubagentJob from "./subagent-job"

import { Context, Effect, Layer, Scope } from "effect"
import { BackgroundJob } from "../background-job"
import { makeGlobalNode, Node } from "../effect/app-node"
import { Identifier } from "../id/id"
import { KV } from "../kv"
import { LocationServiceMap } from "../location-service-map"
import { SessionV2 } from "../session"
import { SessionMessage } from "./message"
import { SessionStore } from "./store"
import { SubagentArchive } from "./subagent-archive"
import { SubagentCompletion } from "./subagent-completion"

type Recovery = Extract<BackgroundJob.Recovery, { kind: "subagent" }>

export interface Interface {
  start: (
    recovery: Recovery,
    options?: { generation?: string; notificationID?: SessionMessage.ID; attempts?: number },
  ) => Effect.Effect<BackgroundJob.Info>
  background: (recovery: Recovery) => Effect.Effect<void, SessionV2.NotFoundError>
  notify: (recovery: Recovery, generation: string) => Effect.Effect<void, SessionV2.NotFoundError>
  finish: (
    recovery: Recovery,
    info: Pick<BackgroundJob.Info, "status" | "output" | "error" | "notificationID" | "metadata">,
    options: { delivery: "foreground" | "background"; resume?: boolean },
  ) => Effect.Effect<void, SessionV2.NotFoundError>
}

export class Service extends Context.Service<Service, Interface>()("@opennovel/v2/SubagentJob") {}

const make: Effect.Effect<
  Interface,
  never,
  | SessionV2.Service
  | BackgroundJob.Service
  | SessionStore.Service
  | KV.Service
  | LocationServiceMap.Service
  | Scope.Scope
> = Effect.gen(function* () {
  const sessions = yield* SessionV2.Service
  const jobs = yield* BackgroundJob.Service
  const store = yield* SessionStore.Service
  const kv = yield* KV.Service
  const locations = yield* LocationServiceMap.Service
  const scope = yield* Scope.Scope
  const context = yield* Effect.context()
  const notifications = new Set<string>()

  const generationOf = (info: Pick<BackgroundJob.Info, "metadata" | "notificationID">, fallback: string) => {
    const generation = info.metadata?.generation
    return typeof generation === "string" ? generation : (info.notificationID ?? fallback)
  }

  const settle = (recovery: Recovery, generation: string) =>
    store.get(recovery.childSessionID).pipe(
      Effect.flatMap((child) => {
        if (!child) return Effect.succeed("failed" as const)
        return SubagentArchive.Service.pipe(
          Effect.flatMap((archive) => archive.settle(recovery, generation)),
          Effect.provide(locations.get(child.location)),
          Effect.catchCause((cause) =>
            Effect.logWarning("子代理归档协调器不可用", { cause, childSessionID: child.id }).pipe(
              Effect.as("failed" as const),
            ),
          ),
        )
      }),
    )

  const finish: Interface["finish"] = Effect.fn("SubagentJob.finish")(function* (recovery, info, options) {
    if (info.status === "running") return
    const generation = generationOf(info, Identifier.ascending("job"))
    if (options.delivery === "background") {
      yield* SubagentCompletion.deliver(sessions, jobs, { ...info, recovery, resume: options.resume })
    } else if (info.notificationID) {
      yield* jobs.markBackgroundDelivered(info.notificationID)
    }
    const outcome = yield* settle(recovery, generation)
    // 延期必须保留恢复记录；归档成功、不可重试失败或代次取代才可清账。
    if (outcome !== "deferred" && info.notificationID) yield* jobs.completeBackground(info.notificationID)
  })

  const notify = Effect.fn("SubagentJob.notify")(function* (recovery: Recovery, generation: string) {
    const key = `${recovery.childSessionID}:${generation}`
    if (notifications.has(key)) return
    notifications.add(key)
    yield* Effect.gen(function* () {
      const result = yield* jobs.wait({ id: recovery.childSessionID, generation })
      if (!result.info) return
      const actual = generationOf(result.info, generation)
      if (actual !== generation) return
      yield* finish(recovery, result.info, { delivery: "background" })
    }).pipe(
      Effect.ensuring(Effect.sync(() => notifications.delete(key))),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.provideContext(context),
    )
  })

  return Service.of({
    start: (recovery, options) =>
      Effect.gen(function* () {
        const previous = yield* jobs.get(recovery.childSessionID)
        const runningGeneration =
          previous?.status === "running" && typeof previous.metadata?.generation === "string"
            ? previous.metadata.generation
            : undefined
        const generation = runningGeneration ?? options?.generation ?? Identifier.ascending("job")
        const notificationID =
          previous?.status === "running"
            ? (previous.notificationID ?? options?.notificationID ?? SessionMessage.ID.create())
            : (options?.notificationID ?? SessionMessage.ID.create())
        const info = yield* jobs.start({
          id: recovery.childSessionID,
          type: "subagent",
          title: recovery.description,
          metadata: { generation },
          notificationID,
          recovery,
          ...(options?.attempts === undefined ? {} : { attempts: options.attempts }),
          run: Effect.gen(function* () {
            yield* sessions.resume(recovery.childSessionID)
            const messages = yield* sessions.messages({
              sessionID: recovery.childSessionID,
              order: "desc",
              limit: 20,
            })
            const assistant = messages.find(
              (message): message is SessionMessage.Assistant =>
                message.type === "assistant" && message.time.completed !== undefined && message.error === undefined,
            )
            return SubagentCompletion.text(assistant)
          }),
        })
        const actual = generationOf(info, generation)
        if (previous?.status !== "running")
          yield* kv.set(SubagentArchive.latestGenerationKey(recovery.childSessionID), { generation: actual })
        return info
      }).pipe(Effect.provideContext(context)),
    background: Effect.fn("SubagentJob.background")(function* (recovery) {
      const info = yield* jobs.background(recovery.childSessionID)
      if (info) yield* notify(recovery, generationOf(info, Identifier.ascending("job")))
    }),
    notify,
    finish,
  })
})

export const node: Node.GlobalNode<Service> = makeGlobalNode({
  service: Service,
  layer: Layer.effect(Service, make),
  deps: [SessionV2.node, BackgroundJob.node, SessionStore.node, KV.node, LocationServiceMap.node],
})
