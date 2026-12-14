export * as SessionWorkRun from "./work-run"
export { Event }

import { randomUUID } from "crypto"
import { and, asc, eq } from "drizzle-orm"
import { Context, DateTime, Effect, Layer, Schema } from "effect"
import {
  Event,
  Item,
  Run,
  ItemStatus,
  type Run as RunSchema,
} from "@opennovel-ai/schema/session-work-run"
import { optional } from "@opennovel-ai/schema/schema"
import { Database } from "../database/database"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { SessionContextEpoch } from "./context-epoch"
import { SessionSchema } from "./schema"
import { WorkRunItemTable, WorkRunTable } from "./sql"

export class NoActiveRun extends Schema.TaggedErrorClass<NoActiveRun>()("SessionWorkRun.NoActiveRun", {}) {}

export const InvalidTransitionCode = Schema.Literals([
  "run_exists",
  "empty_items",
  "missing_param",
  "run_not_active",
  "item_not_found",
  "invalid_state",
  "no_pending_item",
  "unfinished_items",
  "conflict",
])
export type InvalidTransitionCode = typeof InvalidTransitionCode.Type

export class InvalidTransition extends Schema.TaggedErrorClass<InvalidTransition>()("SessionWorkRun.InvalidTransition", {
  reason: Schema.String,
  code: optional(InvalidTransitionCode),
  currentState: optional(ItemStatus),
  allowedActions: optional(Schema.Array(Schema.String)),
  activeItem: optional(Item),
}) {}

export type GuardDecision =
  | { readonly action: "continue"; readonly run: RunSchema }
  | {
      readonly action: "stop"
      readonly reason: "no_run" | "no_executable" | "limit_reached" | "no_progress"
    }

/** 连续受阻熔断阈值：blockItem 后连续受阻单元达到该数即自动挂起队列（与 director 提示词的熔断语义对齐） */
export const CONSECUTIVE_BLOCK_LIMIT = 5

// WorkRun 合成指令文本（design D2/D6）：同一域两条指令同源维护，出口在本模块（core session 域）
/** 续跑守卫合成指令（design D2/D5）：queue 投递，run 循环外层在回合边界提升后获得新配额 */
export const WORK_RUN_CONTINUATION_PROMPT =
  "[自动续跑] 工作队列尚未完成：领取下一个待处理单元继续推进，并保持进度笔记为最新状态。"
/** 用户显式恢复合成指令（design D6）：steer 投递，恢复编排注入并唤醒执行 */
export const WORK_RUN_RECOVERY_PROMPT =
  "[工作队列恢复] 队列已恢复执行：按当前注入的队列状态与进度笔记继续推进，领取下一个待处理单元；已完成单元不要重复。"

export interface Interface {
  readonly create: (input: {
    readonly sessionID: SessionSchema.ID
    readonly goal: string
    readonly items: ReadonlyArray<string>
  }) => Effect.Effect<RunSchema, InvalidTransition>
  readonly current: (sessionID: SessionSchema.ID) => Effect.Effect<RunSchema | undefined>
  readonly history: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<RunSchema>>
  readonly claimNext: (
    runID: string,
  ) => Effect.Effect<{ readonly run: RunSchema; readonly claim_outcome: "claimed" | "existing" }, NoActiveRun | InvalidTransition>
  readonly completeItem: (runID: string, itemSeq: number) => Effect.Effect<RunSchema, NoActiveRun | InvalidTransition>
  readonly skipItem: (
    runID: string,
    itemSeq: number,
    reason?: string,
  ) => Effect.Effect<RunSchema, NoActiveRun | InvalidTransition>
  readonly blockItem: (
    runID: string,
    itemSeq: number,
    reason: string,
  ) => Effect.Effect<RunSchema, NoActiveRun | InvalidTransition>
  readonly resetItem: (runID: string, itemSeq: number) => Effect.Effect<RunSchema, NoActiveRun | InvalidTransition>
  readonly recordProgress: (runID: string, note: string) => Effect.Effect<void, NoActiveRun>
  readonly complete: (runID: string) => Effect.Effect<RunSchema, NoActiveRun | InvalidTransition>
  readonly pause: (sessionID: SessionSchema.ID) => Effect.Effect<RunSchema, NoActiveRun>
  readonly suspendForProviderError: (sessionID: SessionSchema.ID, note: string) => Effect.Effect<RunSchema | undefined>
  readonly resume: (sessionID: SessionSchema.ID) => Effect.Effect<RunSchema, NoActiveRun>
  readonly guardDecide: (
    sessionID: SessionSchema.ID,
    limits: { readonly continuationLimit: number; readonly noProgressLimit: number },
  ) => Effect.Effect<GuardDecision>
}

