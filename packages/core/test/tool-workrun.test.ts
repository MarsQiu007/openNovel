import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@opennovel-ai/core/database/database"
import { AppNodeBuilder } from "@opennovel-ai/core/effect/app-node-builder"
import { LayerNode } from "@opennovel-ai/core/effect/layer-node"
import { EventV2 } from "@opennovel-ai/core/event"
import { PermissionV2 } from "@opennovel-ai/core/permission"
import { Project } from "@opennovel-ai/core/project"
import { ProjectTable } from "@opennovel-ai/core/project/sql"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionTable } from "@opennovel-ai/core/session/sql"
import { SessionWorkRun } from "@opennovel-ai/core/session/work-run"
import { ToolRegistry } from "@opennovel-ai/core/tool/registry"
import { WorkRunTool } from "@opennovel-ai/core/tool/workrun"
import { ToolOutputStore } from "@opennovel-ai/core/tool-output-store"
import { testEffect } from "./lib/effect"
import { executeTool, settleTool, toolIdentity, toolDefinitions } from "./lib/tool"

const sessionID = SessionV2.ID.make("ses_workrun_tool_test")
const assertions: PermissionV2.AssertInput[] = []
let deny = false

const permission = Layer.succeed(
  PermissionV2.Service,
  PermissionV2.Service.of({
    assert: (input) =>
      Effect.sync(() => assertions.push(input)).pipe(
        Effect.andThen(deny ? Effect.fail(new PermissionV2.BlockedError({ rules: [] })) : Effect.void),
      ),
    ask: () => Effect.die("unused"),
    reply: () => Effect.die("unused"),
    get: () => Effect.die("unused"),
    forSession: () => Effect.die("unused"),
    list: () => Effect.die("unused"),
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionWorkRun.node,
      ToolRegistry.node,
      ToolRegistry.toolsNode,
      WorkRunTool.node,
    ]),
    [
      [PermissionV2.node, permission],
      [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
    ],
  ),
)

const setup = Effect.gen(function* () {
  assertions.length = 0
  deny = false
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
      slug: "workrun-tool",
      directory: "/project",
      title: "workrun-tool",
      version: "test",
    })
    .run()
    .pipe(Effect.orDie)
})

const call = (input: Record<string, unknown>, id = "call-workrun") => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: WorkRunTool.name, input },
})

const itemStatuses = (run: { readonly items: ReadonlyArray<{ readonly status: string }> }) =>
  run.items.map((item) => item.status)

const runOf = (settlement: { readonly output?: { readonly structured?: unknown } }) => {
  const structured = settlement.output?.structured as typeof WorkRunTool.Output.Type | undefined
  if (structured === undefined) throw new Error("expected structured tool output")
  return structured.run
}

const textResultOf = (settlement: { readonly result?: unknown }) => {
  const result = settlement.result
  if (
    typeof result !== "object" ||
    result === null ||
    !("type" in result) ||
    result.type !== "text" ||
    !("value" in result) ||
    typeof result.value !== "string"
  )
    throw new Error("expected text tool result")
  return result.value
}

