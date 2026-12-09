export * as SessionV2 from "./session"
export * from "./session/schema"

import { DateTime, Effect, Layer, Schema, Context, Stream, Semaphore } from "effect"
import { ListAnchor } from "@opennovel-ai/schema/session"
import { and, asc, desc, eq, gt, isNotNull, isNull, like, lt, or, type SQL } from "drizzle-orm"
import { ProjectV2 } from "./project"
import { WorkspaceV2 } from "./workspace"
import { ModelV2 } from "./model"
import { Location } from "./location"
import { SessionMessage } from "./session/message"
import { SessionCompactionCandidate } from "./session/compaction-candidate"
import { Prompt } from "./session/prompt"
import { PromptInput } from "@opennovel-ai/schema/prompt-input"
import { EventV2 } from "./event"
import { Database } from "./database/database"
import { SessionProjector } from "./session/projector"
import { SessionMessageTable, SessionTable } from "./session/sql"
import { SessionSchema } from "./session/schema"
import { AbsolutePath, PositiveInt, RelativePath } from "./schema"
import { AgentV2 } from "./agent"
import { CommandV2 } from "./command"
import { InstallationVersion } from "./installation/version"
import { Global } from "./global"
import { Slug } from "./util/slug"
import { ProjectTable } from "./project/sql"
import path from "path"
import { fromRow } from "./session/info"
import { SessionRunner } from "./session/runner/index"
import { SessionStore } from "./session/store"
import { SessionExecution } from "./session/execution"
import { Node, makeGlobalNode } from "./effect/app-node"
import { LocationServiceMap } from "./location-service-map"
import { MessageDecodeError } from "./session/error"
import { SessionEvent } from "./session/event"
import { SessionInput } from "./session/input"
import { SessionWatermark } from "./session/watermark"
import { SessionHistory } from "./session/history"
import { SessionContextEpoch } from "./session/context-epoch"
import { Snapshot } from "./snapshot"
import { SessionRevert } from "./session/revert"
import { SessionTodo } from "./session/todo"
import { File } from "./file"
import { Revert } from "@opennovel-ai/schema/revert"
import { FSUtil } from "./fs-util"
import { SessionDurable } from "@opennovel-ai/schema/durable-event-manifest"

export const RevertState = Revert.State
export type RevertState = Revert.State

// get project -> project.locations
//
// get all sessions
//

// - by project
//   - by subpath
// - by workspace (home is special)

export { ListAnchor }

const ListInputBase = {
  workspaceID: WorkspaceV2.ID.pipe(Schema.optional),
  search: Schema.String.pipe(Schema.optional),
  roots: Schema.Boolean.pipe(Schema.optional),
  archived: Schema.Boolean.pipe(Schema.optional),
  limit: PositiveInt.pipe(Schema.optional),
  order: Schema.Literals(["asc", "desc"]).pipe(Schema.optional),
  anchor: ListAnchor.pipe(Schema.optional),
}

// global 是应用端全局页的保留哨兵，语义为全局数据目录（见 global-directory-resolution）。
const DirectoryFilter = Schema.Union([AbsolutePath, Schema.Literals(["global"])])
const ListDirectoryInput = Schema.Struct({
  ...ListInputBase,
  directory: DirectoryFilter,
})

const ListProjectInput = Schema.Struct({
  ...ListInputBase,
  project: ProjectV2.ID,
  subpath: RelativePath.pipe(Schema.optional),
})

const ListAllInput = Schema.Struct(ListInputBase)

export const ListInput = Schema.Union([ListDirectoryInput, ListProjectInput, ListAllInput])
export type ListInput = typeof ListInput.Type

type CreateInput = {
  id?: SessionSchema.ID
  parentID?: SessionSchema.ID
  title?: string
  agent?: AgentV2.ID
  model?: ModelV2.Ref
  location?: Location.Ref
}

type CompactInput = {
  sessionID: SessionSchema.ID
  prompt?: Prompt
}

type CompactCancelInput = {
  sessionID: SessionSchema.ID
  messageID: SessionMessage.ID
}

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("Session.NotFoundError", {
  sessionID: SessionSchema.ID,
}) {}

