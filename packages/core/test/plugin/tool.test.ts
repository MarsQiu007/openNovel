import { describe, expect } from "bun:test"
import { Effect, Fiber, Option, Schema } from "effect"
import { define, toolFailure, type ToolContext } from "@opennovel-ai/plugin/v2/effect"
import { AgentV2 } from "@opennovel-ai/core/agent"
import { Database } from "@opennovel-ai/core/database/database"
import { PermissionV2 } from "@opennovel-ai/core/permission"
import { PluginV2 } from "@opennovel-ai/core/plugin"
import { Project } from "@opennovel-ai/core/project"
import { ProjectTable } from "@opennovel-ai/core/project/sql"
import { QuestionV2 } from "@opennovel-ai/core/question"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionTable } from "@opennovel-ai/core/session/sql"
import { SystemContext } from "@opennovel-ai/core/system-context/index"
import { SystemContextRegistry } from "@opennovel-ai/core/system-context/registry"
import { ToolRegistry } from "@opennovel-ai/core/tool/registry"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const sessionID = SessionV2.ID.make("ses_plugin_tool")
const agent = AgentV2.ID.make("tester")
const assistantMessageID = SessionMessage.ID.make("msg_plugin_tool")

const insertSession = (id: SessionV2.ID, parentID?: SessionV2.ID) =>
  Effect.gen(function* () {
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
        id,
        project_id: Project.ID.global,
        slug: "test",
        directory: "/project",
        title: "test",
        version: "test",
        agent: "tester",
        ...(parentID ? { parent_id: parentID } : {}),
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
  })

const settle = (name: string, input: unknown) =>
  Effect.gen(function* () {
    const registry = yield* ToolRegistry.Service
    const materialized = yield* registry.materialize()
    return yield* materialized.settle({
      sessionID,
      agent,
      assistantMessageID,
      call: { type: "tool-call", id: `call_${name}`, name, input },
    })
  })

const setAgentRules = (rules: PermissionV2.Ruleset) =>
  Effect.gen(function* () {
    const agents = yield* AgentV2.Service
    yield* agents.transform((editor) =>
      editor.update(agent, (info) => {
        info.permissions = [...rules]
      }),
    )
  })

const allowPluginTools = (...names: string[]) =>
  setAgentRules([
    { action: "*", resource: "*", effect: "allow" },
    ...names.map((action) => ({ action, resource: "*", effect: "allow" as const })),
  ])

const registerGateTool = (
  id: string,
  name: string,
  execute: (context: ToolContext) => Promise<string>,
  options: { description?: string; permission?: string } = {},
) =>
  Effect.gen(function* () {
    const plugins = yield* PluginV2.Service
    yield* plugins.add(
      PluginV2.ID.make(id),
      define({
        id,
        effect: (ctx) =>
          ctx.tool
            .transform((editor) => {
              editor.add(name, {
                description: options.description ?? "gated plugin tool",
                args: Schema.Struct({}),
                ...(options.permission === undefined ? {} : { permission: options.permission }),
                execute: (_args, toolCtx) => execute(toolCtx),
              })
            })
            .pipe(Effect.asVoid),
      }).effect,
    )
  })

