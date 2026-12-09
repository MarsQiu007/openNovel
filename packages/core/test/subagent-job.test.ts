import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { DateTime, Deferred, Effect, Fiber, Layer, Ref } from "effect"
import { AgentV2 } from "@opennovel-ai/core/agent"
import { BackgroundJob } from "@opennovel-ai/core/background-job"
import { Database } from "@opennovel-ai/core/database/database"
import { AppNodeBuilder } from "@opennovel-ai/core/effect/app-node-builder"
import { LayerNode } from "@opennovel-ai/core/effect/layer-node"
import { EventV2 } from "@opennovel-ai/core/event"
import { KV } from "@opennovel-ai/core/kv"
import { LocationServiceMap } from "@opennovel-ai/core/location-service-map"
import { Location } from "@opennovel-ai/core/location"
import { ProjectV2 } from "@opennovel-ai/core/project"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionExecution } from "@opennovel-ai/core/session/execution"
import { SessionRestart } from "@opennovel-ai/core/session/execution/restart"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionInputTable, SessionTable } from "@opennovel-ai/core/session/sql"
import { SessionStore } from "@opennovel-ai/core/session/store"
import { SessionWorkRun } from "@opennovel-ai/core/session/work-run"
import { SessionWorkRunRecovery } from "@opennovel-ai/core/session/work-run-recovery"
import { SubagentArchive } from "@opennovel-ai/core/session/subagent-archive"
import { SubagentCompletion } from "@opennovel-ai/core/session/subagent-completion"
import { SubagentJob } from "@opennovel-ai/core/session/subagent-job"
import { testEffect } from "./lib/effect"

const location = Location.Ref.make({ directory: AbsolutePath.make(process.cwd()) })

const wakeCalls: SessionV2.ID[] = []
// 受控 resume 门：特定 child 的 resume 阻塞到测试放行，用于制造「调用方 scope
// 已关闭、作业仍在运行」的窗口
let gatedChild: SessionV2.ID | undefined
let gate: Deferred.Deferred<void> | undefined
let wakeImpl: (sessionID: SessionV2.ID) => Effect.Effect<void> = (sessionID) =>
  Effect.sync(() => {
    wakeCalls.push(sessionID)
  })
const execution = Layer.succeed(
  SessionExecution.Service,
  SessionExecution.Service.of({
    active: Effect.sync(() => new Set<SessionV2.ID>()),
    resume: (sessionID) =>
      gate !== undefined && sessionID === gatedChild
        ? Deferred.await(gate).pipe(Effect.andThen(Effect.sync(() => void wakeCalls.push(sessionID))))
        : Effect.sync(() => void wakeCalls.push(sessionID)),
    interrupt: () => Effect.void,
    wait: () => Effect.void,
    wake: (sessionID) => wakeImpl(sessionID),
  }),
)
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
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionStore.node,
      SessionV2.node,
      BackgroundJob.node,
      KV.node,
      LocationServiceMap.node,
      SubagentArchive.node,
      SessionWorkRun.node,
      SessionWorkRunRecovery.node,
      SubagentJob.node,
      SessionRestart.node,
    ]),
    [
      [SessionExecution.node, execution],
      [ProjectV2.node, projects],
    ],
  ),
)

const resetWake = () => {
  wakeCalls.length = 0
  wakeImpl = (sessionID) =>
    Effect.sync(() => {
      wakeCalls.push(sessionID)
    })
}

const generationOf = (info: BackgroundJob.Info) => {
  const generation = info.metadata?.generation
  if (typeof generation !== "string") throw new Error("子代理 generation 缺失")
  return generation
}

const inputRows = (messageID: SessionMessage.ID) =>
  Database.Service.use(({ db }) =>
    db.select().from(SessionInputTable).where(eq(SessionInputTable.id, messageID)).all().pipe(Effect.orDie),
  )

const eventually = <R>(check: Effect.Effect<boolean, never, R>) => {
  const loop: Effect.Effect<void, never, R> = Effect.flatMap(check, (ok) =>
    ok ? Effect.void : Effect.sleep(5).pipe(Effect.andThen(loop)),
  )
  return loop
}

const recoveryOf = (
  parentID: SessionV2.ID,
  childID: SessionV2.ID,
): Extract<BackgroundJob.Recovery, { kind: "subagent" }> => ({
  kind: "subagent",
  parentSessionID: parentID,
  childSessionID: childID,
  agent: "helper",
  description: "章节",
})

