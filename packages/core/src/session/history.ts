import { and, asc, desc, eq, gt, gte, isNull, lt, ne, or, sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Database } from "../database/database"
import { MessageDecodeError } from "./error"
import { SessionMessage } from "./message"
import { SessionSchema } from "./schema"
import { SessionContextEpochTable, SessionMessageTable, SessionTable } from "./sql"

type DatabaseService = Database.Interface["db"]

const decode = Schema.decodeUnknownEffect(SessionMessage.Message)

// 只有真正完成的压缩才是历史锚点：旧消息无 status 字段（按 completed 兼容），
// failed/interrupted/queued/running 消息不得截断历史
const completedCompaction = or(
  isNull(sql`json_extract(${SessionMessageTable.data}, '$.status')`),
  eq(sql`json_extract(${SessionMessageTable.data}, '$.status')`, "completed"),
)

// queued/running 是进行中操作：准入 singleflight 用它们去重，但绝不能当历史锚点
const activeCompactionFilter = or(
  eq(sql`json_extract(${SessionMessageTable.data}, '$.status')`, "queued"),
  eq(sql`json_extract(${SessionMessageTable.data}, '$.status')`, "running"),
)

const queuedCompactionFilter = eq(sql`json_extract(${SessionMessageTable.data}, '$.status')`, "queued")

export const latestCompaction = Effect.fnUntraced(function* (db: DatabaseService, sessionID: SessionSchema.ID) {
  return yield* db
    .select({
      seq: SessionMessageTable.seq,
      recentStartID: sql<SessionMessage.ID | null>`json_extract(${SessionMessageTable.data}, '$.recentStartID')`,
    })
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        eq(SessionMessageTable.type, "compaction"),
        completedCompaction,
      ),
    )
    .orderBy(desc(SessionMessageTable.seq))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
})

const nativeRecentRows = Effect.fnUntraced(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  compaction: { readonly seq: number; readonly recentStartID: SessionMessage.ID | null } | undefined,
  baselineSeq: number,
) {
  if (!compaction?.recentStartID) return []
  const start = yield* db
    .select({ seq: SessionMessageTable.seq, type: SessionMessageTable.type })
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, sessionID), eq(SessionMessageTable.id, compaction.recentStartID)))
    .get()
    .pipe(Effect.orDie)
  if (!start || start.type === "compaction" || start.seq >= compaction.seq) return []
  return yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        gte(SessionMessageTable.seq, start.seq),
        lt(SessionMessageTable.seq, compaction.seq),
        ne(SessionMessageTable.type, "compaction"),
        or(ne(SessionMessageTable.type, "system"), gt(SessionMessageTable.seq, baselineSeq)),
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
})

const messageRows = Effect.fnUntraced(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  compaction: { readonly seq: number } | undefined,
  baselineSeq?: number,
) {
  const rows = yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        compaction
          ? or(
              gte(SessionMessageTable.seq, compaction.seq),
              baselineSeq === undefined
                ? undefined
                : and(eq(SessionMessageTable.type, "system"), gt(SessionMessageTable.seq, baselineSeq)),
            )
          : undefined,
        baselineSeq === undefined
          ? undefined
          : or(ne(SessionMessageTable.type, "system"), gt(SessionMessageTable.seq, baselineSeq)),
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
  return rows
})

const decodeMessageRow = (row: typeof SessionMessageTable.$inferSelect) =>
  decode({ ...row.data, id: row.id, type: row.type }).pipe(
    Effect.mapError(
      () =>
        new MessageDecodeError({
          sessionID: SessionSchema.ID.make(row.session_id),
          messageID: SessionMessage.ID.make(row.id),
        }),
    ),
  )

export const load = Effect.fn("SessionHistory.load")(function* (db: DatabaseService, sessionID: SessionSchema.ID) {
  const [epoch, compaction] = yield* Effect.all(
    [
      db
        .select({ baselineSeq: SessionContextEpochTable.baseline_seq })
        .from(SessionContextEpochTable)
        .where(eq(SessionContextEpochTable.session_id, sessionID))
        .get()
        .pipe(Effect.orDie),
      latestCompaction(db, sessionID),
    ],
    { concurrency: "unbounded" },
  )
  return yield* Effect.forEach(yield* messageRows(db, sessionID, compaction, epoch?.baselineSeq), decodeMessageRow)
})