export class OperationUnavailableError extends Schema.TaggedErrorClass<OperationUnavailableError>()(
  "Session.OperationUnavailableError",
  {
    operation: Schema.Literals(["shell", "skill"]),
  },
) {}

export class CommandNotFoundError extends Schema.TaggedErrorClass<CommandNotFoundError>()(
  "Session.CommandNotFoundError",
  {
    sessionID: SessionSchema.ID,
    command: Schema.String,
    available: Schema.Array(Schema.String),
  },
) {}

export { ContextSnapshotDecodeError, MessageDecodeError } from "./session/error"

export class PromptConflictError extends Schema.TaggedErrorClass<PromptConflictError>()("Session.PromptConflictError", {
  sessionID: SessionSchema.ID,
  messageID: SessionMessage.ID,
}) {}
export const MessageNotFoundError = SessionRevert.MessageNotFoundError
export type MessageNotFoundError = SessionRevert.MessageNotFoundError

export type Error =
  | NotFoundError
  | MessageDecodeError
  | OperationUnavailableError
  | PromptConflictError
  | CommandNotFoundError

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<SessionSchema.Info[]>
  readonly create: (input: CreateInput) => Effect.Effect<SessionSchema.Info, NotFoundError>
  readonly children: (sessionID: SessionSchema.ID) => Effect.Effect<SessionSchema.Info[], NotFoundError>
  readonly synthetic: (input: {
    readonly id?: SessionMessage.ID
    readonly sessionID: SessionSchema.ID
    readonly text: string
    readonly resume?: boolean
  }) => Effect.Effect<void, NotFoundError>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<SessionSchema.Info, NotFoundError>
  readonly messages: (input: {
    sessionID: SessionSchema.ID
    limit?: number
    order?: "asc" | "desc"
    cursor?: {
      id: SessionMessage.ID
      direction: "previous" | "next"
    }
  }) => Effect.Effect<SessionMessage.Message[], NotFoundError | MessageDecodeError>
  readonly message: (input: {
    sessionID: SessionSchema.ID
    messageID: SessionMessage.ID
  }) => Effect.Effect<SessionMessage.Message | undefined, MessageDecodeError>
  readonly context: (
    sessionID: SessionSchema.ID,
  ) => Effect.Effect<SessionMessage.Message[], NotFoundError | MessageDecodeError>
  readonly events: (input: {
    sessionID: SessionSchema.ID
    after?: number
  }) => Stream.Stream<SessionEvent.DurableEvent, NotFoundError>
  readonly history: (input: {
    sessionID: SessionSchema.ID
    after?: number
    limit: number
  }) => Effect.Effect<{ events: ReadonlyArray<SessionEvent.DurableEvent>; hasMore: boolean }, NotFoundError>
  readonly switchAgent: (input: { sessionID: SessionSchema.ID; agent: string }) => Effect.Effect<void, NotFoundError>
  readonly switchModel: (input: {
    sessionID: SessionSchema.ID
    model: ModelV2.Ref
  }) => Effect.Effect<void, NotFoundError>
  readonly prompt: (input: {
    id?: SessionMessage.ID
    sessionID: SessionSchema.ID
    prompt: PromptInput.Prompt
    delivery?: SessionInput.Delivery
    resume?: boolean
  }) => Effect.Effect<SessionInput.Admitted, NotFoundError | PromptConflictError>
  readonly shell: (input: {
    id?: EventV2.ID
    sessionID: SessionSchema.ID
    command: string
    resume?: boolean
  }) => Effect.Effect<void, OperationUnavailableError>
  readonly skill: (input: {
    id?: EventV2.ID
    sessionID: SessionSchema.ID
    skill: string
    resume?: boolean
  }) => Effect.Effect<void, OperationUnavailableError>
  readonly compact: (input: CompactInput) => Effect.Effect<SessionSchema.CompactionAdmission, NotFoundError | MessageDecodeError>
  readonly compactCancel: (
    input: CompactCancelInput,
  ) => Effect.Effect<void, NotFoundError | MessageNotFoundError | MessageDecodeError>
  readonly wait: (id: SessionSchema.ID) => Effect.Effect<void, NotFoundError>
  readonly command: (input: {
    id?: SessionMessage.ID
    sessionID: SessionSchema.ID
    command: string
    arguments?: string
    resume?: boolean
  }) => Effect.Effect<SessionInput.Admitted, NotFoundError | CommandNotFoundError | PromptConflictError>
  readonly update: (input: {
    sessionID: SessionSchema.ID
    title?: string
    archived?: number | null
  }) => Effect.Effect<SessionSchema.Info, NotFoundError>
  readonly move: (input: {
    sessionID: SessionSchema.ID
    location: Location.Ref
    subdirectory?: RelativePath
  }) => Effect.Effect<void, NotFoundError>
  readonly remove: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly todo: (sessionID: SessionSchema.ID) => Effect.Effect<readonly SessionTodo.Info[], NotFoundError>
  readonly diff: (
    sessionID: SessionSchema.ID,
  ) => Effect.Effect<readonly File.Diff[], NotFoundError | MessageDecodeError | Snapshot.Error>
  readonly active: Effect.Effect<ReadonlySet<SessionSchema.ID>>
  readonly resume: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError | SessionRunner.RunError>
  readonly interrupt: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly revert: {
    readonly stage: (input: {
      sessionID: SessionSchema.ID
      messageID: SessionMessage.ID
      files?: boolean
    }) => Effect.Effect<Revert.State, NotFoundError | MessageNotFoundError | Snapshot.Error>
    readonly clear: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError | Snapshot.Error>
    readonly commit: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError>
  }
}

