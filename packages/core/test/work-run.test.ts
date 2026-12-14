import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@opennovel-ai/core/database/database"
import { LayerNode } from "@opennovel-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opennovel-ai/core/effect/app-node-builder"
import { EventV2 } from "@opennovel-ai/core/event"
import { Project } from "@opennovel-ai/core/project"
import { ProjectTable } from "@opennovel-ai/core/project/sql"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionTable } from "@opennovel-ai/core/session/sql"
import { SessionWorkRun } from "@opennovel-ai/core/session/work-run"
import { testEffect } from "./lib/effect"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionWorkRun.node])),
)
const sessionID = SessionV2.ID.make("ses_workrun_test")
const LIMITS = { continuationLimit: 100, noProgressLimit: 3 }

const setup = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .insert(ProjectTable)
    .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values({
      id: sessionID,
      project_id: Project.ID.global,
      slug: "workrun",
      directory: "/project",
      title: "workrun",
      version: "test",
    })
    .run()
    .pipe(Effect.orDie)
})

const statusesOf = (run: { readonly items: ReadonlyArray<{ readonly status: string }> }) =>
  run.items.map((item) => item.status)

describe("SessionWorkRun", () => {
  it.effect("创建队列持久化单元清单并发布变更事件，重复创建被拒绝", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const events = yield* EventV2.Service
      const published: Array<unknown> = []
      const unsubscribe = yield* events.listen((event) =>
        Effect.sync(() => {
          if (event.type === "workrun.updated") published.push(event.data)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const run = yield* workrun.create({
        sessionID,
        goal: "逐章审查全书",
        items: ["第 1 章", "第 2 章", "第 3 章"],
      })
      expect(run.status).toBe("active")
      expect(run.goal).toBe("逐章审查全书")
      expect(run.continuationCount).toBe(0)
      expect(statusesOf(run)).toEqual(["pending", "pending", "pending"])
      expect(published).toHaveLength(1)
      const first = published[0] as { readonly run: { readonly goal: string; readonly status: string } }
      expect(first.run.goal).toBe("逐章审查全书")

      // 重启后读回：current 每次都从持久层查询
      const reloaded = yield* workrun.current(sessionID)
      expect(reloaded?.goal).toBe("逐章审查全书")
      expect(statusesOf(reloaded ?? { items: [] })).toEqual(["pending", "pending", "pending"])

      const conflict = yield* workrun
        .create({ sessionID, goal: "第二个队列", items: ["x"] })
        .pipe(Effect.flip)
      expect(conflict._tag).toBe("SessionWorkRun.InvalidTransition")
    }),
  )

  it.effect("单元状态机推进与非法跃迁拒绝", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a", "b"] })

      const claimedResult = yield* workrun.claimNext(run.id)
      expect(claimedResult.claim_outcome).toBe("claimed")
      expect(statusesOf(claimedResult.run)).toEqual(["in_progress", "pending"])

      // 进行中重复领取幂等返回同一运行簿，不越过它领取下一单元
      const doubleClaim = yield* workrun.claimNext(run.id)
      expect(doubleClaim.claim_outcome).toBe("existing")
      expect(doubleClaim.run.id).toBe(run.id)
      expect(statusesOf(doubleClaim.run)).toEqual(["in_progress", "pending"])

      const firstSeq = claimedResult.run.items[0].seq
      const done = yield* workrun.completeItem(run.id, firstSeq)
      expect(statusesOf(done)).toEqual(["done", "pending"])

      // 未领取的 pending 单元不能直接完成：结构化错误携带当前状态、进行中单元与允许动作
      const premature = yield* workrun.completeItem(run.id, 1).pipe(Effect.flip)
      if (!(premature instanceof SessionWorkRun.InvalidTransition)) throw new Error("expected InvalidTransition")
      expect(premature.code).toBe("invalid_state")
      expect(premature.currentState).toBe("pending")
      expect(premature.allowedActions).toEqual(["claim"])

      // 重复完成幂等返回，不更新 timeUpdated、不重置无进展计数
      yield* workrun.guardDecide(sessionID, LIMITS)
      const beforeRecomplete = yield* workrun.current(sessionID)
      if (beforeRecomplete === undefined) throw new Error("expected active run")
      const recomplete = yield* workrun.completeItem(run.id, firstSeq)
      expect(recomplete.noProgressCount).toBe(beforeRecomplete.noProgressCount)
      expect(recomplete.timeUpdated).toEqual(beforeRecomplete.timeUpdated)
    }),
  )

  it.effect("受阻单元附原因且可重置，blocked-only 队列无可执行单元", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a"] })
      const { run: claimed } = yield* workrun.claimNext(run.id)
      const blocked = yield* workrun.blockItem(run.id, claimed.items[0].seq, "前置缺失")
      expect(statusesOf(blocked)).toEqual(["blocked"])
      expect(blocked.items[0].note).toBe("前置缺失")

      // 同原因重复阻塞幂等；不同原因重复阻塞报 conflict 且保留首次原因
      const reblocked = yield* workrun.blockItem(run.id, claimed.items[0].seq, "前置缺失")
      expect(reblocked.timeUpdated).toEqual(blocked.timeUpdated)
      const conflictBlock = yield* workrun.blockItem(run.id, claimed.items[0].seq, "另一个原因").pipe(Effect.flip)
      if (!(conflictBlock instanceof SessionWorkRun.InvalidTransition)) throw new Error("expected InvalidTransition")
      expect(conflictBlock.code).toBe("conflict")
      expect(conflictBlock.currentState).toBe("blocked")
      const afterConflict = yield* workrun.current(sessionID)
      expect(afterConflict?.items[0].note).toBe("前置缺失")

      const decision = yield* workrun.guardDecide(sessionID, LIMITS)
      expect(decision).toEqual({ action: "stop", reason: "no_executable" })

      const reset = yield* workrun.resetItem(run.id, claimed.items[0].seq)
      expect(statusesOf(reset)).toEqual(["pending"])
      expect(reset.items[0].note).toBeUndefined()
    }),
  )

  it.effect("进度笔记覆盖式更新，终态校验后队列终结", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a"] })

      // 未终结单元时终结被拒绝
      const premature = yield* workrun.complete(run.id).pipe(Effect.flip)
      expect(premature._tag).toBe("SessionWorkRun.InvalidTransition")

      const { run: claimed } = yield* workrun.claimNext(run.id)
      yield* workrun.recordProgress(run.id, "第一版笔记")
      yield* workrun.recordProgress(run.id, "覆盖后的最新笔记")
      const skipped = yield* workrun.skipItem(run.id, claimed.items[0].seq)
      expect(skipped.progressNote).toBe("覆盖后的最新笔记")

      const finished = yield* workrun.complete(run.id)
      expect(finished.status).toBe("complete")

      const decision = yield* workrun.guardDecide(sessionID, LIMITS)
      expect(decision).toEqual({ action: "stop", reason: "no_run" })
    }),
  )

  it.effect("未领取的 pending 单元可直接跳过（AI 拆章全书已拆完）", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a", "b", "c"] })

      // AI 拆章「全书已拆完」语义：剩余 pending 单元无需先 claim 即可跳过
      const skipped = yield* workrun.skipItem(run.id, 1, "全书已拆完")
      expect(statusesOf(skipped)).toEqual(["pending", "skipped", "pending"])
      expect(skipped.items[1].note).toBe("全书已拆完")
      // 同原因重复跳过幂等，不同原因冲突
      const reskipped = yield* workrun.skipItem(run.id, 1, "全书已拆完")
      expect(reskipped.timeUpdated).toEqual(skipped.timeUpdated)
      const conflictSkip = yield* workrun.skipItem(run.id, 1, "其他原因").pipe(Effect.flip)
      if (!(conflictSkip instanceof SessionWorkRun.InvalidTransition)) throw new Error("expected InvalidTransition")
      expect(conflictSkip.code).toBe("conflict")
      yield* workrun.skipItem(run.id, 2)
      const { run: claimedRun } = yield* workrun.claimNext(run.id)
      yield* workrun.completeItem(run.id, claimedRun.items[0].seq)
      const finished = yield* workrun.complete(run.id)
      expect(finished.status).toBe("complete")
    }),
  )

  it.effect("连续受阻达到阈值自动熔断挂起，恢复后可重置续跑", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const events = yield* EventV2.Service
      const published: Array<unknown> = []
      const unsubscribe = yield* events.listen((event) =>
        Effect.sync(() => {
          if (event.type === "workrun.updated") published.push(event.data)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a", "b", "c", "d", "e", "f", "g"] })
      // 完成单元重置连续口径：1 章完成 + 连续 4 章受阻未达阈值，队列保持 active
      const { run: claimedRun } = yield* workrun.claimNext(run.id)
      yield* workrun.completeItem(run.id, claimedRun.items[0].seq)
      yield* Effect.forEach([1, 2, 3, 4], (seq) => workrun.blockItem(run.id, seq, `失败 ${seq}`), {
        discard: true,
      })
      const beforeLimit = yield* workrun.current(sessionID)
      expect(beforeLimit?.status).toBe("active")

      // 第 5 个连续受阻触发机械熔断：翻 paused、笔记写明原因、发布变更事件
      yield* workrun.blockItem(run.id, 5, "失败 5")
      const tripped = yield* workrun.current(sessionID)
      expect(tripped?.status).toBe("paused")
      expect(tripped?.progressNote).toContain("连续 5 个单元受阻")
      const last = published[published.length - 1] as { readonly run: { readonly status: string } }
      expect(last.run.status).toBe("paused")

      // 熔断后守卫放行；恢复后受阻单元可重置回待处理续跑
      const decision = yield* workrun.guardDecide(sessionID, LIMITS)
      expect(decision).toEqual({ action: "stop", reason: "no_run" })
      const resumed = yield* workrun.resume(sessionID)
      expect(resumed.status).toBe("active")
      const reset = yield* workrun.resetItem(run.id, 1)
      expect(reset.items[1].status).toBe("pending")
    }),
  )

  it.effect("守卫续跑递增计数且单元迁移同步清零无进展与连续续跑计数", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a", "b", "c"] })

      const first = yield* workrun.guardDecide(sessionID, LIMITS)
      expect(first.action).toBe("continue")
      if (first.action === "continue") {
        expect(first.run.continuationCount).toBe(1)
        expect(first.run.noProgressCount).toBe(1)
      }

      // 无单元迁移的连续续跑累计无进展计数
      const second = yield* workrun.guardDecide(sessionID, LIMITS)
      if (second.action === "continue") expect(second.run.noProgressCount).toBe(2)

      // 单元迁移同时清零无进展与连续续跑计数
      yield* workrun.claimNext(run.id)
      const third = yield* workrun.guardDecide(sessionID, LIMITS)
      if (third.action === "continue") {
        expect(third.run.continuationCount).toBe(1)
        expect(third.run.noProgressCount).toBe(1)
      }

      yield* workrun.completeItem(run.id, 0)
      const afterComplete = yield* workrun.current(sessionID)
      expect(afterComplete?.continuationCount).toBe(0)
      expect(afterComplete?.noProgressCount).toBe(0)

      yield* workrun.guardDecide(sessionID, LIMITS)
      yield* workrun.guardDecide(sessionID, LIMITS)
      yield* workrun.skipItem(run.id, 1, "全书已拆完")
      const afterSkip = yield* workrun.current(sessionID)
      expect(afterSkip?.continuationCount).toBe(0)
      expect(afterSkip?.noProgressCount).toBe(0)
    }),
  )

  it.effect("长队列跨单元推进不触及续跑上限，续跑超限与无进展熔断写明原因与进度位置", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "长书拆章", items: ["第 1 章", "第 2 章", "第 3 章"] })
      const tight = { continuationLimit: 2, noProgressLimit: 99 }

      // 每个单元都连续续跑 2 次后完成：累计 6 次续跑也不触发上限 2
      for (let seq = 0; seq < 2; seq++) {
        yield* workrun.guardDecide(sessionID, tight)
        yield* workrun.guardDecide(sessionID, tight)
        yield* workrun.claimNext(run.id)
        const done = yield* workrun.completeItem(run.id, seq)
        expect(done.continuationCount).toBe(0)
        expect(done.status).toBe("active")
      }

      // 第 3 个单元卡死：连续 2 次续跑后第 3 次守卫触发续跑上限熔断
      yield* workrun.claimNext(run.id)
      yield* workrun.guardDecide(sessionID, tight)
      yield* workrun.guardDecide(sessionID, tight)
      const limited = yield* workrun.guardDecide(sessionID, tight)
      expect(limited).toEqual({ action: "stop", reason: "limit_reached" })
      const paused = yield* workrun.current(sessionID)
      expect(paused?.status).toBe("paused")
      expect(paused?.progressNote).toContain("同一单元连续自动续跑已达上限 2 次")
      expect(paused?.progressNote).toContain("当前进度 2/3，进行中单元 #2 第 3 章")
      expect(paused?.progressNote).toContain("恢复将重置计数从断点续跑")

      // 恢复后对受阻/卡死单元无单元迁移，连续无进展达到阈值触发无进展熔断
      yield* workrun.resume(sessionID)
      const idle = { continuationLimit: 99, noProgressLimit: 2 }
      yield* workrun.guardDecide(sessionID, idle)
      yield* workrun.guardDecide(sessionID, idle)
      const noProgress = yield* workrun.guardDecide(sessionID, idle)
      expect(noProgress).toEqual({ action: "stop", reason: "no_progress" })
      const stalled = yield* workrun.current(sessionID)
      expect(stalled?.status).toBe("paused")
      expect(stalled?.progressNote).toContain("连续 2 次自动续跑无单元推进")
      expect(stalled?.progressNote).toContain("当前进度 2/3，进行中单元 #2 第 3 章")
    }),
  )

  it.effect("provider 失败安全挂起活动队列并记录原因，无活动队列时为 no-op", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      expect(yield* workrun.suspendForProviderError(sessionID, "模型服务请求失败")).toBeUndefined()

      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a", "b"] })
      yield* workrun.claimNext(run.id)
      const suspended = yield* workrun.suspendForProviderError(sessionID, "模型服务请求失败，工作队列已安全暂停")
      expect(suspended?.status).toBe("paused")
      expect(suspended?.progressNote).toBe("模型服务请求失败，工作队列已安全暂停")
      expect(suspended?.items.map((item) => item.status)).toEqual(["in_progress", "pending"])

      // 重复结算不覆盖首次失败原因
      expect(yield* workrun.suspendForProviderError(sessionID, "第二次失败")).toBeUndefined()
      expect((yield* workrun.current(sessionID))?.progressNote).toBe("模型服务请求失败，工作队列已安全暂停")
    }),
  )

  it.effect("续跑上限熔断转挂起，恢复重置计数", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      yield* workrun.create({ sessionID, goal: "g", items: ["a"] })

      // 上限 2：两次续跑后第三次触发熔断
      const tight = { continuationLimit: 2, noProgressLimit: 99 }
      yield* workrun.guardDecide(sessionID, tight)
      yield* workrun.guardDecide(sessionID, tight)
      const exceeded = yield* workrun.guardDecide(sessionID, tight)
      expect(exceeded).toEqual({ action: "stop", reason: "limit_reached" })

      // 熔断后转 paused，后续守卫放行
      const afterPause = yield* workrun.guardDecide(sessionID, tight)
      expect(afterPause).toEqual({ action: "stop", reason: "no_run" })

      const resumed = yield* workrun.resume(sessionID)
      expect(resumed.status).toBe("active")
      expect(resumed.continuationCount).toBe(0)
      expect(resumed.noProgressCount).toBe(0)
    }),
  )

  it.effect("同 seq 单元迁移按运行簿隔离，不串改其他运行簿", () =>
    Effect.gen(function* () {
      yield* setup
      const { db } = yield* Database.Service
      const otherID = SessionV2.ID.make("ses_workrun_test_other")
      yield* db
        .insert(SessionTable)
        .values({
          id: otherID,
          project_id: Project.ID.global,
          slug: "workrun-other",
          directory: "/project",
          title: "workrun-other",
          version: "test",
        })
        .run()
        .pipe(Effect.orDie)
      const workrun = yield* SessionWorkRun.Service
      const runA = yield* workrun.create({ sessionID, goal: "g", items: ["a"] })
      const { run: claimedA } = yield* workrun.claimNext(runA.id)
      yield* workrun.skipItem(runA.id, claimedA.items[0].seq)

      const runB = yield* workrun.create({ sessionID: otherID, goal: "g", items: ["b"] })
      const { run: claimedB } = yield* workrun.claimNext(runB.id)
      const doneB = yield* workrun.completeItem(runB.id, claimedB.items[0].seq)
      expect(statusesOf(doneB)).toEqual(["done"])

      // 回归：迁移 UPDATE 曾只按 seq 过滤，runB 的同 seq 完成会串改 runA 的 skipped 单元
      const historyA = yield* workrun.history(sessionID)
      expect(statusesOf(historyA[0] ?? { items: [] })).toEqual(["skipped"])
    }),
  )

  it.effect("续跑上限熔断翻挂起时发布变更事件", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const events = yield* EventV2.Service
      const published: Array<unknown> = []
      const unsubscribe = yield* events.listen((event) =>
        Effect.sync(() => {
          if (event.type === "workrun.updated") published.push(event.data)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      yield* workrun.create({ sessionID, goal: "g", items: ["a"] })
      // 回归：上限 0 时首次守卫即熔断翻挂起，阀门分支曾漏发变更事件导致面板滞留活动快照
      const decision = yield* workrun.guardDecide(sessionID, { continuationLimit: 0, noProgressLimit: 99 })
      expect(decision).toEqual({ action: "stop", reason: "limit_reached" })
      expect(published).toHaveLength(2)
      const last = published[1] as { readonly run: { readonly status: string } }
      expect(last.run.status).toBe("paused")
    }),
  )

  it.effect("含受阻单元时拒绝终结且领取不引导 finish，重置或显式跳过后可终结", () =>
    Effect.gen(function* () {
      yield* setup
      const workrun = yield* SessionWorkRun.Service
      const run = yield* workrun.create({ sessionID, goal: "g", items: ["a", "b", "c"] })

      yield* workrun.claimNext(run.id)
      yield* workrun.completeItem(run.id, 0)
      yield* workrun.claimNext(run.id)
      yield* workrun.blockItem(run.id, 1, "必需工具缺失")
      yield* workrun.claimNext(run.id)
      yield* workrun.blockItem(run.id, 2, "必需工具缺失")

      const claimError = yield* workrun.claimNext(run.id).pipe(Effect.flip)
      if (!(claimError instanceof SessionWorkRun.InvalidTransition)) throw new Error("expected InvalidTransition")
      expect(claimError.code).toBe("no_pending_item")
      expect(claimError.reason).toContain("2 个受阻单元")
      expect(claimError.allowedActions).toContain("reset_item")
      expect(claimError.allowedActions).toContain("pause")
      expect(claimError.allowedActions).not.toContain("finish")

      const finishError = yield* workrun.complete(run.id).pipe(Effect.flip)
      if (!(finishError instanceof SessionWorkRun.InvalidTransition)) throw new Error("expected InvalidTransition")
      expect(finishError.code).toBe("unfinished_items")
      expect(finishError.allowedActions).toContain("reset_item")
      expect(finishError.allowedActions).toContain("pause")
      expect(finishError.allowedActions).not.toContain("finish")
      expect((yield* workrun.current(sessionID))?.status).toBe("active")

      const reset = yield* workrun.resetItem(run.id, 1)
      expect(statusesOf(reset)).toEqual(["done", "pending", "blocked"])
      yield* workrun.claimNext(run.id)
      yield* workrun.completeItem(run.id, 1)
      yield* workrun.resetItem(run.id, 2)
      yield* workrun.skipItem(run.id, 2, "用户确认放弃该单元")

      const finished = yield* workrun.complete(run.id)
      expect(finished.status).toBe("complete")
    }),
  )
})