export const loadForRunner = Effect.fn("SessionHistory.loadForRunner")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  baselineSeq: number,
) {
  return (yield* entriesForRunner(db, sessionID, baselineSeq)).map((entry) => entry.message)
})

export const entriesForRunner = Effect.fn("SessionHistory.entriesForRunner")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  baselineSeq: number,
) {
  const compaction = yield* latestCompaction(db, sessionID)
  const rows = yield* messageRows(db, sessionID, compaction, baselineSeq)
  const recentRows = yield* nativeRecentRows(db, sessionID, compaction, baselineSeq)
  const decodeEntry = (row: typeof SessionMessageTable.$inferSelect) =>
    decodeMessageRow(row).pipe(Effect.map((message) => ({ seq: row.seq, message })))
  const recent = yield* Effect.forEach(recentRows, decodeEntry).pipe(
    Effect.catchTag("Session.MessageDecodeError", () => Effect.succeed([])),
  )
  const current = yield* Effect.forEach(rows, decodeEntry)
  if (recent.length === 0 || compaction === undefined) return current
  const checkpoint = current.findIndex((entry) => entry.seq === compaction.seq)
  if (checkpoint < 0) return current
  return [...current.slice(0, checkpoint + 1), ...recent, ...current.slice(checkpoint + 1)]
})

/**
 * 最新一条进行中（queued/running）的压缩操作：手动压缩准入的 singleflight 复用游标。
 * 与只取 completed 的历史锚点不同，这里关心尚未闭环的操作。
 */
export const activeCompaction = Effect.fn("SessionHistory.activeCompaction")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  const row = yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        eq(SessionMessageTable.type, "compaction"),
        activeCompactionFilter,
      ),
    )
    .orderBy(desc(SessionMessageTable.seq))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  if (!row) return undefined
  const message = yield* decodeMessageRow(row)
  return message.type === "compaction" ? message : undefined
})

/**
 * 最早一条 queued 压缩操作：排队执行的工作队列头部。取最早而非最新，
 * 保证 drain 循环把入队早于 drain 启动的操作全部执行完，不会在最新操作闭环后漏掉旧操作。
 */
export const oldestQueuedCompaction = Effect.fn("SessionHistory.oldestQueuedCompaction")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  const row = yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        eq(SessionMessageTable.type, "compaction"),
        queuedCompactionFilter,
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  if (!row) return undefined
  const message = yield* decodeMessageRow(row)
  return message.type === "compaction" ? message : undefined
})

/**
 * 按 ID 读取单条消息：压缩撤销与中断结算需要精确核对操作当前状态（queued/running/终态）。
 */
export const message = Effect.fn("SessionHistory.message")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  messageID: SessionMessage.ID,
) {
  const row = yield* db
    .select()
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, sessionID), eq(SessionMessageTable.id, messageID)))
    .get()
    .pipe(Effect.orDie)
  if (!row) return undefined
  return yield* decodeMessageRow(row)
})

/**
 * 本 location 目录下所有进行中（queued/running）的压缩操作：进程恢复结算的扫描入口。
 * 与单会话的 activeCompaction 共用同一过滤器，保证「进行中」语义一致；directory 取
 * SessionTable 中会话创建时落入的 location 目录串，与 map cell 的 ref.directory 同源可比。
 */
export const activeCompactionsByDirectory = Effect.fn("SessionHistory.activeCompactionsByDirectory")(function* (
  db: DatabaseService,
  directory: typeof SessionTable.$inferSelect.directory,
) {
  const rows = yield* db
    .select({ sessionID: SessionTable.id, row: SessionMessageTable })
    .from(SessionMessageTable)
    .innerJoin(SessionTable, eq(SessionMessageTable.session_id, SessionTable.id))
    .where(
      and(eq(SessionTable.directory, directory), eq(SessionMessageTable.type, "compaction"), activeCompactionFilter),
    )
    .orderBy(asc(SessionMessageTable.session_id), asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
  return yield* Effect.forEach(rows, ({ sessionID, row }) =>
    decodeMessageRow(row).pipe(Effect.map((message) => ({ sessionID, message }))),
  )
})

export * as SessionHistory from "./history"