export class Service extends Context.Service<Service, Interface>()("@opennovel/v2/Session") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const database = yield* Database.Service
    const db = database.db
    const events = yield* EventV2.Service
    const projects = yield* ProjectV2.Service
    const execution = yield* SessionExecution.Service
    const store = yield* SessionStore.Service
    const locations = yield* LocationServiceMap.Service
    const decodeMessage = Schema.decodeUnknownEffect(SessionMessage.Message)
    const isDurableSessionEvent = Schema.is(SessionEvent.Durable)
    const decode = (row: typeof SessionMessageTable.$inferSelect) =>
      decodeMessage({ ...row.data, id: row.id, type: row.type }).pipe(
        Effect.mapError(
          () =>
            new MessageDecodeError({
              sessionID: SessionSchema.ID.make(row.session_id),
              messageID: SessionMessage.ID.make(row.id),
            }),
        ),
      )

    // 手动压缩准入的进程内 singleflight 锁：只防同进程并发重复入队，不伪装集群锁
    const compactionLocks = new Map<SessionSchema.ID, Semaphore.Semaphore>()
    // 手动压缩改为 durable 排队操作：受理即发布 Queued 并 advisory 唤醒 drain，立即返回操作 ID；
    // 跳过预检（空历史/未知窗口）不创建操作，直接 skipped
    const compactAdmission = (session: SessionSchema.Info) =>
      Effect.gen(function* () {
        // 复用本进程已受理的活跃操作（queued/running）：并发/重复请求返回同一操作，不重复入队
        const active = yield* SessionHistory.activeCompaction(db, session.id)
        if (active !== undefined && active.status !== undefined)
          return { messageID: active.id, status: active.status }
        // 无可压缩内容时不创建操作（epoch/entries 都是本地库查询，不依赖 location 服务引导）
        const epoch = yield* SessionContextEpoch.stored(db, session.id)
        const entries = yield* SessionHistory.entriesForRunner(db, session.id, epoch?.baseline_seq ?? 0)
        if (entries.length === 0) return { status: "skipped" as const }
        // 未知窗口（模型未配置等）不伪造操作；水位失败一律按 skipped 受理，不阻断用户
        const watermark = yield* SessionWatermark.Service.use((service) => service.get(session)).pipe(
          Effect.provide(locations.get(session.location)),
          Effect.catchCause(() => Effect.succeed(undefined)),
        )
        if (watermark === undefined || watermark.window === undefined) return { status: "skipped" as const }
        const messageID = SessionMessage.ID.create()
        yield* events.publish(SessionEvent.Compaction.Queued, {
          sessionID: session.id,
          messageID,
          timestamp: yield* DateTime.now,
          reason: "manual",
        })
        // advisory：durable Queued 已是事实来源，wake 只负责尽快唤起 drain 执行
        yield* execution.wake(session.id)
        return { messageID, status: "queued" as const }
      })

    // switchAgent/switchModel 的复用入口：命令 frontmatter 也必须在受理 prompt 前落定模型
    const switchModel = Effect.fn("V2Session.switchModel")(function* (input: {
      sessionID: SessionSchema.ID
      model: ModelV2.Ref
    }) {
      const session = yield* result.get(input.sessionID)
      if (
        session.model?.providerID === input.model.providerID &&
        session.model.id === input.model.id &&
        (session.model.variant ?? "default") === (input.model.variant ?? "default")
      )
        return
      yield* events.publish(SessionEvent.ModelSwitched, {
        sessionID: input.sessionID,
        messageID: SessionMessage.ID.create(),
        timestamp: yield* DateTime.now,
        model: input.model,
      })
    })

    const result = Service.of({
      create: Effect.fn("V2Session.create")(function* (input) {
        const sessionID = input.id ?? SessionSchema.ID.create()
        const recorded = yield* store.get(sessionID)
        if (recorded) return recorded
        // 子会话从父行继承 location / metadata / permission（对齐上游 create 语义）
        const parent = input.parentID
          ? yield* db.select().from(SessionTable).where(eq(SessionTable.id, input.parentID)).get().pipe(Effect.orDie)
          : undefined
        if (input.parentID && parent === undefined) return yield* new NotFoundError({ sessionID: input.parentID })
        const location = parent
          ? Location.Ref.make({
              directory: AbsolutePath.make(parent.directory),
              ...(parent.workspace_id ? { workspaceID: parent.workspace_id } : {}),
            })
          : input.location
        if (location === undefined)
          return yield* Effect.die(new Error("Session.create requires a location or an existing parentID"))
        const project = yield* projects.resolve(location.directory)
        yield* db
          .insert(ProjectTable)
          .values({ id: project.id, worktree: project.directory, vcs: project.vcs?.type, sandboxes: [] })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        const now = yield* DateTime.now
        const relative = path.relative(project.directory, location.directory).replaceAll("\\", "/")
        const projected = yield* events
          .publish(
            SessionEvent.Created,
            {
              sessionID,
              timestamp: now,
              projectID: project.id,
              directory: location.directory,
              ...(relative === "" ? {} : { path: RelativePath.make(relative) }),
              ...(location.workspaceID === undefined ? {} : { workspaceID: location.workspaceID }),
              ...(input.parentID === undefined ? {} : { parentID: input.parentID }),
              slug: Slug.create(),
              title: input.title ?? `New session - ${new Date(DateTime.toEpochMillis(now)).toISOString()}`,
              ...(input.agent === undefined ? {} : { agent: input.agent }),
              ...(input.model === undefined
                ? {}
                : {
                    model: {
                      id: ModelV2.ID.make(input.model.id),
                      providerID: input.model.providerID,
                      ...(input.model.variant === undefined ? {} : { variant: input.model.variant }),
                    },
                  }),
              version: InstallationVersion,
              ...(parent?.metadata == null ? {} : { metadata: parent.metadata }),
              ...(parent?.permission == null ? {} : { permission: parent.permission }),
            },
            { location },
          )
          .pipe(
            Effect.as({ type: "created" } as const),
            Effect.catchDefect((defect) => {
              if (!(defect instanceof SessionProjector.SessionAlreadyProjected)) {
                return Effect.die(defect)
              }
              // Concurrent creation lost the projection race. The existing Session identity wins.
              return store
                .get(sessionID)
                .pipe(
                  Effect.flatMap((session) =>
                    session ? Effect.succeed({ type: "existing", session } as const) : Effect.die(defect),
                  ),
                )
            }),
          )
        if (projected.type === "existing") return projected.session
        // TODO: Restore recorded sessions onto replacement synchronized workspaces in a future API slice.
        return yield* result.get(sessionID).pipe(Effect.orDie)
      }),
      children: Effect.fn("V2Session.children")(function* (sessionID) {
        yield* result.get(sessionID)
        return yield* store.list({ parentID: sessionID })
      }),
      synthetic: Effect.fn("V2Session.synthetic")((input) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* result.get(input.sessionID)
            // 同 id 重复注入（完成通知重放）经由 admission 的 find-existing / LifecycleConflict 幂等
            yield* SessionInput.admit(db, events, {
              id: input.id ?? SessionMessage.ID.create(),
              sessionID: input.sessionID,
              prompt: Prompt.fromUserMessage({ text: input.text }),
              delivery: "steer",
            }).pipe(
              Effect.catchDefect((defect) =>
                defect instanceof SessionInput.LifecycleConflict ? Effect.void : Effect.die(defect),
              ),
              Effect.asVoid,
            )
            if (input.resume !== false) yield* execution.wake(input.sessionID)
          }),
        ),
      ),
      get: Effect.fn("V2Session.get")(function* (sessionID) {
        const session = yield* store.get(sessionID)
        if (!session) return yield* new NotFoundError({ sessionID })
        // 水位是派生读模型：任何失败（模型未配置/Location 未引导等）都不阻断 get，仅不带 context
        const [context, preparing] = yield* Effect.all(
          [
            SessionWatermark.Service.use((service) => service.get(session)).pipe(
              Effect.provide(locations.get(session.location)),
              Effect.catchCause(() => Effect.succeed(undefined)),
            ),
            SessionCompactionCandidate.Service.use((service) => service.active(session.id)).pipe(
              Effect.provide(locations.get(session.location)),
              Effect.catchCause(() => Effect.succeed(false)),
            ),
          ],
          { concurrency: "unbounded" },
        )
        if (context === undefined) return session
        return { ...session, context: preparing ? { ...context, preparing: true } : context }
      }),
      list: Effect.fn("V2Session.list")(function* (input = {}) {
        const direction = input.anchor?.direction ?? "next"
        const requestedOrder = input.order ?? "desc"
        const order = direction === "previous" ? (requestedOrder === "asc" ? "desc" : "asc") : requestedOrder
        const sortColumn = SessionTable.time_created
        const conditions: SQL[] = []
        if ("directory" in input) {
          const directory = input.directory === "global" ? Global.Path.data : input.directory
          conditions.push(eq(SessionTable.directory, directory))
        }
        if (input.workspaceID) conditions.push(eq(SessionTable.workspace_id, input.workspaceID))
        if ("project" in input) conditions.push(eq(SessionTable.project_id, input.project))
        if (input.search) conditions.push(like(SessionTable.title, `%${input.search}%`))
        if (input.roots === true) conditions.push(isNull(SessionTable.parent_id))
        if (input.archived === true) conditions.push(isNotNull(SessionTable.time_archived))
        if (input.archived === false) conditions.push(isNull(SessionTable.time_archived))
        if (input.anchor) {
          conditions.push(
            order === "asc"
              ? or(
                  gt(sortColumn, input.anchor.time),
                  and(eq(sortColumn, input.anchor.time), gt(SessionTable.id, input.anchor.id)),
                )!
              : or(
                  lt(sortColumn, input.anchor.time),
                  and(eq(sortColumn, input.anchor.time), lt(SessionTable.id, input.anchor.id)),
                )!,
          )
        }
        const query = db
          .select()
          .from(SessionTable)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(
            order === "asc" ? asc(sortColumn) : desc(sortColumn),
            order === "asc" ? asc(SessionTable.id) : desc(SessionTable.id),
          )
        const rows = yield* (input.limit === undefined ? query.all() : query.limit(input.limit).all()).pipe(
          Effect.orDie,
        )
        return (direction === "previous" ? rows.toReversed() : rows).map((row) => fromRow(row))
      }),
      messages: Effect.fn("V2Session.messages")(function* (input) {
        yield* result.get(input.sessionID)
        const direction = input.cursor?.direction ?? "next"
        const requestedOrder = input.order ?? "desc"
        const order = direction === "previous" ? (requestedOrder === "asc" ? "desc" : "asc") : requestedOrder
        const anchor = input.cursor
          ? yield* db
              .select({ seq: SessionMessageTable.seq })
              .from(SessionMessageTable)
              .where(
                and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.id, input.cursor.id)),
              )
              .get()
              .pipe(Effect.orDie)
          : undefined
        if (input.cursor && !anchor) return []
        const boundary = anchor
          ? order === "asc"
            ? gt(SessionMessageTable.seq, anchor.seq)
            : lt(SessionMessageTable.seq, anchor.seq)
          : undefined
        const where = boundary
          ? and(eq(SessionMessageTable.session_id, input.sessionID), boundary)
          : eq(SessionMessageTable.session_id, input.sessionID)
        const query = db
          .select()
          .from(SessionMessageTable)
          .where(where)
          .orderBy(order === "asc" ? asc(SessionMessageTable.seq) : desc(SessionMessageTable.seq))
        const rows = yield* (input.limit === undefined ? query.all() : query.limit(input.limit).all()).pipe(
          Effect.orDie,
        )
        return yield* Effect.forEach(direction === "previous" ? rows.toReversed() : rows, decode)
      }),
      message: Effect.fn("V2Session.message")(function* (input) {
        const stored = yield* store.message(input.messageID)
        return stored?.sessionID === input.sessionID ? stored.message : undefined
      }),
      context: Effect.fn("V2Session.context")(function* (sessionID) {
        yield* result.get(sessionID)
        return yield* store.context(sessionID)
      }),
      events: (input) =>
        Stream.unwrap(
          result
            .get(input.sessionID)
            .pipe(Effect.as(events.durable({ aggregateID: input.sessionID, after: input.after }))),
        ).pipe(Stream.filter((event): event is SessionEvent.DurableEvent => isDurableSessionEvent(event))),
      history: Effect.fn("V2Session.history")(function* (input) {
        yield* result.get(input.sessionID)
        return yield* EventV2.readAggregate(db, {
          ...input,
          aggregateID: input.sessionID,
          manifest: SessionDurable,
        })
      }),
      prompt: Effect.fn("V2Session.prompt")((input) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* result.get(input.sessionID)
            const prompt = resolvePrompt(input.prompt)
            const messageID = input.id ?? SessionMessage.ID.create()
            const delivery = input.delivery ?? "steer"
            const expected = { sessionID: input.sessionID, messageID, prompt, delivery }
            const admitted = yield* SessionInput.admit(db, events, {
              id: messageID,
              sessionID: input.sessionID,
              prompt,
              delivery,
            }).pipe(
              Effect.catchDefect((defect) =>
                defect instanceof SessionInput.LifecycleConflict
                  ? new PromptConflictError({ sessionID: input.sessionID, messageID })
                  : Effect.die(defect),
              ),
            )
            if (!SessionInput.equivalent(admitted, expected))
              return yield* new PromptConflictError({ sessionID: input.sessionID, messageID })
            if (input.resume !== false) yield* execution.wake(admitted.sessionID)
            return admitted
          }),
        ),
      ),
      shell: Effect.fn("V2Session.shell")(function* () {
        return yield* new OperationUnavailableError({ operation: "shell" })
      }),
      skill: Effect.fn("V2Session.skill")(function* () {
        return yield* new OperationUnavailableError({ operation: "skill" })
      }),
      switchAgent: Effect.fn("V2Session.switchAgent")(function* (input) {
        yield* result.get(input.sessionID)
        yield* events.publish(SessionEvent.AgentSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          agent: input.agent,
        })
      }),
      switchModel,
      compact: Effect.fn("V2Session.compact")(function* (input) {
        const session = yield* result.get(input.sessionID)
        let lock = compactionLocks.get(session.id)
        if (!lock) {
          lock = Semaphore.makeUnsafe(1)
          compactionLocks.set(session.id, lock)
        }
        return yield* lock.withPermit(compactAdmission(session))
      }),
      // 撤销排队操作或停止运行中操作：取消只结算压缩操作本身，不触碰原始 durable 输入与已完成消息
      compactCancel: Effect.fn("V2Session.compactCancel")(function* (input) {
        const session = yield* result.get(input.sessionID)
        const message = yield* SessionHistory.message(db, session.id, input.messageID)
        // 非压缩消息没有可取消的操作：失败直接中断，与 switchAgent 一致不引入 return 分支
        const compaction =
          message?.type === "compaction" ? message : yield* new MessageNotFoundError({ sessionID: session.id, messageID: input.messageID })
        // queued/running/终态互斥，顺序分支恰好其一生效；终态幂等 no-op：撤销与完成/失败的竞态不产生第二个终态
        if (compaction.status === "queued")
          yield* events.publish(SessionEvent.Compaction.Interrupted, {
            sessionID: session.id,
            messageID: compaction.id,
            timestamp: yield* DateTime.now,
            cause: "user",
          })
        if (compaction.status === "running")
          // 运行中停止沿用 interrupt 所有权链：由压缩 finalizer 在 drain 被中断时发布 Interrupted
          yield* execution.interrupt(session.id)
      }),
      wait: Effect.fn("V2Session.wait")(function* (sessionID) {
        yield* result.get(sessionID)
        yield* execution.wait(sessionID)
      }),
      command: Effect.fn("V2Session.command")((input) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const session = yield* result.get(input.sessionID)
            const commands = yield* CommandV2.Service.use((service) => service.list()).pipe(
              Effect.provide(locations.get(session.location)),
            )
            const found = commands.find((command) => command.name === input.command)
            if (!found)
              return yield* new CommandNotFoundError({
                sessionID: input.sessionID,
                command: input.command,
                available: commands.map((command) => command.name),
              })
            // 命令 frontmatter 的模型是命令级硬约束：必须先落到 session，
            // 否则 runner 会执行实例默认模型，changelog/commit 等脚本化命令失去路由语义。
            if (found.model !== undefined) yield* switchModel({ sessionID: input.sessionID, model: found.model })
            const prompt = Prompt.fromUserMessage({
              text: CommandV2.expandTemplate(found.template, input.arguments ?? ""),
            })
            const messageID = input.id ?? SessionMessage.ID.create()
            const expected = { sessionID: input.sessionID, messageID, prompt, delivery: "steer" as const }
            const admitted = yield* SessionInput.admit(db, events, {
              id: messageID,
              sessionID: input.sessionID,
              prompt,
              delivery: "steer",
            }).pipe(
              Effect.catchDefect((defect) =>
                defect instanceof SessionInput.LifecycleConflict
                  ? new PromptConflictError({ sessionID: input.sessionID, messageID })
                  : Effect.die(defect),
              ),
            )
            if (!SessionInput.equivalent(admitted, expected))
              return yield* new PromptConflictError({ sessionID: input.sessionID, messageID })
            if (input.resume !== false) yield* execution.wake(admitted.sessionID)
            return admitted
          }),
        ),
      ),
      update: Effect.fn("V2Session.update")(function* (input) {
        yield* result.get(input.sessionID)
        yield* events.publish(SessionEvent.Updated, {
          sessionID: input.sessionID,
          timestamp: yield* DateTime.now,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.archived === undefined ? {} : { archived: input.archived }),
        })
        return yield* result.get(input.sessionID)
      }),
      move: Effect.fn("V2Session.move")(function* (input) {
        yield* result.get(input.sessionID)
        yield* events.publish(SessionEvent.Moved, {
          sessionID: input.sessionID,
          timestamp: yield* DateTime.now,
          location: input.location,
          ...(input.subdirectory === undefined ? {} : { subdirectory: input.subdirectory }),
        })
      }),
      remove: Effect.fn("V2Session.remove")(function* (sessionID) {
        const row = yield* db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get().pipe(Effect.orDie)
        // 幂等：会话已不存在时视为删除成功（对齐 V1 remove 语义）
        if (!row) return
        yield* result.interrupt(sessionID)
        // parent_id 无 FK 级联，子会话必须显式递归删除
        const kids = yield* store.list({ parentID: sessionID })
        yield* Effect.forEach(kids, (kid) => result.remove(kid.id), { discard: true })
        // projector 的 Deleted 分支删 session 行并 FK 级联清理各会话表
        yield* events.publish(
          SessionEvent.Deleted,
          { sessionID, timestamp: yield* DateTime.now },
          {
            location: Location.Ref.make({
              directory: AbsolutePath.make(row.directory),
              ...(row.workspace_id === null ? {} : { workspaceID: row.workspace_id }),
            }),
          },
        )
        yield* events.remove(sessionID)
      }),
      todo: Effect.fn("V2Session.todo")(function* (sessionID) {
        const session = yield* result.get(sessionID)
        return yield* SessionTodo.Service.use((todos) => todos.get(sessionID)).pipe(
          Effect.provide(locations.get(session.location)),
        )
      }),
      diff: Effect.fn("V2Session.diff")(function* (sessionID) {
        const session = yield* result.get(sessionID)
        const messages = yield* result.messages({ sessionID })
        // 会话累计 diff：首个 assistant 的 snapshot.start → 最新 snapshot.end（runner 每步捕获）
        const snapshots = messages.flatMap((message) =>
          message.type === "assistant" && message.snapshot ? [message.snapshot] : [],
        )
        const from = snapshots.find((snapshot) => snapshot.start !== undefined)?.start
        const to = snapshots.findLast((snapshot) => snapshot.end !== undefined)?.end
        if (from === undefined || to === undefined) return []
        return yield* Snapshot.Service.use((snapshot) =>
          snapshot.diff({ from: Snapshot.ID.make(from), to: Snapshot.ID.make(to) }),
        ).pipe(Effect.provide(locations.get(session.location)))
      }),
      active: execution.active,
      resume: Effect.fn("V2Session.resume")(function* (sessionID) {
        yield* result.get(sessionID)
        yield* execution.resume(sessionID)
      }),
      interrupt: Effect.fn("V2Session.interrupt")((sessionID) =>
        Effect.uninterruptible(execution.interrupt(sessionID)),
      ),
      revert: {
        stage: Effect.fn("V2Session.revert.stage")(function* (input) {
          const session = yield* result.get(input.sessionID)
          return yield* SessionRevert.stage({ session, messageID: input.messageID, files: input.files }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.provideService(EventV2.Service, events),
            Effect.provide(locations.get(session.location)),
          )
        }),
        clear: Effect.fn("V2Session.revert.clear")(function* (sessionID) {
          const session = yield* result.get(sessionID)
          yield* SessionRevert.clear(session).pipe(
            Effect.provideService(EventV2.Service, events),
            Effect.provide(locations.get(session.location)),
          )
        }),
        commit: Effect.fn("V2Session.revert.commit")(function* (sessionID) {
          const session = yield* result.get(sessionID)
          yield* SessionRevert.commit(session).pipe(Effect.provideService(EventV2.Service, events))
        }),
      },
    })

    return result
  }),
)