describe("SubagentJob", () => {
  it.effect("deliver is idempotent by notificationID and honors resume false", () =>
    Effect.gen(function* () {
      wakeCalls.length = 0
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const parent = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const notificationID = SessionMessage.ID.create()
      const input = {
        status: "completed" as const,
        output: "写完了",
        notificationID,
        recovery: recoveryOf(parent.id, child.id),
        resume: false,
      }

      yield* SubagentCompletion.deliver(sessions, jobs, input)
      yield* SubagentCompletion.deliver(sessions, jobs, input)
      const rows = yield* inputRows(notificationID)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.prompt.text).toContain('state="completed"')
      expect(rows[0]?.prompt.text).toContain("写完了")
      // resume:false 只落库，不唤醒父会话
      expect(wakeCalls).toEqual([])

      // error 状态走 error 文案分支；默认 resume 语义唤醒父会话
      const failedID = SessionMessage.ID.create()
      yield* SubagentCompletion.deliver(sessions, jobs, {
        status: "error",
        error: "炸了",
        notificationID: failedID,
        recovery: recoveryOf(parent.id, child.id),
      })
      const failedRows = yield* inputRows(failedID)
      expect(failedRows[0]?.prompt.text).toContain('state="error"')
      expect(failedRows[0]?.prompt.text).toContain("炸了")
      expect(wakeCalls).toEqual([parent.id])
    }),
  )

  it.effect("deliver marks delivery but retains the record until archive settles", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const parent = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(parent.id, child.id)
      const notificationID = SessionMessage.ID.create()
      yield* jobs.start({
        id: child.id,
        type: "subagent",
        recovery,
        notificationID,
        metadata: { generation: "generation-deliver" },
        run: Effect.succeed("done"),
      })
      yield* jobs.background(child.id)
      yield* jobs.wait({ id: child.id })

      yield* SubagentCompletion.deliver(sessions, jobs, {
        status: "completed",
        output: "done",
        notificationID,
        recovery,
        resume: false,
      })

      expect(yield* jobs.pendingBackground).toEqual([
        expect.objectContaining({ notificationID, delivered: true, generation: "generation-deliver" }),
      ])
      yield* jobs.completeBackground(notificationID)
    }),
  )

  it.effect("completion observer outlives the caller scope", () =>
    Effect.gen(function* () {
      wakeCalls.length = 0
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const parent = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(parent.id, child.id)
      gate = yield* Deferred.make<void>()
      gatedChild = child.id

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* subagents.start(recovery)
          yield* subagents.background(recovery)
        }),
      )
      const record = yield* jobs.get(child.id)
      const notificationID = record?.notificationID
      expect(record?.status).toBe("running")
      expect(notificationID).toBeDefined()
      // gate 未放行：作业 run 仍阻塞，调用方 scope 关闭不影响它
      expect(wakeCalls).toEqual([])

      yield* Deferred.succeed(gate, undefined)
      yield* eventually(Effect.map(inputRows(notificationID!), (rows) => rows.length === 1))
      expect(wakeCalls.filter((id) => id === parent.id)).toHaveLength(1)
    }),
  )

  it.live("background after the job already finished delivers once", () =>
    Effect.gen(function* () {
      wakeCalls.length = 0
      gatedChild = undefined
      gate = undefined
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const parent = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(parent.id, child.id)

      // 作业先于 background 完成：run 同步跑完（stub resume + 无 assistant → NO_TEXT）
      yield* subagents.start(recovery)
      expect((yield* jobs.get(child.id))?.status).toBe("completed")

      // recovery 作业的 background 仍成立，通知照常送达；重复调用按代际去重。
      // 送达触发 completeBackground 清账，作业可能已移除，故按父会话通知行断言
      yield* subagents.background(recovery)
      yield* subagents.background(recovery)
      yield* eventually(
        Effect.map(
          Database.Service.use(({ db }) =>
            db
              .select()
              .from(SessionInputTable)
              .where(eq(SessionInputTable.session_id, parent.id))
              .all()
              .pipe(Effect.orDie),
          ),
          (rows) => rows.length === 1,
        ),
      )
      expect(wakeCalls.filter((id) => id === parent.id)).toHaveLength(1)
      yield* eventually(
        Effect.map(
          SessionStore.Service.use((store) => store.get(child.id)),
          (info) => info?.time.archived !== undefined,
        ),
      )
      expect((yield* sessions.get(child.id)).time.archived).toBeDefined()
      expect(yield* jobs.pendingBackground).toEqual([])
    }),
  )

  it.effect("delivers an old generation result without settling the new generation", () =>
    Effect.gen(function* () {
      wakeCalls.length = 0
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const parent = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(parent.id, child.id)

      const first = yield* subagents.start(recovery)
      const firstGeneration = generationOf(first)
      yield* jobs.wait({ id: child.id })
      const second = yield* subagents.start(recovery)
      const secondGeneration = generationOf(second)
      expect(secondGeneration).not.toBe(firstGeneration)
      expect(second.started_at).toBe(first.started_at)
      yield* subagents.notify(recovery, firstGeneration)
      yield* Effect.yieldNow
      const rows = yield* inputRows(first.notificationID!)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.prompt.text).toContain("Subagent completed without a text response.")
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
      expect(yield* inputRows(second.notificationID!)).toEqual([])
      yield* jobs.wait({ id: child.id })
    }),
  )

  for (const delivery of ["foreground", "background"] as const) {
    it.live(`defers ${delivery} delivery across restart and settles after WorkRun completion`, () =>
      Effect.gen(function* () {
        resetWake()
        gatedChild = undefined
        gate = undefined
        const sessions = yield* SessionV2.Service
        const jobs = yield* BackgroundJob.Service
        const subagents = yield* SubagentJob.Service
        const restart = yield* SessionRestart.Service
        const workrun = yield* SessionWorkRun.Service
        const parent = yield* sessions.create({ location })
        const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
        const recovery = recoveryOf(parent.id, child.id)
        const run = yield* workrun.create({ sessionID: child.id, goal: "章节", items: ["起草"] })
        yield* workrun.pause(child.id)

        yield* subagents.start(recovery)
        if (delivery === "background") yield* jobs.background(child.id)
        const result = yield* jobs.wait({ id: child.id })
        yield* subagents.finish(recovery, result.info!, { delivery })

        expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
        const deferred = yield* jobs.pendingBackground
        expect(deferred).toHaveLength(1)
        expect(deferred[0]).toMatchObject({ generation: result.info!.metadata?.generation, delivered: true, delivery })
        const expectedNotifications = delivery === "background" ? 1 : 0
        expect(yield* inputRows(result.info!.notificationID!)).toHaveLength(expectedNotifications)

        yield* restart.recover
        yield* restart.recover
        expect(yield* inputRows(result.info!.notificationID!)).toHaveLength(expectedNotifications)
        expect(wakeCalls.filter((id) => id === parent.id)).toHaveLength(expectedNotifications)
        expect(yield* jobs.pendingBackground).toHaveLength(1)

        yield* workrun.resume(child.id)
        yield* workrun.claimNext(run.id)
        yield* workrun.completeItem(run.id, 0)
        yield* workrun.complete(run.id)
        yield* eventually(
          Effect.gen(function* () {
            const current = yield* SessionStore.Service.use((store) => store.get(child.id))
            const pending = yield* jobs.pendingBackground
            return current?.time.archived !== undefined && pending.length === 0
          }),
        )
        expect((yield* sessions.get(parent.id)).time.archived).toBeUndefined()
        expect(yield* inputRows(result.info!.notificationID!)).toHaveLength(expectedNotifications)
      }),
    )
  }

  it.live("archives descendants before terminal ancestors and clears both records", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const main = yield* sessions.create({ location })
      const parent = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const parentRecovery = recoveryOf(main.id, parent.id)
      const childRecovery = recoveryOf(parent.id, child.id)

      yield* subagents.start(parentRecovery)
      const parentResult = yield* jobs.wait({ id: parent.id })
      yield* subagents.start(childRecovery)
      const childResult = yield* jobs.wait({ id: child.id })
      yield* subagents.finish(parentRecovery, parentResult.info!, { delivery: "foreground" })

      expect((yield* sessions.get(parent.id)).time.archived).toBeUndefined()
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
      expect(yield* jobs.pendingBackground).toHaveLength(2)

      yield* subagents.finish(childRecovery, childResult.info!, { delivery: "foreground" })
      yield* eventually(
        Effect.gen(function* () {
          const parentInfo = yield* SessionStore.Service.use((store) => store.get(parent.id))
          const childInfo = yield* SessionStore.Service.use((store) => store.get(child.id))
          const pending = yield* jobs.pendingBackground
          return (
            parentInfo?.time.archived !== undefined && childInfo?.time.archived !== undefined && pending.length === 0
          )
        }),
      )
      expect((yield* sessions.get(main.id)).time.archived).toBeUndefined()
    }),
  )

  it.live("does not revoke manual unarchive without a new generation", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const archive = yield* SubagentArchive.Service
      const main = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(main.id, child.id)

      yield* subagents.start(recovery)
      const first = yield* jobs.wait({ id: child.id })
      yield* subagents.finish(recovery, first.info!, { delivery: "foreground" })
      expect((yield* sessions.get(child.id)).time.archived).toBeDefined()
      expect(yield* jobs.pendingBackground).toEqual([])

      yield* sessions.update({ sessionID: child.id, archived: null })
      yield* archive.review(child.id)
      yield* Effect.sleep(20)
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()

      yield* subagents.start(recovery)
      const second = yield* jobs.wait({ id: child.id })
      yield* subagents.finish(recovery, second.info!, { delivery: "foreground" })
      expect((yield* sessions.get(child.id)).time.archived).toBeDefined()
    }),
  )

  it.effect("restores and compensates each archived node without changing the main session", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const kv = yield* KV.Service
      const archive = yield* SubagentArchive.Service
      const main = yield* sessions.create({ location })
      const other = yield* sessions.create({ location })
      const parent = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      yield* sessions.update({ sessionID: main.id, archived: 101 })
      yield* sessions.update({ sessionID: parent.id, archived: 202 })
      yield* sessions.update({ sessionID: child.id, archived: 303 })
      yield* kv.set(SubagentArchive.latestGenerationKey(parent.id), { generation: "parent-generation" })
      yield* kv.set(SubagentArchive.latestGenerationKey(child.id), { generation: "child-generation" })

      const invalid = yield* archive
        .admit({ sessionID: child.id, parentSessionID: other.id }, Effect.succeed("invalid"))
        .pipe(Effect.flip)
      expect(invalid.message).toContain("续用会话父级不匹配")
      expect(DateTime.toEpochMillis((yield* sessions.get(parent.id)).time.archived!)).toBe(202)
      expect(DateTime.toEpochMillis((yield* sessions.get(child.id)).time.archived!)).toBe(303)

      expect(yield* archive.admit({ sessionID: child.id, parentSessionID: parent.id }, Effect.succeed("ok"))).toBe("ok")
      expect(DateTime.toEpochMillis((yield* sessions.get(main.id)).time.archived!)).toBe(101)
      expect((yield* sessions.get(parent.id)).time.archived).toBeUndefined()
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()

      yield* sessions.update({ sessionID: parent.id, archived: 404 })
      yield* sessions.update({ sessionID: child.id, archived: 505 })
      const failed = yield* archive
        .admit({ sessionID: child.id, parentSessionID: parent.id }, Effect.fail(new Error("admission failed")))
        .pipe(Effect.flip)
      expect(failed.message).toBe("admission failed")
      expect(DateTime.toEpochMillis((yield* sessions.get(parent.id)).time.archived!)).toBe(404)
      expect(DateTime.toEpochMillis((yield* sessions.get(child.id)).time.archived!)).toBe(505)

      yield* sessions.update({ sessionID: parent.id, archived: 606 })
      yield* sessions.update({ sessionID: child.id, archived: 707 })
      const committed = yield* Ref.make(false)
      yield* archive
        .admit(
          { sessionID: child.id, parentSessionID: parent.id, committed },
          Ref.set(committed, true).pipe(Effect.andThen(Effect.fail(new Error("job registration failed")))),
        )
        .pipe(Effect.ignore)
      expect((yield* sessions.get(parent.id)).time.archived).toBeUndefined()
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
    }),
  )

  it.effect("rolls back WorkRun visibility and paused state when wake fails", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const kv = yield* KV.Service
      const workrun = yield* SessionWorkRun.Service
      const workrunRecovery = yield* SessionWorkRunRecovery.Service
      const main = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const run = yield* workrun.create({ sessionID: child.id, goal: "章节", items: ["起草"] })
      yield* workrun.pause(child.id)
      yield* kv.set(SubagentArchive.latestGenerationKey(child.id), { generation: "child-generation" })
      yield* sessions.update({ sessionID: child.id, archived: 808 })
      wakeImpl = () => Effect.die(new Error("wake transport down"))

      const exit = yield* workrunRecovery.resumeWorkRun(child.id).pipe(Effect.exit)
      expect(exit._tag).toBe("Failure")
      expect(DateTime.toEpochMillis((yield* sessions.get(child.id)).time.archived!)).toBe(808)
      expect((yield* workrun.current(child.id))?.status).toBe("paused")
      expect((yield* sessions.get(main.id)).time.archived).toBeUndefined()
      expect(run.status).toBe("active")
      resetWake()
    }),
  )

  it.effect("preserves a delivered result when the archive write fails", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const { db } = yield* Database.Service
      const main = yield* sessions.create({ location })
      const child = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(main.id, child.id)
      yield* subagents.start(recovery)
      const result = yield* jobs.wait({ id: child.id })
      const trigger = `block_archive_${child.id.replaceAll("-", "_")}`
      yield* db
        .run(
          `CREATE TRIGGER ${trigger} BEFORE UPDATE OF time_archived ON session WHEN NEW.id = '${child.id}' AND NEW.time_archived IS NOT NULL BEGIN SELECT RAISE(ABORT, 'archive blocked'); END`,
        )
        .pipe(Effect.orDie)

      yield* subagents
        .finish(recovery, result.info!, { delivery: "background" })
        .pipe(Effect.ensuring(db.run(`DROP TRIGGER ${trigger}`).pipe(Effect.orDie)))

      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
      expect(yield* jobs.pendingBackground).toEqual([])
      const rows = yield* inputRows(result.info!.notificationID!)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.prompt.text).toContain('state="completed"')
      expect(rows[0]?.prompt.text).toContain("Subagent completed without a text response.")
    }),
  )

  it.live("restores an archived subagent chain before explicitly resuming WorkRun", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const kv = yield* KV.Service
      const workrun = yield* SessionWorkRun.Service
      const workrunRecovery = yield* SessionWorkRunRecovery.Service
      const main = yield* sessions.create({ location })
      const parent = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      yield* workrun.create({ sessionID: child.id, goal: "章节", items: ["起草"] })
      yield* workrun.pause(child.id)
      yield* kv.set(SubagentArchive.latestGenerationKey(parent.id), { generation: "parent-generation" })
      yield* kv.set(SubagentArchive.latestGenerationKey(child.id), { generation: "child-generation" })
      yield* sessions.update({ sessionID: parent.id, archived: 111 })
      yield* sessions.update({ sessionID: child.id, archived: 222 })

      const resumed = yield* workrunRecovery.resumeWorkRun(child.id)
      expect(resumed.status).toBe("active")
      expect((yield* sessions.get(parent.id)).time.archived).toBeUndefined()
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
      expect((yield* sessions.get(main.id)).time.archived).toBeUndefined()
      expect(wakeCalls).toEqual([child.id])
    }),
  )

  it.effect("fails closed for cycles, missing parents, cross-location lineage, and agent mismatch", () =>
    Effect.gen(function* () {
      resetWake()
      const sessions = yield* SessionV2.Service
      const jobs = yield* BackgroundJob.Service
      const subagents = yield* SubagentJob.Service
      const archive = yield* SubagentArchive.Service
      const { db } = yield* Database.Service
      const main = yield* sessions.create({ location })
      const parent = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
      const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
      const recovery = recoveryOf(parent.id, child.id)
      const started = yield* subagents.start(recovery)
      yield* jobs.wait({ id: child.id })
      const generation = generationOf(started)

      yield* db
        .update(SessionTable)
        .set({ parent_id: child.id })
        .where(eq(SessionTable.id, main.id))
        .run()
        .pipe(Effect.orDie)
      expect(yield* archive.settle(recovery, generation)).toBe("failed")
      yield* db
        .update(SessionTable)
        .set({ parent_id: null })
        .where(eq(SessionTable.id, main.id))
        .run()
        .pipe(Effect.orDie)

      yield* db
        .update(SessionTable)
        .set({ parent_id: SessionV2.ID.make("ses_missing_parent") })
        .where(eq(SessionTable.id, main.id))
        .run()
        .pipe(Effect.orDie)
      expect(yield* archive.settle(recovery, generation)).toBe("failed")
      yield* db
        .update(SessionTable)
        .set({ parent_id: null })
        .where(eq(SessionTable.id, main.id))
        .run()
        .pipe(Effect.orDie)

      yield* db
        .update(SessionTable)
        .set({ directory: AbsolutePath.make("/elsewhere") })
        .where(eq(SessionTable.id, parent.id))
        .run()
        .pipe(Effect.orDie)
      expect(yield* archive.settle(recovery, generation)).toBe("failed")
      yield* db
        .update(SessionTable)
        .set({ directory: parent.location.directory })
        .where(eq(SessionTable.id, parent.id))
        .run()
        .pipe(Effect.orDie)

      yield* db
        .update(SessionTable)
        .set({ agent: "other" })
        .where(eq(SessionTable.id, child.id))
        .run()
        .pipe(Effect.orDie)
      expect(yield* archive.settle(recovery, generation)).toBe("failed")
      expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
      expect((yield* sessions.get(main.id)).time.archived).toBeUndefined()
    }),
  )

