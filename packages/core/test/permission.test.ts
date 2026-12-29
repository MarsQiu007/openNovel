import { describe, expect } from "bun:test"
import { Cause, Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { AgentV2 } from "@opennovel-ai/core/agent"
import { Config } from "@opennovel-ai/core/config"
import { Database } from "@opennovel-ai/core/database/database"
import { AppNodeBuilder } from "@opennovel-ai/core/effect/app-node-builder"
import { LayerNode } from "@opennovel-ai/core/effect/layer-node"
import { EventV2 } from "@opennovel-ai/core/event"
import { Global } from "@opennovel-ai/core/global"
import { Location } from "@opennovel-ai/core/location"
import { PermissionV2 } from "@opennovel-ai/core/permission"
import { PermissionJudge } from "@opennovel-ai/core/permission/judge"
import { PermissionTable } from "@opennovel-ai/core/permission/sql"
import { PermissionSaved } from "@opennovel-ai/core/permission/saved"
import { PluginBoot } from "@opennovel-ai/core/plugin/boot"
import { Project } from "@opennovel-ai/core/project"
import { ProjectTable } from "@opennovel-ai/core/project/sql"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionTable } from "@opennovel-ai/core/session/sql"
import { SessionStore } from "@opennovel-ai/core/session/store"
import { State } from "@opennovel-ai/core/state"
import { Permission } from "@opennovel-ai/schema/permission"
import { eq } from "drizzle-orm"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"

const current = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
)
// 与下方 judge integration 的 Global 桩一致：桩配置文档的 path 位于该目录下才会被识别为用户级定义。
const TEST_GLOBAL_DIR = "/test/global"
const globalNode = Layer.succeed(Global.Service, Global.make({ config: TEST_GLOBAL_DIR }))
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionStore.node,
      PermissionSaved.node,
      AgentV2.node,
      PluginBoot.node,
      PermissionV2.node,
    ]),
    [[Location.node, current]],
  ),
)

function setup(rules: PermissionV2.Ruleset = []) {
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id: SessionV2.ID.make("ses_test"),
        project_id: Project.ID.global,
        slug: "test",
        directory: "/project",
        title: "test",
        version: "test",
        agent: "test",
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* setRules(rules)
  })
}

function setRules(rules: PermissionV2.Ruleset) {
  return Effect.gen(function* () {
    const agents = yield* AgentV2.Service
    yield* agents.transform((editor) =>
      editor.update(AgentV2.ID.make("test"), (agent) => {
        agent.permissions = [...rules]
      }),
    )
  })
}

function assertion(input: Partial<PermissionV2.AssertInput> = {}) {
  return {
    id: PermissionV2.ID.create("per_test"),
    sessionID: SessionV2.ID.make("ses_test"),
    action: "write",
    resources: ["src/index.ts"],
    ...input,
  } satisfies PermissionV2.AssertInput
}

function waitForRequest() {
  return Effect.gen(function* () {
    const service = yield* PermissionV2.Service
    const events = yield* EventV2.Service
    const asked = yield* Deferred.make<PermissionV2.Request>()
    const unsubscribe = yield* events.listen((event) =>
      event.type === PermissionV2.Event.Asked.type
        ? Deferred.succeed(asked, event.data as PermissionV2.Request).pipe(Effect.asVoid)
        : Effect.void,
    )
    yield* Effect.addFinalizer(() => unsubscribe)
    const fiber = yield* service.assert(assertion()).pipe(Effect.forkScoped)
    const request = yield* Deferred.await(asked)
    return { service, fiber, request }
  })
}