const resolvePrompt = (input: PromptInput.Prompt) =>
  Prompt.make({
    text: input.text,
    agents: input.agents,
    files: input.files?.map((file) => {
      const dataMime = file.uri.match(/^data:([^;,]+)[;,]/i)?.[1]
      const target = URL.canParse(file.uri) ? new URL(file.uri).pathname : (file.name ?? file.uri)
      return {
        ...file,
        mime: dataMime ?? (target.endsWith("/") ? "application/x-directory" : FSUtil.mimeType(target)),
      }
    }),
  })

// 显式注解读窄 node 静态类型：位置树成员（subagent 工具）依赖本 node 时，其错误
// 通道会展开 deps 里 LocationServiceMap.node 的类型，反向到达 LocationServiceMap
// .Service 的类基（内嵌整棵位置树类型），形成 TS2506/TS2456 循环。注解让 TS 在
// 循环点直接采用本类型，不再重入初始化式推导。运行时图不受影响。
export const node: Node.GlobalNode<Service> = makeGlobalNode({
  service: Service,
  layer: layer.pipe(Layer.orDie),
  deps: [
    Database.node,
    EventV2.node,
    ProjectV2.node,
    SessionExecution.node,
    SessionStore.node,
    LocationServiceMap.node,
    SessionProjector.node,
  ],
})
