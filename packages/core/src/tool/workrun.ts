export * as WorkRunTool from "./workrun"

import { ToolFailure } from "@opennovel-ai/llm"
import { NonNegativeInt, optional } from "@opennovel-ai/schema/schema"
import { Run } from "@opennovel-ai/schema/session-work-run"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { SessionSchema } from "../session/schema"
import { SessionWorkRun } from "../session/work-run"
import { PermissionV2 } from "../permission"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "workrun"

export const Input = Schema.Struct({
  action: Schema.Literals([
    "create",
    "claim",
    "complete_item",
    "skip_item",
    "block_item",
    "reset_item",
    "progress",
    "pause",
    "finish",
  ]),
  goal: optional(Schema.String).annotate({ description: "create: the queue goal" }),
  items: optional(Schema.Array(Schema.String)).annotate({ description: "create: ordered unit titles" }),
  seq: optional(NonNegativeInt).annotate({
    description: "complete_item / skip_item / block_item / reset_item: unit seq",
  }),
  reason: optional(Schema.String).annotate({ description: "block_item / skip_item / pause: why the unit is blocked, skipped, or paused" }),
  note: optional(Schema.String).annotate({ description: "progress: latest progress note" }),
})

export const Output = Schema.Struct({
  run: Run,
  claim_outcome: optional(Schema.Literals(["claimed", "existing"])),
})
export type Output = typeof Output.Type

// 模型可见文本只保留计数与关键单元 seq，避免长队列每次操作都回传全量 items；
// structured 输出仍保留完整 Run 供 code_mode 与程序消费（Tool.make 回调推断丢失 sessionID brand，参数用结构类型放宽）
export const toModelOutput = (output: {
  readonly run: {
    readonly id: string
    readonly goal: string
    readonly status: string
    readonly progressNote: string
    readonly continuationCount: number
    readonly noProgressCount: number
    readonly items: ReadonlyArray<{
      readonly seq: number
      readonly title: string
      readonly status: "pending" | "in_progress" | "done" | "skipped" | "blocked"
      readonly note?: string
    }>
  }
  readonly claim_outcome?: "claimed" | "existing"
}) => {
  const run = output.run
  const counts = { pending: 0, in_progress: 0, done: 0, skipped: 0, blocked: 0 }
  for (const item of run.items) counts[item.status] += 1
  const activeItem = run.items.find((item) => item.status === "in_progress")
  const nextItem = run.items.find((item) => item.status === "pending")
  const blocked = run.items.filter((item) => item.status === "blocked")
  const brief = (item: (typeof run.items)[number]) => ({ seq: item.seq, title: item.title })
  return JSON.stringify(
    {
      ...(output.claim_outcome === undefined ? {} : { claim_outcome: output.claim_outcome }),
      id: run.id,
      goal: run.goal,
      status: run.status,
      progressNote: run.progressNote,
      continuationCount: run.continuationCount,
      noProgressCount: run.noProgressCount,
      counts,
      ...(activeItem === undefined ? {} : { activeItem: brief(activeItem) }),
      ...(nextItem === undefined ? {} : { nextItem: brief(nextItem) }),
      ...(blocked.length === 0
        ? {}
        : {
            blockedItems: blocked.slice(0, 20).map((item) => ({ ...brief(item), note: item.note ?? "" })),
            ...(blocked.length > 20 ? { blockedTruncated: true } : {}),
          }),
    },
    null,
    2,
  )
}

const activeRun = (
  workrun: SessionWorkRun.Interface,
  sessionID: SessionSchema.ID,
): Effect.Effect<Run, SessionWorkRun.NoActiveRun | SessionWorkRun.InvalidTransition> =>
  Effect.gen(function* () {
    const run = yield* workrun.current(sessionID)
    if (run === undefined) return yield* new SessionWorkRun.NoActiveRun()
    // current 只返回 active/paused 运行簿：走到这里即为 paused（连续受阻熔断或人工挂起）
    if (run.status !== "active")
      return yield* new SessionWorkRun.InvalidTransition({
        reason: "工作队列已暂停（连续受阻熔断或人工挂起）：请排查受阻原因、恢复队列后再操作",
      })
    return run
  })

const dispatch = (
  workrun: SessionWorkRun.Interface,
  input: typeof Input.Type,
  sessionID: SessionSchema.ID,
): Effect.Effect<
  { readonly run: Run; readonly claim_outcome?: "claimed" | "existing" },
  SessionWorkRun.InvalidTransition | SessionWorkRun.NoActiveRun