export class Service extends Context.Service<Service, Interface>()("@opennovel/v2/SessionWorkRun") {}

type RunRow = typeof WorkRunTable.$inferSelect
type ItemRow = typeof WorkRunItemTable.$inferSelect
type DB = Database.Interface["db"]

const toItem = (row: ItemRow) =>
  Item.make({
    seq: row.seq,
    title: row.title,
    status: row.status,
    ...(row.note === null ? {} : { note: row.note }),
  })

const fromRows = (run: RunRow, items: ItemRow[]): RunSchema =>
  Run.make({
    id: run.id,
    sessionID: SessionSchema.ID.make(run.session_id),
    goal: run.goal,
    status: run.status,
    progressNote: run.progress_note,
    continuationCount: run.continuation_count,
    noProgressCount: run.no_progress_count,
    timeCreated: DateTime.makeUnsafe(run.time_created),
    timeUpdated: DateTime.makeUnsafe(run.time_updated),
    items: items.map(toItem),
  })

const activeItemOf = (items: ReadonlyArray<Item>): Item | undefined =>
  items.find((item) => item.status === "in_progress")

const activeRowOf = (rows: ReadonlyArray<ItemRow>): ItemRow | undefined =>
  rows.find((row) => row.status === "in_progress")

const allowedActionsFor = (status: ItemStatus): ReadonlyArray<string> => {
  if (status === "pending") return ["claim"]
  if (status === "in_progress") return ["complete_item", "skip_item", "block_item", "progress"]
  if (status === "blocked") return ["reset_item"]
  return ["claim"]
}

const selectRun = (db: DB, runID: string) =>
  db.select().from(WorkRunTable).where(eq(WorkRunTable.id, runID)).get().pipe(Effect.orDie)

// 迁移/翻转后的重读：行刚被写入，仍 narrow undefined（die 为内部不变量破坏）
const selectRunOrDie = (db: DB, runID: string) =>
  Effect.gen(function* () {
    const row = yield* selectRun(db, runID)
    if (row === undefined) return yield* Effect.die(new NoActiveRun())
    return row
  })

const selectItems = (db: DB, runID: string) =>
  db
    .select()
    .from(WorkRunItemTable)
    .where(eq(WorkRunItemTable.run_id, runID))
    .orderBy(asc(WorkRunItemTable.seq))
    .all()
    .pipe(Effect.orDie)