it.live("serializes an old terminal settlement against new generation admission", () =>
  Effect.gen(function* () {
    resetWake()
    const sessions = yield* SessionV2.Service
    const jobs = yield* BackgroundJob.Service
    const subagents = yield* SubagentJob.Service
    const scope = yield* Effect.scope
    const locations = yield* LocationServiceMap.Service
    const archive = yield* SubagentArchive.Service.pipe(Effect.provide(locations.get(location)))
    const main = yield* sessions.create({ location })
    const child = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
    const recovery = recoveryOf(main.id, child.id)
    yield* subagents.start(recovery)
    const old = yield* jobs.wait({ id: child.id })
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const admitted = yield* archive.admit(
      { sessionID: child.id, parentSessionID: main.id },
      Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined)
        yield* Deferred.await(release)
        return yield* subagents.start(recovery)
      }),
    ).pipe(Effect.forkIn(scope))
    yield* Deferred.await(entered)
    yield* jobs.markBackgroundDelivered(old.info!.notificationID!)
    const oldFinish = yield* archive.settle(recovery, generationOf(old.info!)).pipe(Effect.forkIn(scope))
    yield* Effect.yieldNow
    yield* Deferred.succeed(release, undefined)
    const current = yield* Fiber.join(admitted)
    yield* Fiber.join(oldFinish)

    expect(current.metadata?.generation).not.toBe(old.info!.metadata?.generation)
    expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
    const currentResult = yield* jobs.wait({ id: child.id })
    yield* jobs.markBackgroundDelivered(currentResult.info!.notificationID!)
    expect(yield* archive.settle(recovery, generationOf(currentResult.info!))).toBe("archived")
    expect((yield* sessions.get(child.id)).time.archived).toBeDefined()
  }),
)