describe("PermissionV2", () => {
  it.effect("waits for plugin boot before resolving agent rules", () =>
    Effect.gen(function* () {
      yield* setup()
      const pluginBoot = yield* PluginBoot.Service
      const agents = yield* AgentV2.Service
      const service = yield* PermissionV2.Service
      yield* pluginBoot.arm

      const started = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      const finished = yield* Deferred.make<PermissionV2.AskResult>()

      yield* Effect.gen(function* () {
        // 模拟 PluginInternal 引导批：State.batch 在批末才提交 AgentV2 变更，提交前注册表为空
        const batch = yield* State.batch(
          agents.transform((editor) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(gate)
              editor.update(AgentV2.ID.make("test"), (agent) => {
                agent.permissions = [{ action: "read", resource: "*.env", effect: "ask" }]
              })
            }),
          ),
        ).pipe(Effect.forkScoped)
        yield* Deferred.await(started)

        const pending = yield* service
          .ask(assertion({ action: "read", resources: [".env"] }))
          .pipe(
            Effect.tap((result) => Deferred.succeed(finished, result)),
            Effect.forkScoped({ startImmediately: true }),
          )
        // 引导批未提交且未放行时不得抢跑（否则会按空注册表误判为 deny）
        expect(yield* Deferred.isDone(finished)).toBe(false)

        yield* Deferred.succeed(gate, undefined)
        yield* Fiber.join(batch)
        yield* pluginBoot.release

        expect(yield* Fiber.join(pending)).toEqual({
          id: PermissionV2.ID.create("per_test"),
          effect: "ask",
        })
      }).pipe(Effect.ensuring(Effect.asVoid(Deferred.succeed(gate, undefined))))
    }),
  )

  it.effect("rejects a missing session without waiting for plugin boot", () =>
    Effect.gen(function* () {
      yield* setup()
      const pluginBoot = yield* PluginBoot.Service
      yield* pluginBoot.arm
      const service = yield* PermissionV2.Service

      const error = yield* service.ask(assertion({ sessionID: SessionV2.ID.make("ses_missing") })).pipe(Effect.flip)
      expect(error._tag).toBe("Session.NotFoundError")
    }),
  )

  it.effect("returns the evaluated effect and only queues prompts", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "write", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "allow" })
      expect(yield* service.list()).toEqual([])
      yield* setRules([{ action: "write", resource: "*", effect: "deny" }])
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "deny" })
      expect(yield* service.list()).toEqual([])
      yield* setRules([])
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "ask" })
      expect(yield* service.get(PermissionV2.ID.create("per_test"))).toBeDefined()
    }),
  )

  it.effect("evaluates against an explicit provider-turn agent", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "write", resource: "*", effect: "allow" }])
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make("reviewer"), (agent) => {
          agent.permissions.push({ action: "write", resource: "*", effect: "deny" })
        }),
      )
      const service = yield* PermissionV2.Service

      expect(yield* service.ask(assertion())).toMatchObject({ effect: "allow" })
      expect(yield* service.ask(assertion({ agent: AgentV2.ID.make("reviewer") }))).toMatchObject({ effect: "deny" })
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make("reviewer"), (agent) => {
          agent.permissions = []
        }),
      )
      expect(yield* service.ask(assertion({ agent: AgentV2.ID.make("reviewer") }))).toMatchObject({ effect: "ask" })
      expect(yield* service.get(PermissionV2.ID.create("per_test"))).not.toHaveProperty("agent")
    }),
  )

  it.effect("allows and denies from explicit rules without asking", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "write", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service
      yield* service.assert(assertion())
      yield* setRules([{ action: "write", resource: "*", effect: "deny" }])
      const blocked = yield* service.assert(assertion()).pipe(Effect.flip)
      expect(blocked).toBeInstanceOf(PermissionV2.BlockedError)
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("allows managed output reads without granting external directory access", () =>
    Effect.gen(function* () {
      yield* setup([
        { action: "*", resource: "*", effect: "deny" },
        { action: "read", resource: "*", effect: "allow" },
      ])
      const service = yield* PermissionV2.Service

      expect(yield* service.ask(assertion({ action: "read", resources: ["tool_123"] }))).toMatchObject({ effect: "allow" })
      expect(
        yield* service.ask(assertion({ action: "external_directory", resources: ["/tmp/tool-output/*"] })),
      ).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("uses build permissions when the Session agent is omitted", () =>
    Effect.gen(function* () {
      yield* setup()
      const { db } = yield* Database.Service
      yield* db
        .update(SessionTable)
        .set({ agent: null })
        .where(eq(SessionTable.id, SessionV2.ID.make("ses_test")))
        .run()
        .pipe(Effect.orDie)
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make("build"), (agent) => {
          agent.permissions = [{ action: "todowrite", resource: "*", effect: "allow" }]
        }),
      )

      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion({ action: "todowrite", resources: ["*"] }))).toEqual({
        id: PermissionV2.ID.create("per_test"),
        effect: "allow",
      })
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("denies omitted-agent permissions when no primary default agent exists", () =>
    Effect.gen(function* () {
      yield* setup()
      const { db } = yield* Database.Service
      yield* db
        .update(SessionTable)
        .set({ agent: null })
        .where(eq(SessionTable.id, SessionV2.ID.make("ses_test")))
        .run()
        .pipe(Effect.orDie)
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) => {
        editor.remove(AgentV2.ID.make("test"))
        editor.remove(AgentV2.ID.make("build"))
      })

      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion())).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "deny" })
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("evaluates bash with the normal configured-rule semantics", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service
      const bash = assertion({ action: "bash", resources: ["pwd"] })
      expect(yield* service.ask(bash)).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "allow" })

      yield* setRules([])
      expect(yield* service.ask(bash)).toEqual({ id: PermissionV2.ID.create("per_test"), effect: "ask" })
      expect(yield* service.get(PermissionV2.ID.create("per_test"))).toBeDefined()
    }),
  )

  it.effect("uses saved bash approvals while preserving configured deny precedence", () =>
    Effect.gen(function* () {
      yield* setup()
      const saved = yield* PermissionSaved.Service
      yield* saved.add({ projectID: Project.ID.global, action: "bash", resources: ["pwd"] })

      const service = yield* PermissionV2.Service
      expect(yield* service.ask(assertion({ action: "bash", resources: ["pwd"] }))).toEqual({
        id: PermissionV2.ID.create("per_test"),
        effect: "allow",
      })
      expect(yield* service.list()).toEqual([])

      yield* setRules([{ action: "bash", resource: "*", effect: "deny" }])
      expect(yield* service.ask(assertion({ action: "bash", resources: ["pwd"] }))).toEqual({
        id: PermissionV2.ID.create("per_test"),
        effect: "deny",
      })
    }),
  )

  it.effect("resolves an asked permission once", () =>
    Effect.gen(function* () {
      yield* setup()
      const { service, fiber, request } = yield* waitForRequest()
      expect(yield* service.list()).toEqual([request])
      expect(yield* service.forSession(request.sessionID)).toEqual([request])
      expect(yield* service.forSession(SessionV2.ID.make("ses_other"))).toEqual([])
      expect(yield* service.get(request.id)).toEqual(request)
      yield* service.reply({ requestID: request.id, reply: "once" })
      yield* Fiber.join(fiber)
      expect(yield* service.list()).toEqual([])
      expect(yield* service.get(request.id)).toBeUndefined()
    }),
  )

  it.effect("defects when an asked permission is declined", () =>
    Effect.gen(function* () {
      yield* setup()
      const { service, fiber, request } = yield* waitForRequest()
      yield* service.reply({ requestID: request.id, reply: "reject" })
      const exit = yield* Fiber.await(fiber)

      expect(exit._tag).toBe("Failure")
      if (exit._tag === "Failure")
        expect(
          exit.cause.reasons.some(
            (reason) => Cause.isDieReason(reason) && reason.defect instanceof PermissionV2.DeclinedError,
          ),
        ).toBe(true)
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("interrupting a pending assertion withdraws it and later requests remain replyable", () =>
    Effect.gen(function* () {
      yield* setup()
      const { service, fiber, request } = yield* waitForRequest()
      const events = yield* EventV2.Service
      const replied = yield* Deferred.make<(typeof PermissionV2.Event.Replied.Type)["data"]>()
      const unsubscribe = yield* events.listen((event) => {
        if (event.type !== PermissionV2.Event.Replied.type) return Effect.void
        const data = Schema.decodeUnknownSync(PermissionV2.Event.Replied.data)(event.data)
        if (data.requestID !== request.id) return Effect.void
        return Deferred.succeed(replied, data).pipe(Effect.asVoid)
      })
      yield* Effect.addFinalizer(() => unsubscribe)

      yield* Fiber.interrupt(fiber)

      expect(yield* service.list()).toEqual([])
      expect(yield* Deferred.await(replied)).toMatchObject({
        sessionID: request.sessionID,
        requestID: request.id,
        reply: "reject",
      })

      const next = yield* service.ask(assertion({ id: PermissionV2.ID.create("per_next") }))
      expect(next.effect).toBe("ask")
      expect((yield* service.list()).map((item) => item.id)).toEqual([next.id])
      yield* service.reply({ requestID: next.id, reply: "once" })
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("a normal reply emits one replied event and the cleanup does not duplicate it", () =>
    Effect.gen(function* () {
      yield* setup()
      const { service, fiber, request } = yield* waitForRequest()
      const events = yield* EventV2.Service
      let count = 0
      const unsubscribe = yield* events.listen((event) => {
        if (event.type !== PermissionV2.Event.Replied.type) return Effect.void
        const data = Schema.decodeUnknownSync(PermissionV2.Event.Replied.data)(event.data)
        if (data.requestID === request.id) count++
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsubscribe)

      yield* service.reply({ requestID: request.id, reply: "once" })
      yield* Fiber.join(fiber)

      expect(count).toBe(1)
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("exact plugin authorization ignores wildcard allow", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const service = yield* PermissionV2.Service

      const result = yield* service.ask(
        assertion({ action: "plugin_gate_tool", resources: ["*"], save: ["*"], exact: true }),
      )
      expect(result.effect).toBe("ask")
      expect(yield* service.list()).toHaveLength(1)
    }),
  )

  it.effect("exact plugin authorization allows an exact allow rule without prompting", () =>
    Effect.gen(function* () {
      yield* setup([
        { action: "*", resource: "*", effect: "allow" },
        { action: "plugin_gate_tool", resource: "*", effect: "allow" },
      ])
      const service = yield* PermissionV2.Service

      const result = yield* service.ask(
        assertion({ action: "plugin_gate_tool", resources: ["*"], save: ["*"], exact: true }),
      )
      expect(result.effect).toBe("allow")
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("exact plugin authorization preserves exact ask and deny precedence", () =>
    Effect.gen(function* () {
      yield* setup([
        { action: "*", resource: "*", effect: "allow" },
        { action: "plugin_gate_tool", resource: "*", effect: "ask" },
      ])
      const service = yield* PermissionV2.Service
      expect(
        (yield* service.ask(assertion({ action: "plugin_gate_tool", resources: ["*"], exact: true }))).effect,
      ).toBe("ask")

      yield* setRules([
        { action: "*", resource: "*", effect: "allow" },
        { action: "plugin_gate_tool", resource: "*", effect: "deny" },
      ])
      expect(
        (yield* service.ask(assertion({ action: "plugin_gate_tool", resources: ["*"], exact: true }))).effect,
      ).toBe("deny")
    }),
  )

  it.effect("exact plugin authorization accepts saved exact allow rules", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const saved = yield* PermissionSaved.Service
      yield* saved.add({ projectID: Project.ID.global, action: "plugin_gate_tool", resources: ["*"] })
      const service = yield* PermissionV2.Service

      const result = yield* service.ask(
        assertion({ action: "plugin_gate_tool", resources: ["*"], exact: true }),
      )
      expect(result.effect).toBe("allow")
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.effect("exact plugin sub-action authorization matches saved resources per mode", () =>
    Effect.gen(function* () {
      yield* setup([{ action: "*", resource: "*", effect: "allow" }])
      const saved = yield* PermissionSaved.Service
      yield* saved.add({ projectID: Project.ID.global, action: "arc_rebuild", resources: ["replace_all"] })
      const service = yield* PermissionV2.Service

      const allowed = yield* service.ask(
        assertion({ action: "arc_rebuild", resources: ["replace_all"], exact: true }),
      )
      expect(allowed.effect).toBe("allow")
      const asked = yield* service.ask(
        assertion({ action: "arc_rebuild", resources: ["replace_matching"], exact: true }),
      )
      expect(asked.effect).toBe("ask")
    }),
  )

  it.effect("stores and removes saved resources for a project", () =>
    Effect.gen(function* () {
      yield* setup()
      const service = yield* PermissionV2.Service
      const asked = yield* Deferred.make<PermissionV2.Request>()
      const events = yield* EventV2.Service
      const unsubscribe = yield* events.listen((event) =>
        event.type === PermissionV2.Event.Asked.type
          ? Deferred.succeed(asked, event.data as PermissionV2.Request).pipe(Effect.asVoid)
          : Effect.void,
      )
      yield* Effect.addFinalizer(() => unsubscribe)
      const fiber = yield* service.assert(assertion({ save: ["src/*"] })).pipe(Effect.forkScoped)
      const request = yield* Deferred.await(asked)
      yield* service.reply({ requestID: request.id, reply: "always" })
      yield* Fiber.join(fiber)

      const { db } = yield* Database.Service
      expect(
        yield* db.select().from(PermissionTable).where(eq(PermissionTable.project_id, Project.ID.global)).all(),
      ).toMatchObject([{ action: "write", resource: "src/*" }])
      const saved = yield* PermissionSaved.Service
      const id = (yield* saved.list())[0]!.id
      expect(yield* saved.list()).toEqual([{ id, projectID: Project.ID.global, action: "write", resource: "src/*" }])
      yield* service.assert(assertion({ id: PermissionV2.ID.create("per_next"), resources: ["src/next.ts"] }))
      yield* saved.remove(id)
      expect(yield* saved.list()).toEqual([])
    }),
  )
})

describe("PermissionV2 judge integration", () => {
  const decode = Schema.decodeUnknownSync(Config.Info)
  // 用可变桩替代节点：provideService 无法穿透已构建的 PermissionV2 层内捕获的配置/裁判实例
  const state: {
    mode: "ask" | "judge" | "judge-shadow"
    judge: PermissionJudge.Interface["judge"]
    calls: number
  } = {
    mode: "ask",
    judge: () => Effect.succeed({ decision: Permission.Decision.make({ effect: "ask" }), model: "stub" }),
    calls: 0,
  }
  const configNode = Layer.succeed(
    Config.Service,
    Config.Service.of({
      entries: () =>
        Effect.succeed(
          state.mode === "ask"
            ? []
            : [
                new Config.Document({
                  type: "document",
                  // path 位于全局配置目录下，latestScoped 识别为用户级定义（真实加载的文档恒带 path）
                  path: `${TEST_GLOBAL_DIR}/opennovel.json`,
                  info: decode({ permission: { mode: state.mode } }),
                }),
              ],
        ),
    }),
  )
  const judgeNode = Layer.succeed(
    PermissionJudge.Service,
    PermissionJudge.Service.of({
      judge: (input) => {
        state.calls++
        return state.judge(input)
      },
    }),
  )
  const itJudge = testEffect(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        EventV2.node,
        SessionStore.node,
        PermissionSaved.node,
        AgentV2.node,
        PermissionV2.node,
      ]),
      [
        [Location.node, current],
        [Global.node, globalNode],
        [Config.node, configNode],
        [PermissionJudge.node, judgeNode],
      ],
    ),
  )

  const judgeGiving = (effect: Permission.Effect, reason?: string): PermissionJudge.Interface["judge"] => () =>
    Effect.succeed({ decision: Permission.Decision.make({ effect, reason }), model: "stub" })

  itJudge.effect("skips the judge when an explicit deny rule matches", () =>
    Effect.gen(function* () {
      state.mode = "judge"
      state.calls = 0
      state.judge = judgeGiving("allow")
      yield* setup([{ action: "bash", resource: "*", effect: "deny" }])
      const service = yield* PermissionV2.Service
      const result = yield* service.ask(assertion({ action: "bash", resources: ["pwd"] }))
      expect(result.effect).toBe("deny")
      expect(state.calls).toBe(0)
    }),
  )

  itJudge.effect("still asks a human in shadow mode while recording the judged event", () =>
    Effect.gen(function* () {
      state.mode = "judge-shadow"
      state.calls = 0
      state.judge = judgeGiving("allow")
      yield* setup()
      const events = yield* EventV2.Service
      const judged = yield* Deferred.make<(typeof PermissionV2.Event.Judged.Type)["data"]>()
      const unsubscribe = yield* events.listen((event) =>
        event.type === PermissionV2.Event.Judged.type
          ? Deferred.succeed(judged, Schema.decodeUnknownSync(PermissionV2.Event.Judged.data)(event.data)).pipe(
              Effect.asVoid,
            )
          : Effect.void,
      )
      yield* Effect.addFinalizer(() => unsubscribe)
      const service = yield* PermissionV2.Service
      const result = yield* service.ask(assertion({ action: "bash", resources: ["pwd"] }))
      expect(result.effect).toBe("ask")
      expect(state.calls).toBe(1)
      expect(yield* Deferred.await(judged)).toMatchObject({ decision: "allow", model: "stub", mode: "judge-shadow" })
      expect(yield* service.get(result.id)).toBeDefined()
    }),
  )

  itJudge.effect("allows consecutive judge approvals without persisting to PermissionSaved", () =>
    Effect.gen(function* () {
      state.mode = "judge"
      state.calls = 0
      state.judge = judgeGiving("allow")
      yield* setup()
      const service = yield* PermissionV2.Service
      yield* service.assert(assertion({ action: "bash", resources: ["pwd"] }))
      yield* service.assert(assertion({ action: "bash", resources: ["pwd"] }))
      expect(state.calls).toBe(2)
      expect(yield* service.list()).toEqual([])
      const saved = yield* PermissionSaved.Service
      expect(yield* saved.list()).toEqual([])
    }),
  )

  itJudge.effect("feeds the judge denial reason back as CorrectedError feedback", () =>
    Effect.gen(function* () {
      state.mode = "judge"
      state.calls = 0
      state.judge = judgeGiving("deny", "会删除工程目录")
      yield* setup()
      const service = yield* PermissionV2.Service
      const error = yield* service.assert(assertion({ action: "bash", resources: ["rm -rf ."] })).pipe(Effect.flip)
      if (!(error instanceof PermissionV2.CorrectedError)) throw new Error("expected CorrectedError")
      expect(error.feedback).toBe("会删除工程目录")
    }),
  )
})