// 状态迁移后的统一发布：重读行（事件载荷需迁移后快照）并广播 workrun.updated
export const publishUpdate = (db: DB, events: EventV2.Interface, runID: string) =>
  Effect.gen(function* () {
    const run = yield* selectRunOrDie(db, runID)
    yield* events.publish(Event.Updated, {
      sessionID: SessionSchema.ID.make(run.session_id),
      run: fromRows(run, yield* selectItems(db, runID)),
    })
  })

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service

    const current = Effect.fn("SessionWorkRun.current")(function* (sessionID: SessionSchema.ID) {
      const row =
        (yield* db
          .select()
          .from(WorkRunTable)
          .where(and(eq(WorkRunTable.session_id, sessionID), eq(WorkRunTable.status, "active")))
          .get()
          .pipe(Effect.orDie)) ??
        (yield* db
          .select()
          .from(WorkRunTable)
          .where(and(eq(WorkRunTable.session_id, sessionID), eq(WorkRunTable.status, "paused")))
          .get()
          .pipe(Effect.orDie))
      return row === undefined ? undefined : fromRows(row, yield* selectItems(db, row.id))
    })

    const readRun = (runID: string) =>
      Effect.gen(function* () {
        const row = yield* selectRunOrDie(db, runID)
        return fromRows(row, yield* selectItems(db, runID))
      })

    const withActiveRun = Effect.fn("SessionWorkRun.withActiveRun")(function* (runID: string) {
      const run = yield* selectRunOrDie(db, runID)
      if (run === undefined || run.status !== "active") return yield* new NoActiveRun()
      return run
    })

    const requireItem = Effect.fn("SessionWorkRun.requireItem")(function* (runID: string, itemSeq: number) {
      const item = yield* db
        .select()
        .from(WorkRunItemTable)
        .where(and(eq(WorkRunItemTable.seq, itemSeq), eq(WorkRunItemTable.run_id, runID)))
        .get()
        .pipe(Effect.orDie)
      if (item === undefined)
        return yield* new InvalidTransition({
          reason: "单元不存在",
          code: "item_not_found",
          allowedActions: ["claim"],
        })
      return item
    })

    // 单元状态迁移统一入口：任何推进都清零无进展计数；同状态精确重试只读返回，不写库、不重置计数、不重复发事件。
    const transitionItem = Effect.fn("SessionWorkRun.transitionItem")(function* (
      runID: string,
      itemSeq: number,
      from: ItemStatus,
      to: ItemStatus,
    ) {
      yield* withActiveRun(runID)
      const item = yield* requireItem(runID, itemSeq)
      if (item.status === to && (to === "done" || to === "pending")) return yield* readRun(runID)
      if (item.status !== from) {
        const activeRow = activeRowOf(yield* selectItems(db, runID))
        return yield* new InvalidTransition({
          reason: `单元状态为 ${item.status}，不能转为 ${to}`,
          code: "invalid_state",
          currentState: item.status,
          allowedActions: allowedActionsFor(item.status),
          ...(activeRow === undefined ? {} : { activeItem: toItem(activeRow) }),
        })
      }
      yield* db
        .update(WorkRunItemTable)
        .set({ status: to, note: null })
        .where(and(eq(WorkRunItemTable.seq, itemSeq), eq(WorkRunItemTable.run_id, runID)))
        .run()
        .pipe(Effect.orDie)
      yield* db
        .update(WorkRunTable)
        .set({ no_progress_count: 0, continuation_count: 0 })
        .where(eq(WorkRunTable.id, runID))
        .run()
        .pipe(Effect.orDie)
      const updated = yield* selectRunOrDie(db, runID)
      yield* publishUpdate(db, events, updated.id)
      return fromRows(updated, yield* selectItems(db, runID))
    })

    const interfaceImpl: Interface = {
      create: (input) =>
        Effect.gen(function* () {
          const existing = yield* current(input.sessionID)
          if (existing !== undefined)
            return yield* new InvalidTransition({
              reason:
                existing.status === "active"
                  ? "会话已有活动工作队列，须先完结后再创建"
                  : "会话有挂起的工作队列，请先恢复或完结后再创建",
              code: "run_exists",
              allowedActions: existing.status === "active" ? ["claim", "pause", "finish"] : ["resume"],
              ...(activeItemOf(existing.items) === undefined ? {} : { activeItem: activeItemOf(existing.items) }),
            })
          if (input.items.length === 0)
            return yield* new InvalidTransition({ reason: "工作队列至少需要一个单元", code: "empty_items" })
          const runID = randomUUID()
          yield* db
            .insert(WorkRunTable)
            .values({ id: runID, session_id: input.sessionID, goal: input.goal, status: "active" })
            .run()
            .pipe(Effect.orDie)
          yield* db
            .insert(WorkRunItemTable)
            .values(
              input.items.map((title, seq) => ({ id: randomUUID(), run_id: runID, seq, title, status: "pending" as const })),
            )
            .run()
            .pipe(Effect.orDie)
          const created = yield* selectRunOrDie(db, runID)
          yield* publishUpdate(db, events, created.id)
          return fromRows(created, yield* selectItems(db, runID))
        }),

      current: (sessionID) => current(sessionID),

      history: (sessionID) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(WorkRunTable)
            .where(eq(WorkRunTable.session_id, sessionID))
            .orderBy(asc(WorkRunTable.time_created))
            .all()
            .pipe(Effect.orDie)
          return yield* Effect.forEach(rows, (row) =>
            Effect.map(selectItems(db, row.id), (items) => fromRows(row, items)),
          )
        }),

      claimNext: (runID) =>
        Effect.gen(function* () {
          const run = yield* withActiveRun(runID)
          const items = yield* selectItems(db, runID)
          if (activeRowOf(items) !== undefined)
            return { run: fromRows(run, items), claim_outcome: "existing" as const }
          const next = items.find((item) => item.status === "pending")
          if (next === undefined) {
            const blockedCount = items.filter((item) => item.status === "blocked").length
            return yield* new InvalidTransition({
              reason: blockedCount > 0 ? `队列没有待处理单元，但仍有 ${blockedCount} 个受阻单元` : "队列没有待处理单元",
              code: "no_pending_item",
              allowedActions: blockedCount > 0 ? ["reset_item", "skip_item", "pause"] : ["finish", "pause"],
            })
          }
          const claimed = yield* transitionItem(runID, next.seq, "pending", "in_progress")
          return { run: claimed, claim_outcome: "claimed" as const }
        }),

      completeItem: (runID, itemSeq) => transitionItem(runID, itemSeq, "in_progress", "done"),

      // 跳过与 blockItem 对齐允许 pending：AI 拆章「全书已拆完」需跳过未领取的剩余单元；
      // 跳过原因持久化到 note，同原因重复跳过幂等，不同原因报冲突。
      skipItem: (runID, itemSeq, reason) =>
        Effect.gen(function* () {
          yield* withActiveRun(runID)
          const item = yield* requireItem(runID, itemSeq)
          const note = reason === undefined || reason.trim().length === 0 ? null : reason.trim()
          if (item.status === "skipped") {
            if ((item.note ?? null) === note) return yield* readRun(runID)
            return yield* new InvalidTransition({
              reason: "单元已跳过且原因不同，不能覆盖首次跳过原因",
              code: "conflict",
              currentState: "skipped",
              allowedActions: ["claim"],
            })
          }
          if (item.status !== "in_progress" && item.status !== "pending") {
            const activeRow = activeRowOf(yield* selectItems(db, runID))
            return yield* new InvalidTransition({
              reason: `单元状态为 ${item.status}，不能转为 skipped`,
              code: "invalid_state",
              currentState: item.status,
              allowedActions: allowedActionsFor(item.status),
              ...(activeRow === undefined ? {} : { activeItem: toItem(activeRow) }),
            })
          }
          yield* db
            .update(WorkRunItemTable)
            .set({ status: "skipped", note })
            .where(and(eq(WorkRunItemTable.seq, itemSeq), eq(WorkRunItemTable.run_id, runID)))
            .run()
            .pipe(Effect.orDie)
          yield* db
            .update(WorkRunTable)
            .set({ no_progress_count: 0, continuation_count: 0 })
            .where(eq(WorkRunTable.id, runID))
            .run()
            .pipe(Effect.orDie)
          const run = yield* selectRunOrDie(db, runID)
          yield* publishUpdate(db, events, run.id)
          return fromRows(run, yield* selectItems(db, runID))
        }),

      blockItem: (runID, itemSeq, reason) =>
        Effect.gen(function* () {
          const active = yield* withActiveRun(runID)
          const item = yield* requireItem(runID, itemSeq)
          const note = reason.trim()
          if (item.status === "blocked") {
            if (item.note === note) return yield* readRun(runID)
            return yield* new InvalidTransition({
              reason: "单元已受阻且原因不同，不能覆盖首次受阻原因",
              code: "conflict",
              currentState: "blocked",
              allowedActions: ["reset_item"],
            })
          }
          if (item.status !== "in_progress" && item.status !== "pending") {
            const activeRow = activeRowOf(yield* selectItems(db, runID))
            return yield* new InvalidTransition({
              reason: `单元状态为 ${item.status}，不能转为 blocked`,
              code: "invalid_state",
              currentState: item.status,
              allowedActions: allowedActionsFor(item.status),
              ...(activeRow === undefined ? {} : { activeItem: toItem(activeRow) }),
            })
          }
          yield* db
            .update(WorkRunItemTable)
            .set({ status: "blocked", note })
            .where(and(eq(WorkRunItemTable.seq, itemSeq), eq(WorkRunItemTable.run_id, runID)))
            .run()
            .pipe(Effect.orDie)
          const items = yield* selectItems(db, runID)
          // 机械熔断：连续受阻达到阈值即自动挂起队列，防止 director 忽略执行 prompt 熔断指令。
          // 连续口径取最后一个 done/skipped 之后的 blocked 数；正在进行的已完成单元视为恢复推进。
          const lastResolved = items.findLastIndex(
            (entry) => entry.status === "done" || entry.status === "skipped",
          )
          const consecutiveBlocked = items
            .slice(lastResolved + 1)
            .filter((entry) => entry.status === "blocked").length
          const tripped = consecutiveBlocked >= CONSECUTIVE_BLOCK_LIMIT
          yield* db
            .update(WorkRunTable)
            .set({
              no_progress_count: 0,
              ...(tripped
                ? {
                    status: "paused" as const,
                    progress_note: `连续 ${consecutiveBlocked} 个单元受阻，工作队列已自动熔断暂停：请按受阻单元逐条排查修复，恢复后先对受阻单元执行 reset_item 再从断点续跑`,
                  }
                : {}),
            })
            .where(eq(WorkRunTable.id, runID))
            .run()
            .pipe(Effect.orDie)
          // 熔断挂起与手动挂起同语义：重置上下文 epoch，下回合 baseline 不再包含续跑约束
          if (tripped) yield* SessionContextEpoch.reset(db, active.session_id)
          yield* publishUpdate(db, events, runID)
          return fromRows(yield* selectRunOrDie(db, runID), items)
        }),

      resetItem: (runID, itemSeq) => transitionItem(runID, itemSeq, "blocked", "pending"),

      recordProgress: (runID, note) =>
        Effect.gen(function* () {
          yield* withActiveRun(runID)
          yield* db
            .update(WorkRunTable)
            .set({ progress_note: note })
            .where(eq(WorkRunTable.id, runID))
            .run()
            .pipe(Effect.orDie)
          yield* publishUpdate(db, events, runID)
        }),

      complete: (runID) =>
        Effect.gen(function* () {
          yield* withActiveRun(runID)
          const items = yield* selectItems(db, runID)
          const unfinished = items.filter((item) => item.status !== "done" && item.status !== "skipped")
          if (unfinished.length > 0) {
            const blockedCount = unfinished.filter((item) => item.status === "blocked").length
            const activeRow = activeRowOf(unfinished)
            return yield* new InvalidTransition({
              reason:
                blockedCount > 0
                  ? `还有 ${unfinished.length} 个未终结单元（含 ${blockedCount} 个受阻单元），不能终结队列；请恢复受阻单元、确认跳过后再终结，或挂起队列等待外部条件恢复`
                  : `还有 ${unfinished.length} 个未终结单元，不能终结队列`,
              code: "unfinished_items",
              allowedActions:
                blockedCount > 0
                  ? ["reset_item", "skip_item", "pause"]
                  : ["claim", "complete_item", "skip_item", "block_item"],
              ...(activeRow === undefined ? {} : { activeItem: toItem(activeRow) }),
            })
          }
          yield* db
            .update(WorkRunTable)
            .set({ status: "complete" })
            .where(eq(WorkRunTable.id, runID))
            .run()
            .pipe(Effect.orDie)
          const run = yield* selectRunOrDie(db, runID)
          yield* publishUpdate(db, events, run.id)
          // 状态迁移纳入 epoch 失效语义（design D4）：终结后重置上下文 epoch，
          // 下回合 initialize 重新生成 baseline，active 注入约束随迁移当回合消失
          yield* SessionContextEpoch.reset(db, run.session_id)
          return fromRows(run, items)
        }),

      // 用户打断与面板挂起共用：不打断进行中回合，当前单元结算后守卫读 paused 放行
      pause: (sessionID) =>
        Effect.gen(function* () {
          const run = yield* current(sessionID)
          if (run === undefined || run.status !== "active") return yield* new NoActiveRun()
          yield* db
            .update(WorkRunTable)
            .set({ status: "paused" })
            .where(eq(WorkRunTable.id, run.id))
            .run()
            .pipe(Effect.orDie)
          const row = yield* selectRunOrDie(db, run.id)
          yield* publishUpdate(db, events, row.id)
          // 挂起重置上下文 epoch：下回合 baseline 不再包含续跑约束
          yield* SessionContextEpoch.reset(db, row.session_id)
          return fromRows(row, yield* selectItems(db, run.id))
        }),

      // provider 失败结算专用：单条 UPDATE 同时落 status 与失败原因，只发一次变更事件；
      // 不复用用户 pause（保留原进度笔记）+ recordProgress（两次写库与两次事件）
      suspendForProviderError: (sessionID, note) =>
        Effect.gen(function* () {
          const run = yield* current(sessionID)
          if (run === undefined || run.status !== "active") return undefined
          yield* db
            .update(WorkRunTable)
            .set({ status: "paused", progress_note: note })
            .where(eq(WorkRunTable.id, run.id))
            .run()
            .pipe(Effect.orDie)
          yield* SessionContextEpoch.reset(db, sessionID)
          const row = yield* selectRunOrDie(db, run.id)
          yield* publishUpdate(db, events, row.id)
          return fromRows(row, yield* selectItems(db, run.id))
        }),

      resume: (sessionID) =>
        Effect.gen(function* () {
          const run = yield* db
            .select()
            .from(WorkRunTable)
            .where(and(eq(WorkRunTable.session_id, sessionID), eq(WorkRunTable.status, "paused")))
            .get()
            .pipe(Effect.orDie)
          if (run === undefined) return yield* new NoActiveRun()
          yield* db
            .update(WorkRunTable)
            .set({ status: "active", continuation_count: 0, no_progress_count: 0 })
            .where(eq(WorkRunTable.id, run.id))
            .run()
            .pipe(Effect.orDie)
          const row = yield* selectRunOrDie(db, run.id)
          yield* publishUpdate(db, events, row.id)
          // 恢复重置上下文 epoch：下回合 initialize 以 active 队列重新生成 baseline 注入约束
          yield* SessionContextEpoch.reset(db, row.session_id)
          return fromRows(row, yield* selectItems(db, run.id))
        }),

      // 守卫判定 + 阀门（design D5）：续跑同时递增计数（无进展熔断依赖单元迁移清零），
      // 阀门触发时直接转 paused 并放行。limits 由 runner 从 agent 配置解析
      guardDecide: (sessionID, limits) =>
        Effect.gen(function* () {
          const run = yield* current(sessionID)
          if (run === undefined || run.status !== "active") return { action: "stop", reason: "no_run" }
          const executable = run.items.some((item) => item.status === "pending" || item.status === "in_progress")
          if (!executable) return { action: "stop", reason: "no_executable" }
          const resolved = run.items.filter((item) => item.status === "done" || item.status === "skipped").length
          const active = activeItemOf(run.items)
          const position = `当前进度 ${resolved}/${run.items.length}${active === undefined ? "" : `，进行中单元 #${active.seq} ${active.title}`}`
          if (run.continuationCount >= limits.continuationLimit) {
            yield* db
              .update(WorkRunTable)
              .set({
                status: "paused",
                progress_note: `同一单元连续自动续跑已达上限 ${limits.continuationLimit} 次（${position}），工作队列已自动暂停：请检查当前单元是否卡死，明确处理方向后恢复队列（恢复将重置计数从断点续跑）`,
              })
              .where(eq(WorkRunTable.id, run.id))
              .run()
              .pipe(Effect.orDie)
            // 熔断挂起重置上下文 epoch：下回合 baseline 不再包含续跑约束
            yield* SessionContextEpoch.reset(db, run.sessionID)
            yield* publishUpdate(db, events, run.id)
            return { action: "stop", reason: "limit_reached" }
          }
          if (run.noProgressCount >= limits.noProgressLimit) {
            yield* db
              .update(WorkRunTable)
              .set({
                status: "paused",
                progress_note: `连续 ${limits.noProgressLimit} 次自动续跑无单元推进（${position}），工作队列已自动暂停：请检查进度笔记与受阻原因，明确下一步后恢复队列（恢复将重置计数续跑）`,
              })
              .where(eq(WorkRunTable.id, run.id))
              .run()
              .pipe(Effect.orDie)
            yield* SessionContextEpoch.reset(db, run.sessionID)
            yield* publishUpdate(db, events, run.id)
            return { action: "stop", reason: "no_progress" }
          }
          yield* db
            .update(WorkRunTable)
            .set({ continuation_count: run.continuationCount + 1, no_progress_count: run.noProgressCount + 1 })
            .where(eq(WorkRunTable.id, run.id))
            .run()
            .pipe(Effect.orDie)
          const row = yield* selectRunOrDie(db, run.id)
          yield* publishUpdate(db, events, row.id)
          return {
            action: "continue",
            run: fromRows(row, yield* selectItems(db, run.id)),
          }
        }),
    }

    return Service.of(interfaceImpl)
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [EventV2.node, Database.node] })