describe("PluginHost tool domain", () => {
  it.effect("registers staged tools as canonical tools and settles them", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("plugin_echo", "plugin_struct")
      const plugins = yield* PluginV2.Service
      const seen: Array<{ sessionID: string; agent: string; messageID: string; directory: string }> = []

      yield* plugins.add(
        PluginV2.ID.make("tool-basic"),
        define({
          id: "tool-basic",
          effect: (ctx) =>
            ctx.tool
              .transform((editor) => {
                editor.add("plugin_echo", {
                  description: "echoes input",
                  args: Schema.Struct({ text: Schema.String }),
                  execute: (args, toolCtx) => {
                    seen.push({
                      sessionID: toolCtx.sessionID,
                      agent: toolCtx.agent,
                      messageID: toolCtx.messageID,
                      directory: toolCtx.directory,
                    })
                    return Promise.resolve(`echo:${args.text}`)
                  },
                })
                editor.add("plugin_struct", {
                  description: "structured result",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve({ title: "t", output: "struct-out", metadata: { k: 1 } }),
                })
              })
              .pipe(Effect.asVoid),
        }).effect,
      )

      const registry = yield* ToolRegistry.Service
      const materialized = yield* registry.materialize()
      const names = materialized.definitions.map((definition) => definition.name)
      expect(names).toContain("plugin_echo")
      expect(names).toContain("plugin_struct")
      const echo = materialized.definitions.find((definition) => definition.name === "plugin_echo")
      expect(echo?.inputSchema).toMatchObject({
        type: "object",
        properties: { text: { type: "string" } },
      })

      const text = yield* settle("plugin_echo", { text: "hi" })
      expect(text.result).toEqual({ type: "text", value: "echo:hi" })
      const struct = yield* settle("plugin_struct", {})
      expect(struct.result).toEqual({ type: "text", value: "struct-out" })
      expect(seen).toEqual([{ sessionID, agent, messageID: assistantMessageID, directory: expect.any(String) }])
    }),
  )

  it.effect("applies the category vocabulary gate to plugin tool rejections", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("gate_factory", "gate_plain", "gate_type")
      const plugins = yield* PluginV2.Service

      yield* plugins.add(
        PluginV2.ID.make("tool-failure-gate"),
        define({
          id: "tool-failure-gate",
          effect: (ctx) =>
            ctx.tool
              .transform((editor) => {
                editor.add("gate_factory", {
                  description: "category failure",
                  args: Schema.Struct({}),
                  execute: () => Promise.reject(toolFailure("not_found", "章节不存在", { code: "chapter_not_found" })),
                })
                editor.add("gate_plain", {
                  description: "plain error",
                  args: Schema.Struct({}),
                  execute: () => Promise.reject(new Error("普通错误")),
                })
                editor.add("gate_type", {
                  description: "type error",
                  args: Schema.Struct({}),
                  execute: () => Promise.reject(new TypeError("类型不对")),
                })
              })
              .pipe(Effect.asVoid),
        }).effect,
      )

      const factory = yield* settle("gate_factory", {})
      expect(factory.result).toEqual({
        type: "error",
        value: "章节不存在",
        metadata: { name: "not_found", code: "chapter_not_found" },
      })
      const plain = yield* settle("gate_plain", {})
      expect(plain.result).toEqual({ type: "error", value: "普通错误" })
      const typed = yield* settle("gate_type", {})
      expect(typed.result).toEqual({ type: "error", value: "类型不对" })
    }),
  )

  it.effect("applies staging update/remove only within the current transform", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("staged_tool")
      const plugins = yield* PluginV2.Service

      yield* plugins.add(
        PluginV2.ID.make("tool-staging"),
        define({
          id: "tool-staging",
          effect: (ctx) =>
            ctx.tool
              .transform((editor) => {
                editor.add("staged_tool", {
                  description: "v1",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve("v1"),
                })
                editor.update("staged_tool", {
                  description: "v2",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve("v2"),
                })
                editor.update("absent_tool", {
                  description: "no-op",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve("absent"),
                })
                editor.add("ghost_tool", {
                  description: "removed",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve("ghost"),
                })
                editor.remove("ghost_tool")
                expect(editor.list()).toEqual(["staged_tool"])
                expect(editor.get("staged_tool")?.description).toBe("v2")
              })
              .pipe(Effect.asVoid),
        }).effect,
      )

      const registry = yield* ToolRegistry.Service
      const materialized = yield* registry.materialize()
      const names = materialized.definitions.map((definition) => definition.name)
      expect(names).toContain("staged_tool")
      expect(names).not.toContain("ghost_tool")
      expect(names).not.toContain("absent_tool")

      const result = yield* settle("staged_tool", {})
      expect(result.result).toEqual({ type: "text", value: "v2" })
    }),
  )

  it.effect("dispose removes the batch and reveals the previous registration", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("dup_tool")
      const plugins = yield* PluginV2.Service
      const disposes: Array<Effect.Effect<void>> = []

      yield* plugins.add(
        PluginV2.ID.make("tool-overlay"),
        define({
          id: "tool-overlay",
          effect: (ctx) =>
            Effect.gen(function* () {
              const first = yield* ctx.tool.transform((editor) => {
                editor.add("dup_tool", {
                  description: "first",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve("first"),
                })
              })
              disposes.push(first.dispose)
              const second = yield* ctx.tool.transform((editor) => {
                editor.add("dup_tool", {
                  description: "second",
                  args: Schema.Struct({}),
                  execute: () => Promise.resolve("second"),
                })
              })
              disposes.push(second.dispose)
            }),
        }).effect,
      )

      expect((yield* settle("dup_tool", {})).result).toEqual({ type: "text", value: "second" })
      yield* disposes[1]!
      expect((yield* settle("dup_tool", {})).result).toEqual({ type: "text", value: "first" })
      yield* disposes[0]!
      expect((yield* settle("dup_tool", {})).result).toEqual({ type: "error", value: "Unknown tool: dup_tool" })
    }),
  )

  it.effect("bridges ask into PermissionV2 and blocks until reply", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      const plugins = yield* PluginV2.Service
      const permission = yield* PermissionV2.Service

      yield* plugins.add(
        PluginV2.ID.make("tool-ask"),
        define({
          id: "tool-ask",
          effect: (ctx) =>
            Effect.gen(function* () {
              yield* ctx.agent.transform((draft) => {
                draft.update("tester", (info) => {
                  info.permissions = [
                    { action: "*", resource: "*", effect: "ask" },
                    { action: "ask_tool", resource: "*", effect: "allow" },
                  ]
                })
              })
              yield* ctx.tool
                .transform((editor) => {
                  editor.add("ask_tool", {
                    description: "asks then answers",
                    args: Schema.Struct({}),
                    execute: async (args, toolCtx) => {
                      await toolCtx.ask({ permission: "edit", patterns: ["*"], always: ["src/**"] })
                      return "approved"
                    },
                  })
                })
                .pipe(Effect.asVoid)
            }),
        }).effect,
      )

      const pending = yield* settle("ask_tool", {}).pipe(Effect.forkChild)
      yield* Effect.yieldNow

      const requests = yield* permission.list()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        sessionID,
        action: "edit",
        resources: ["*"],
        save: ["src/**"],
        source: { type: "tool", messageID: assistantMessageID, callID: "call_ask_tool" },
      })

      yield* permission.reply({ requestID: requests[0].id, reply: "once" })
      expect((yield* Fiber.join(pending)).result).toEqual({ type: "text", value: "approved" })
      expect(yield* permission.list()).toHaveLength(0)
    }),
  )

  it.effect("重新整理确认复用原会话 QuestionV2，逐次批准且不产生永久权限", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("reorganize_confirm_tool")
      const plugins = yield* PluginV2.Service
      const fingerprint = "0123456789abcdef"
      yield* plugins.add(
        PluginV2.ID.make("reorganize-confirm"),
        define({
          id: "reorganize-confirm",
          effect: (ctx) =>
            ctx.tool
              .transform((editor) => {
                editor.add("reorganize_confirm_tool", {
                  description: "asks reorganize confirmation",
                  args: Schema.Struct({ fingerprint: Schema.String }),
                  execute: async (args, toolCtx) =>
                    String((await toolCtx.confirmReorganize?.({ fingerprint: args.fingerprint })) === true),
                })
              })
              .pipe(Effect.asVoid),
        }).effect,
      )

      const invoke = (decision: "approve" | "cancel" | "reject") =>
        Effect.gen(function* () {
          const pending = yield* settle("reorganize_confirm_tool", { fingerprint }).pipe(Effect.forkChild)
          yield* Effect.yieldNow
          const questions = yield* QuestionV2.Service
          const requests = yield* questions.list()
          expect(requests).toHaveLength(1)
          const request = requests[0]
          expect(request.sessionID).toBe(sessionID)
          expect(request.questions[0]).toMatchObject({
            header: "重新整理确认",
            custom: false,
          })
          expect(request.questions[0]?.question).toContain(fingerprint)
          expect(request.questions[0]?.question).toContain("一次后台整理和一次模型请求")
          expect(request.questions[0]?.options.map((option) => option.label)).toEqual(["确认重新整理", "取消"])
          if (decision === "reject") yield* questions.reject(request.id)
          if (decision !== "reject") {
            yield* questions.reply({
              requestID: request.id,
              answers: [[decision === "approve" ? "确认重新整理" : "取消"]],
            })
          }
          return yield* Fiber.join(pending)
        })

      expect((yield* invoke("approve")).result).toEqual({ type: "text", value: "true" })
      expect((yield* invoke("cancel")).result).toEqual({ type: "text", value: "false" })
      expect((yield* invoke("reject")).result).toEqual({ type: "text", value: "false" })
      expect((yield* settle("reorganize_confirm_tool", { fingerprint: "invalid" })).result).toEqual({
        type: "text",
        value: "false",
      })
      const questions = yield* QuestionV2.Service
      const permission = yield* PermissionV2.Service
      expect(yield* questions.list()).toEqual([])
      expect(yield* permission.list()).toEqual([])
    }),
  )

  it.effect("registers system context sources into the Location registry", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginV2.Service

      yield* plugins.add(
        PluginV2.ID.make("context-source"),
        define({
          id: "context-source",
          effect: (ctx) =>
            ctx.systemContext
              .register({
                key: "test/plugin-context",
                codec: Schema.String,
                load: () => Effect.succeed(Option.some("test-value")),
                baseline: (value) => `baseline:${value}`,
                update: (_previous, value) => `update:${value}`,
              })
              .pipe(Effect.asVoid),
        }).effect,
      )

      const registry = yield* SystemContextRegistry.Service
      const generation = yield* SystemContext.initialize(yield* registry.load())
      expect(generation.baseline).toContain("baseline:test-value")

      yield* plugins.add(
        PluginV2.ID.make("context-unavailable"),
        define({
          id: "context-unavailable",
          effect: (ctx) =>
            ctx.systemContext
              .register({
                key: "test/unavailable-context",
                codec: Schema.String,
                load: () => Effect.succeed(Option.none()),
                baseline: (value) => `baseline:${value}`,
                update: (_previous, value) => `update:${value}`,
              })
              .pipe(Effect.asVoid),
        }).effect,
      )

      // Option.none 映射 unavailable：初始化按 key 阻塞而非渲染残缺 baseline
      const blocked = yield* SystemContext.initialize(yield* registry.load()).pipe(Effect.flip)
      expect(blocked.keys.map(String)).toContain("test/unavailable-context")

      yield* plugins.remove(PluginV2.ID.make("context-unavailable"))
      const restored = yield* SystemContext.initialize(yield* registry.load())
      expect(restored.baseline).toContain("baseline:test-value")

      yield* plugins.remove(PluginV2.ID.make("context-source"))
      const emptied = yield* SystemContext.initialize(yield* registry.load())
      expect(emptied.baseline).not.toContain("baseline:test-value")
    }),
  )

  it.effect("bridges session.get to the session store", () =>
    Effect.gen(function* () {
      yield* insertSession(SessionV2.ID.make("ses_parent"))
      yield* insertSession(sessionID, SessionV2.ID.make("ses_parent"))
      const plugins = yield* PluginV2.Service
      const seen: Array<unknown> = []

      yield* plugins.add(
        PluginV2.ID.make("session-reader"),
        define({
          id: "session-reader",
          effect: (ctx) =>
            Effect.gen(function* () {
              seen.push(yield* Effect.promise(() => ctx.session.get(sessionID)))
              seen.push(yield* Effect.promise(() => ctx.session.get("ses_missing")))
            }),
        }).effect,
      )

      // get 回填规范 stored.location（任务 5.3：复测隔离核验据此定位原书）
      expect(seen).toEqual([
        { id: sessionID, parentID: "ses_parent", location: "/project", projectID: "global", purpose: undefined },
        undefined,
      ])
    }),
  )
})