it.live("keeps a new descendant visible when old ancestor settlement was already waiting", () =>
  Effect.gen(function* () {
    resetWake()
    const sessions = yield* SessionV2.Service
    const jobs = yield* BackgroundJob.Service
    const subagents = yield* SubagentJob.Service
    const scope = yield* Effect.scope
    const locations = yield* LocationServiceMap.Service
    const archive = yield* SubagentArchive.Service.pipe(Effect.provide(locations.get(location)))
    const main = yield* sessions.create({ location })
    const parent = yield* sessions.create({ parentID: main.id, agent: AgentV2.ID.make("helper") })
    const parentRecovery = recoveryOf(main.id, parent.id)
    yield* subagents.start(parentRecovery)
    const old = yield* jobs.wait({ id: parent.id })
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const admitted = yield* archive.admit(
      { parentSessionID: parent.id },
      Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined)
        yield* Deferred.await(release)
        const child = yield* sessions.create({ parentID: parent.id, agent: AgentV2.ID.make("helper") })
        yield* subagents.start(recoveryOf(parent.id, child.id))
        return child
      }),
    ).pipe(Effect.forkIn(scope))
    yield* Deferred.await(entered)
    yield* jobs.markBackgroundDelivered(old.info!.notificationID!)
    const oldFinish = yield* archive.settle(parentRecovery, generationOf(old.info!)).pipe(Effect.forkIn(scope))
    yield* Effect.yieldNow
    yield* Deferred.succeed(release, undefined)
    const child = yield* Fiber.join(admitted)
    yield* Fiber.join(oldFinish)

    expect((yield* sessions.get(parent.id)).time.archived).toBeUndefined()
    expect((yield* sessions.get(child.id)).time.archived).toBeUndefined()
    const childResult = yield* jobs.wait({ id: child.id })
    yield* jobs.markBackgroundDelivered(childResult.info!.notificationID!)
    expect(yield* archive.settle(recoveryOf(parent.id, child.id), generationOf(childResult.info!))).toBe("archived")
    yield* eventually(
      Effect.map(SessionStore.Service.use((store) => store.get(parent.id)), (info) => info?.time.archived !== undefined),
    )
    expect(yield* jobs.pendingBackground).toEqual([])
  }),
)

})