describe("WorkRunTool", () => {
  it.effect("create 声明队列返回紧凑摘要与完整结构化结果并断言权限，重复创建被拒绝", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service

      const definitions = yield* toolDefinitions(registry)
      expect(definitions.map((tool) => tool.name)).toEqual([WorkRunTool.name])
      expect(definitions[0]?.description).toContain("never pause merely because context/token watermarks or step limits are near")

      const settlement = yield* settleTool(
        registry,
        call({ action: "create", goal: "逐章审查全书", items: ["第 1 章", "第 2 章"] }),
      )
      expect(runOf(settlement).status).toBe("active")
      expect(runOf(settlement).goal).toBe("逐章审查全书")
      expect(itemStatuses(runOf(settlement))).toEqual(["pending", "pending"])
      expect(settlement.result).toEqual({
        type: "text",
        value: WorkRunTool.toModelOutput({ run: runOf(settlement) }),
      })
      const summary = JSON.parse(textResultOf(settlement))
      expect(summary).toMatchObject({
        status: "active",
        counts: { pending: 2, in_progress: 0, done: 0, skipped: 0, blocked: 0 },
        nextItem: { seq: 0, title: "第 1 章" },
      })
      expect(summary).not.toHaveProperty("items")
      expect(assertions).toMatchObject([{ sessionID, action: "workrun", resources: ["*"], save: ["*"] }])

      expect(
        yield* executeTool(registry, call({ action: "create", goal: "x", items: ["y"] })),
      ).toMatchObject({ type: "error", value: "会话已有活动工作队列，须先完结后再创建（允许动作：claim, pause, finish）", metadata: { code: "run_exists" } })
    }),
  )

  it.effect("claim 与 complete_item 推进状态机，非法跃迁与缺 seq 被拒绝", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      yield* settleTool(registry, call({ action: "create", goal: "g", items: ["a", "b"] }))

      const claimed = yield* settleTool(registry, call({ action: "claim" }))
      expect(itemStatuses(runOf(claimed))).toEqual(["in_progress", "pending"])
      expect(claimed.output?.structured).toMatchObject({ claim_outcome: "claimed" })
      expect(claimed.result).toEqual({
        type: "text",
        value: WorkRunTool.toModelOutput({ run: runOf(claimed), claim_outcome: "claimed" }),
      })
      expect(JSON.parse(textResultOf(claimed))).toMatchObject({
        claim_outcome: "claimed",
        counts: { pending: 1, in_progress: 1, done: 0, skipped: 0, blocked: 0 },
        activeItem: { seq: 0, title: "a" },
        nextItem: { seq: 1, title: "b" },
      })

      // 重复领取返回同一进行中单元与 existing，模型输出可见且不越过领取
      const reclaim = yield* settleTool(registry, call({ action: "claim" }, "call-reclaim"))
      expect(reclaim.output?.structured).toMatchObject({ claim_outcome: "existing" })
      expect(itemStatuses(runOf(reclaim))).toEqual(["in_progress", "pending"])

      expect(yield* executeTool(registry, call({ action: "complete_item" }))).toEqual({
        type: "error",
        value: "complete_item 需要 seq",
        metadata: { code: "missing_param" },
      })

      // 未领取的 seq=1 直接完成：错误结果携带结构化 metadata
      const premature = yield* executeTool(registry, call({ action: "complete_item", seq: 1 }, "call-premature"))
      expect(premature).toMatchObject({
        type: "error",
        metadata: {
          code: "invalid_state",
          current_state: "pending",
          allowed_actions: ["claim"],
          active_item: { seq: 0, title: "a", status: "in_progress" },
        },
      })

      const done = yield* settleTool(registry, call({ action: "complete_item", seq: 0 }))
      expect(itemStatuses(runOf(done))).toEqual(["done", "pending"])

      // 重复完成幂等成功，不再报错
      const again = yield* settleTool(registry, call({ action: "complete_item", seq: 0 }, "call-again"))
      expect(itemStatuses(runOf(again))).toEqual(["done", "pending"])

      const second = yield* settleTool(registry, call({ action: "claim" }, "call-claim-2"))
      expect(itemStatuses(runOf(second))).toEqual(["done", "in_progress"])
      yield* settleTool(registry, call({ action: "complete_item", seq: 1 }, "call-complete-2"))

      expect(yield* executeTool(registry, call({ action: "claim" }, "call-claim-3"))).toMatchObject({
        type: "error",
        value: "队列没有待处理单元（允许动作：finish, pause）",
        metadata: { code: "no_pending_item" },
      })
    }),
  )

  it.effect("数百单元长队列的模型文本输出有界且保留关键 seq，结构化输出保留完整清单", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      const titles = Array.from({ length: 144 }, (_, index) => `第 ${index + 1} 章`)
      yield* settleTool(registry, call({ action: "create", goal: "AI 拆章", items: titles }))

      // 55 完成 + 13 受阻（交错避免连续 5 受阻熔断）+ 1 进行中 + 75 待处理
      for (let seq = 0; seq < 43; seq++) {
        yield* settleTool(registry, call({ action: "claim" }))
        yield* settleTool(registry, call({ action: "complete_item", seq }))
      }
      for (let seq = 43; seq < 68; seq++) {
        if (seq % 2 === 1) {
          yield* settleTool(registry, call({ action: "block_item", seq, reason: `第 ${seq + 1} 章存档引号缺陷` }))
        } else {
          yield* settleTool(registry, call({ action: "claim" }))
          yield* settleTool(registry, call({ action: "complete_item", seq }))
        }
      }
      yield* settleTool(registry, call({ action: "claim" }))
      const progressed = yield* settleTool(registry, call({ action: "progress", note: "已拆至第 56 章" }))

      const text = textResultOf(progressed)
      const summary = JSON.parse(text)
      expect(text.length).toBeLessThan(2_000)
      expect(summary).toEqual({
        id: runOf(progressed).id,
        goal: "AI 拆章",
        status: "active",
        progressNote: "已拆至第 56 章",
        continuationCount: 0,
        noProgressCount: 0,
        counts: { pending: 75, in_progress: 1, done: 55, skipped: 0, blocked: 13 },
        activeItem: { seq: 68, title: "第 69 章" },
        nextItem: { seq: 69, title: "第 70 章" },
        blockedItems: [43, 45, 47, 49, 51, 53, 55, 57, 59, 61, 63, 65, 67].map((seq) => ({
          seq,
          title: `第 ${seq + 1} 章`,
          note: `第 ${seq + 1} 章存档引号缺陷`,
        })),
      })
      expect(runOf(progressed).items).toHaveLength(144)

      // 受阻超过 20 条时截断并标注总数
      const manyBlocked = WorkRunTool.toModelOutput({
        run: {
          ...runOf(progressed),
          items: titles.map((title, seq) => ({
            seq,
            title,
            status: seq < 30 ? ("blocked" as const) : ("pending" as const),
            ...(seq < 30 ? { note: `失败 ${seq}` } : {}),
          })),
        },
      })
      const truncated = JSON.parse(manyBlocked)
      expect(truncated.blockedItems).toHaveLength(20)
      expect(truncated.blockedTruncated).toBe(true)
      expect(truncated.counts.blocked).toBe(30)
    }),
  )

  it.effect("block_item 附原因可重置，缺 reason 被拒绝", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      yield* settleTool(registry, call({ action: "create", goal: "g", items: ["a"] }))
      yield* settleTool(registry, call({ action: "claim" }))

      expect(yield* executeTool(registry, call({ action: "block_item", seq: 0 }))).toEqual({
        type: "error",
        value: "block_item 需要 reason",
        metadata: { code: "missing_param" },
      })

      const blocked = yield* settleTool(registry, call({ action: "block_item", seq: 0, reason: "前置缺失" }))
      expect(itemStatuses(runOf(blocked))).toEqual(["blocked"])
      expect(runOf(blocked).items[0].note).toBe("前置缺失")

      const reset = yield* settleTool(registry, call({ action: "reset_item", seq: 0 }))
      expect(itemStatuses(runOf(reset))).toEqual(["pending"])
      expect(runOf(reset).items[0].note).toBeUndefined()
    }),
  )

  it.effect("连续受阻熔断暂停后，claim 报错指向暂停原因", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      yield* settleTool(registry, call({ action: "create", goal: "g", items: ["a", "b", "c", "d", "e"] }))
      for (const seq of [0, 1, 2, 3]) {
        yield* settleTool(registry, call({ action: "block_item", seq, reason: `失败 ${seq}` }))
      }

      const tripped = yield* settleTool(registry, call({ action: "block_item", seq: 4, reason: "失败 4" }))
      expect(runOf(tripped).status).toBe("paused")
      expect(runOf(tripped).progressNote).toContain("连续 5 个单元受阻")

      expect(yield* executeTool(registry, call({ action: "claim" }))).toMatchObject({
        type: "error",
        value: "工作队列已暂停（连续受阻熔断或人工挂起）：请排查受阻原因、恢复队列后再操作",
      })
    }),
  )

  it.effect("pause 挂起活动队列，挂起后守卫与领取停止", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      const workrun = yield* SessionWorkRun.Service
      yield* settleTool(registry, call({ action: "create", goal: "g", items: ["a", "b"] }))

      const paused = yield* settleTool(registry, call({ action: "pause" }))
      expect(runOf(paused).status).toBe("paused")

      expect(yield* executeTool(registry, call({ action: "claim" }))).toMatchObject({
        type: "error",
        value: "工作队列已暂停（连续受阻熔断或人工挂起）：请排查受阻原因、恢复队列后再操作",
      })
      const decision = yield* workrun.guardDecide(sessionID, { continuationLimit: 99, noProgressLimit: 99 })
      expect(decision).toEqual({ action: "stop", reason: "no_run" })
    }),
  )

  it.effect("progress 覆盖笔记，finish 校验未终结单元，完结后无活动队列", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      yield* settleTool(registry, call({ action: "create", goal: "g", items: ["a"] }))
      yield* settleTool(registry, call({ action: "claim" }))

      const progressed = yield* settleTool(registry, call({ action: "progress", note: "第一版笔记" }))
      expect(runOf(progressed).progressNote).toBe("第一版笔记")
      const overwritten = yield* settleTool(registry, call({ action: "progress", note: "覆盖后的最新笔记" }))
      expect(runOf(overwritten).progressNote).toBe("覆盖后的最新笔记")

      expect(yield* executeTool(registry, call({ action: "finish" }))).toMatchObject({
        type: "error",
        value: "还有 1 个未终结单元，不能终结队列（当前进行中单元：0. a；允许动作：claim, complete_item, skip_item, block_item）",
        metadata: { code: "unfinished_items" },
      })

      yield* settleTool(registry, call({ action: "skip_item", seq: 0 }))
      const finished = yield* settleTool(registry, call({ action: "finish" }))
      expect(runOf(finished).status).toBe("complete")

      expect(yield* executeTool(registry, call({ action: "claim" }))).toEqual({
        type: "error",
        value: "没有活动的工作队列",
      })
    }),
  )

  it.effect("权限拒绝时不改动持久化队列", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      const workrun = yield* SessionWorkRun.Service
      deny = true

      expect(
        yield* executeTool(registry, call({ action: "create", goal: "g", items: ["a"] })),
      ).toEqual({ type: "error", value: "Unable to update work queue" })
      expect(yield* workrun.current(sessionID)).toBeUndefined()
      expect(deny).toBe(true)
      expect(assertions).toMatchObject([{ sessionID, action: "workrun" }])
    }),
  )

  it.effect("批量受阻后 finish 被拒绝且不引导 finish，整体外部阻塞可经 pause 挂起", () =>
    Effect.gen(function* () {
      yield* setup
      const registry = yield* ToolRegistry.Service
      yield* settleTool(registry, call({ action: "create", goal: "g", items: ["a", "b"] }))
      yield* settleTool(registry, call({ action: "claim" }, "call-claim-0"))
      yield* settleTool(registry, call({ action: "block_item", seq: 0, reason: "必需工具缺失" }, "call-block-0"))
      yield* settleTool(registry, call({ action: "claim" }, "call-claim-1"))
      yield* settleTool(registry, call({ action: "block_item", seq: 1, reason: "必需工具缺失" }, "call-block-1"))

      expect(yield* executeTool(registry, call({ action: "finish" }, "call-finish-blocked"))).toMatchObject({
        type: "error",
        metadata: {
          code: "unfinished_items",
          allowed_actions: ["reset_item", "skip_item", "pause"],
        },
      })
      expect(yield* executeTool(registry, call({ action: "claim" }, "call-claim-empty"))).toMatchObject({
        type: "error",
        value: "队列没有待处理单元，但仍有 2 个受阻单元（允许动作：reset_item, skip_item, pause）",
        metadata: {
          code: "no_pending_item",
          allowed_actions: ["reset_item", "skip_item", "pause"],
        },
      })

      const paused = yield* settleTool(registry, call({ action: "pause" }, "call-pause"))
      expect(runOf(paused).status).toBe("paused")
      expect(itemStatuses(runOf(paused))).toEqual(["blocked", "blocked"])
    }),
  )
})