describe("PluginHost tool permission gate", () => {
  it.effect("asks before executing a plugin tool when only wildcard allow exists", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools()
      const state = { runs: 0 }
      yield* registerGateTool(
        "gated-ask",
        "gated_ask_tool",
        async () => {
          state.runs++
          return "ok"
        },
        { description: "gated ask tool" },
      )

      const pending = yield* settle("gated_ask_tool", {}).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      const permission = yield* PermissionV2.Service
      const requests = yield* permission.list()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        action: "gated_ask_tool",
        resources: ["*"],
        save: ["*"],
        metadata: { toolId: "gated_ask_tool", title: "gated ask tool", source: "plugin" },
        source: { type: "tool", messageID: assistantMessageID, callID: "call_gated_ask_tool" },
      })
      expect(state.runs).toBe(0)

      yield* permission.reply({ requestID: requests[0].id, reply: "once" })
      expect((yield* Fiber.join(pending)).result).toEqual({ type: "text", value: "ok" })
      expect(state.runs).toBe(1)
    }),
  )

  it.effect("allows an exact plugin tool allow rule without prompting", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("gated_exact_tool")
      const state = { runs: 0 }
      yield* registerGateTool("gated-exact", "gated_exact_tool", async () => {
        state.runs++
        return "ok"
      })

      expect((yield* settle("gated_exact_tool", {})).result).toEqual({ type: "text", value: "ok" })
      expect(state.runs).toBe(1)
      expect(yield* (yield* PermissionV2.Service).list()).toEqual([])
    }),
  )

  it.effect("requests approval for an exact ask rule even with wildcard allow", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* setAgentRules([
        { action: "*", resource: "*", effect: "allow" },
        { action: "gated_exact_ask_tool", resource: "*", effect: "ask" },
      ])
      const state = { runs: 0 }
      yield* registerGateTool("gated-exact-ask", "gated_exact_ask_tool", async () => {
        state.runs++
        return "ok"
      })

      const pending = yield* settle("gated_exact_ask_tool", {}).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      const permission = yield* PermissionV2.Service
      const requests = yield* permission.list()
      expect(requests).toHaveLength(1)
      expect(state.runs).toBe(0)
      yield* permission.reply({ requestID: requests[0].id, reply: "once" })
      expect((yield* Fiber.join(pending)).result).toEqual({ type: "text", value: "ok" })
      expect(state.runs).toBe(1)
    }),
  )

  it.effect("does not execute a plugin tool when approval is declined", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools()
      const state = { runs: 0 }
      yield* registerGateTool("gated-decline", "gated_decline_tool", async () => {
        state.runs++
        return "ok"
      })

      const pending = yield* settle("gated_decline_tool", {}).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      const permission = yield* PermissionV2.Service
      const requests = yield* permission.list()
      expect(requests).toHaveLength(1)
      expect(state.runs).toBe(0)

      yield* permission.reply({ requestID: requests[0].id, reply: "reject" })
      const exit = yield* Fiber.await(pending)
      expect(exit._tag).toBe("Failure")
      expect(state.runs).toBe(0)
      expect(yield* permission.list()).toEqual([])
    }),
  )

  it.effect("does not execute a plugin tool blocked by an exact deny rule", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* setAgentRules([
        { action: "*", resource: "*", effect: "allow" },
        { action: "gated_deny_tool", resource: "*", effect: "deny" },
      ])
      const state = { runs: 0 }
      yield* registerGateTool("gated-deny", "gated_deny_tool", async () => {
        state.runs++
        return "ok"
      })

      expect((yield* settle("gated_deny_tool", {})).result).toEqual({
        type: "error",
        value: "权限规则拒绝执行插件工具 gated_deny_tool。请调整当前 agent 的精确权限或改用允许的工具。",
      })
      expect(state.runs).toBe(0)
    }),
  )

  it.effect("remembers always allow for a plugin tool", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools()
      const state = { runs: 0 }
      yield* registerGateTool("gated-always", "gated_always_tool", async () => {
        state.runs++
        return "ok"
      })

      const pending = yield* settle("gated_always_tool", {}).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      const permission = yield* PermissionV2.Service
      const requests = yield* permission.list()
      expect(requests).toHaveLength(1)
      yield* permission.reply({ requestID: requests[0].id, reply: "always" })
      expect((yield* Fiber.join(pending)).result).toEqual({ type: "text", value: "ok" })

      expect((yield* settle("gated_always_tool", {})).result).toEqual({ type: "text", value: "ok" })
      expect(state.runs).toBe(2)
      expect(yield* permission.list()).toEqual([])
    }),
  )

  it.effect("uses the explicit permission key override for plugin tools", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* setAgentRules([
        { action: "*", resource: "*", effect: "allow" },
        { action: "custom_plugin_permission", resource: "*", effect: "allow" },
      ])
      const state = { runs: 0 }
      yield* registerGateTool(
        "custom-permission",
        "custom_identity_tool",
        async () => {
          state.runs++
          return "ok"
        },
        { permission: "custom_plugin_permission" },
      )

      expect((yield* settle("custom_identity_tool", {})).result).toEqual({ type: "text", value: "ok" })
      expect(state.runs).toBe(1)
      expect(yield* (yield* PermissionV2.Service).list()).toEqual([])
    }),
  )

  it.effect("requires exact authorization for plugin-internal ask operations", () =>
    Effect.gen(function* () {
      yield* insertSession(sessionID)
      yield* allowPluginTools("inner_ask_tool")
      const state = { runs: 0 }
      yield* registerGateTool("inner-ask", "inner_ask_tool", async (toolCtx) => {
        await toolCtx.ask({
          permission: "arc_rebuild",
          patterns: ["replace_all"],
          always: ["replace_all"],
          metadata: { toolId: "inner_ask_tool", mode: "replace_all" },
        })
        state.runs++
        return "ok"
      })

      const pending = yield* settle("inner_ask_tool", {}).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      const permission = yield* PermissionV2.Service
      const requests = yield* permission.list()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        action: "arc_rebuild",
        resources: ["replace_all"],
        save: ["replace_all"],
        metadata: { toolId: "inner_ask_tool", mode: "replace_all" },
      })
      expect(state.runs).toBe(0)
      yield* permission.reply({ requestID: requests[0].id, reply: "once" })
      expect((yield* Fiber.join(pending)).result).toEqual({ type: "text", value: "ok" })
      expect(state.runs).toBe(1)
    }),
  )
})