> =>
  Effect.gen(function* () {
    if (input.action === "create") {
      if (input.goal === undefined || input.items === undefined || input.items.length === 0)
        return yield* new SessionWorkRun.InvalidTransition({
          reason: "create 需要 goal 与至少一个单元标题",
          code: "missing_param",
        })
      const run = yield* workrun.create({ sessionID, goal: input.goal, items: input.items })
      return { run }
    }
    const run = yield* activeRun(workrun, sessionID)
    // 编排方自行挂起：疑似死锁需用户决策时的正规出口，避免用 skip 真实单元来"逃出"卡死状态
    if (input.action === "pause") {
      const paused = yield* workrun.pause(sessionID)
      return { run: paused }
    }
    if (input.action === "claim") return yield* workrun.claimNext(run.id)
    if (input.action === "progress") {
      if (input.note === undefined)
        return yield* new SessionWorkRun.InvalidTransition({ reason: "progress 需要 note", code: "missing_param" })
      yield* workrun.recordProgress(run.id, input.note)
      const current = yield* activeRun(workrun, sessionID)
      return { run: current }
    }
    if (input.action === "finish") {
      const finished = yield* workrun.complete(run.id)
      return { run: finished }
    }
    if (input.seq === undefined)
      return yield* new SessionWorkRun.InvalidTransition({
        reason: `${input.action} 需要 seq`,
        code: "missing_param",
      })
    if (input.action === "complete_item") {
      const completed = yield* workrun.completeItem(run.id, input.seq)
      return { run: completed }
    }
    if (input.action === "skip_item") {
      const skipped = yield* workrun.skipItem(run.id, input.seq, input.reason)
      return { run: skipped }
    }
    if (input.action === "block_item") {
      if (input.reason === undefined)
        return yield* new SessionWorkRun.InvalidTransition({ reason: "block_item 需要 reason", code: "missing_param" })
      const blocked = yield* workrun.blockItem(run.id, input.seq, input.reason)
      return { run: blocked }
    }
    const reset = yield* workrun.resetItem(run.id, input.seq)
    return { run: reset }
  })

const formatInvalidTransition = (error: SessionWorkRun.InvalidTransition): string => {
  const facts = [
    ...(error.currentState === undefined ? [] : [`当前单元状态：${error.currentState}`]),
    ...(error.activeItem === undefined ? [] : [`当前进行中单元：${error.activeItem.seq}. ${error.activeItem.title}`]),
    ...(error.allowedActions === undefined || error.allowedActions.length === 0
      ? []
      : [`允许动作：${error.allowedActions.join(", ")}`]),
  ]
  return facts.length === 0 ? error.reason : `${error.reason}（${facts.join("；")}）`
}

const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const workrun = yield* SessionWorkRun.Service
    const permission = yield* PermissionV2.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description:
            "Create and drive the session's durable work queue. Use 'create' to declare a goal and its ordered units, then repeatedly 'claim' the next unit, work on it, and 'complete_item' (or 'skip_item' / 'block_item' with a reason). Keep 'progress' notes current after each meaningful step so the queue state stays accurate, and use 'finish' once every unit is done or skipped. Use 'pause' only when an external blocker or a mutually exclusive decision truly requires the user — never pause merely because context/token watermarks or step limits are near: automatic compaction and continuation already preserve progress. Never skip or block real units just to escape a stuck state. If remaining units cannot proceed due to the same external blocker (e.g. required tools unavailable), call 'pause' to suspend the queue with the reason — never bulk-block remaining units and call 'finish' to escape.",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* permission.assert({
                action: name,
                resources: ["*"],
                save: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.assistantMessageID, callID: context.toolCallID },
              })
              return yield* dispatch(workrun, input, context.sessionID)
            }).pipe(
              Effect.mapError(
                (error) =>
                  error instanceof PermissionV2.CorrectedError
                    ? error
                    : error instanceof SessionWorkRun.InvalidTransition
                      ? new ToolFailure({
                          message: formatInvalidTransition(error),
                          metadata: {
                            ...(error.code === undefined ? {} : { code: error.code }),
                            ...(error.currentState === undefined ? {} : { current_state: error.currentState }),
                            ...(error.allowedActions === undefined ? {} : { allowed_actions: error.allowedActions }),
                            ...(error.activeItem === undefined
                              ? {}
                              : {
                                  active_item: {
                                    seq: error.activeItem.seq,
                                    title: error.activeItem.title,
                                    status: error.activeItem.status,
                                  },
                                }),
                          },
                        })
                      : error instanceof SessionWorkRun.NoActiveRun
                        ? new ToolFailure({ message: "没有活动的工作队列" })
                        : new ToolFailure({ message: "Unable to update work queue" }),
              ),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/workrun",
  layer,
  deps: [ToolRegistry.node, PermissionV2.node, SessionWorkRun.node],
})
