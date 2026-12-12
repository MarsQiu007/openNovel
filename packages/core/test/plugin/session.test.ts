import { describe, expect, test } from "bun:test"
import type { ToolDefinition } from "@opennovel-ai/llm"
import { AgentV2 } from "@opennovel-ai/core/agent"
import { Catalog } from "@opennovel-ai/core/catalog"
import { Location } from "@opennovel-ai/core/location"
import { ModelV2 } from "@opennovel-ai/core/model"
import { PluginSession } from "@opennovel-ai/core/plugin/session"
import { PluginV2 } from "@opennovel-ai/core/plugin"
import { RetestAuthorization } from "@opennovel-ai/core/plugin/retest-authorization"
import { SessionPurpose } from "@opennovel-ai/core/plugin/session-purpose"
import { ProjectV2 } from "@opennovel-ai/core/project"
import { ProviderV2 } from "@opennovel-ai/core/provider"
import { SessionExecution } from "@opennovel-ai/core/session/execution"
import { SessionInput } from "@opennovel-ai/core/session/input"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionSchema } from "@opennovel-ai/core/session/schema"
import { SessionV2 } from "@opennovel-ai/core/session"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { ToolRegistry } from "@opennovel-ai/core/tool/registry"
import type { BackgroundSessionInput } from "@opennovel-ai/plugin/v2/effect"
import { DateTime, Deferred, Effect, Exit, Layer, Scope, Stream } from "effect"

const dieUnused = () => Effect.die("测试桩未实现的成员")

const assistantMessage = (text: string) =>
  // 测试只需 finalText 能读到 type/content/text 形状，完整消息形状无需伪造
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 测试假体消息：完整 Schema 形状与被测逻辑无关
  ({ type: "assistant", content: [{ type: "text", id: "msg_text", text }] }) as unknown as SessionMessage.Message

// oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 测试假体消息：完整 Schema 形状与被测逻辑无关
const userMessage = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message

const fakeInfo = (id: string, parentID?: string) =>
  SessionSchema.Info.make({
    id: SessionSchema.ID.make(id),
    ...(parentID === undefined ? {} : { parentID: SessionSchema.ID.make(parentID) }),
    projectID: ProjectV2.ID.make("prj_test"),
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
    title: "fake",
    location: Location.Ref.make({ directory: AbsolutePath.make("/p") }),
  })

const fakeSessions = (overrides: Partial<SessionV2.Interface> = {}): SessionV2.Interface =>
  SessionV2.Service.of({
    list: dieUnused,
    create: dieUnused,
    children: dieUnused,
    synthetic: dieUnused,
    get: () => Effect.fail(new SessionV2.NotFoundError({ sessionID: SessionSchema.ID.make("ses_missing") })),
    messages: dieUnused,
    message: dieUnused,
    context: dieUnused,
    events: () => Stream.die("测试桩未实现的成员"),
    history: dieUnused,
    switchAgent: dieUnused,
    switchModel: dieUnused,
    prompt: dieUnused,
    shell: dieUnused,
    skill: dieUnused,
    compact: dieUnused,
    compactCancel: dieUnused,
    wait: dieUnused,
    command: dieUnused,
    update: (input) => Effect.succeed(fakeInfo(String(input.sessionID))),
    move: dieUnused,
    remove: dieUnused,
    todo: dieUnused,
    diff: dieUnused,
    active: Effect.succeed(new Set<SessionSchema.ID>()),
    resume: dieUnused,
    interrupt: dieUnused,
    revert: { stage: dieUnused, clear: dieUnused, commit: dieUnused },
    ...overrides,
  })

const fakeExecution = (overrides: Partial<SessionExecution.Interface> = {}) => {
  const interrupts: string[] = []
  const service = SessionExecution.Service.of({
    active: overrides.active ?? Effect.succeed(new Set<SessionSchema.ID>()),
    resume: overrides.resume ?? dieUnused,
    wake: dieUnused,
    interrupt: (sessionID) =>
      Effect.sync(() => {
        interrupts.push(sessionID)
      }),
    wait: overrides.wait ?? dieUnused,
  })
  return { service, interrupts }
}

// Location 预检段的替身：agent 恒存在，registry 物化出给定工具名集合；
// catalog 默认提供一个受支持的默认模型（aisdk/anthropic），供 organize 模型固定段解析；
// withoutDefault/available/默认模型形状可按用例编程。PluginV2 替身恒 die：用例未传
// requiredPlugins 时不该走到插件等待，走到即说明发车路径偏离预期。
const fakeWithinLocation = (
  toolNames: readonly string[],
  over: {
    defaultModel?: ModelV2.Info
    available?: readonly ModelV2.Info[]
    withoutDefault?: boolean
    knownModels?: readonly ModelV2.Info[]
    availableProviders?: readonly ProviderV2.ID[]
  } = {},
) => {
  const agents = AgentV2.Service.of({
    transform: dieUnused,
    reload: dieUnused,
    get: dieUnused,
    default: dieUnused,
    resolve: dieUnused,
    select: () =>
      Effect.succeed({ id: AgentV2.ID.make("build"), info: AgentV2.Info.empty(AgentV2.ID.make("build")) }),
    all: () => Effect.succeed([]),
  })
  const registry = ToolRegistry.Service.of({
    materialize: () =>
      Effect.succeed({
        definitions: toolNames.map((name) => ({ name, description: "", inputSchema: {} })) as ToolDefinition[],
        settle: dieUnused,
      }),
    register: dieUnused,
  })
  // 目录 stub 只消费 id/providerID 做解析比对，api 等字段用 empty 默认值即可
  // withoutDefault 只去掉目录默认模型，可用集保留默认模型实例——organize 模型解析
  // 段会随默认模型一并缺失（解析失败），而显式固定模型预检仍能在可用集内终检通过
  const defaultModel = over.withoutDefault
    ? undefined
    : (over.defaultModel ?? {
        ...ModelV2.Info.empty(ProviderV2.ID.make("test"), ModelV2.ID.make("test-model")),
        // api 必须满足 supported() 预检（aisdk 且 package 受支持），empty 默认 api 不满足
        api: { id: ModelV2.ID.make("test-model"), type: "aisdk" as const, package: "@ai-sdk/anthropic" as const },
      })
  const fallbackModel = defaultModel ?? {
    ...ModelV2.Info.empty(ProviderV2.ID.make("test"), ModelV2.ID.make("test-model")),
    api: { id: ModelV2.ID.make("test-model"), type: "aisdk" as const, package: "@ai-sdk/anthropic" as const },
  }
  const availableModels = over.available ?? [fallbackModel]
  const knownModels = over.knownModels ?? availableModels
  const availableProviders = over.availableProviders ?? []
  const catalog = Catalog.Service.of({
    transform: dieUnused,
    reload: dieUnused,
    provider: {
      get: dieUnused,
      all: dieUnused,
      available: () =>
        Effect.succeed(availableProviders.map((id) => ({ ...ProviderV2.Info.empty(id), id }))),
    },
    model: {
      get: (providerID, modelID) =>
        Effect.succeed(knownModels.find((model) => model.providerID === providerID && model.id === modelID)),
      all: dieUnused,
      available: () => Effect.succeed([...availableModels]),
      default: () => Effect.succeed(defaultModel),
      small: dieUnused,
    },
  })
  return <A>(
    ref: Location.Ref,
    precheck: Effect.Effect<A, Error, AgentV2.Service | ToolRegistry.Service | Catalog.Service | PluginV2.Service>,
  ): Effect.Effect<A, unknown> =>
    Effect.provide(
      precheck,
      Layer.mergeAll(
        Layer.succeed(AgentV2.Service, agents),
        Layer.succeed(ToolRegistry.Service, registry),
        Layer.succeed(Catalog.Service, catalog),
        Layer.succeed(PluginV2.Service, PluginV2.Service.of({ add: dieUnused, remove: dieUnused, wait: dieUnused })),
      ),
    )
}

const admittedFake = (input: Parameters<SessionV2.Interface["prompt"]>[0]) =>
  SessionInput.Admitted.make({
    admittedSeq: 0,
    id: input.id ?? SessionMessage.ID.create(),
    sessionID: input.sessionID,
    // Admitted 的 prompt 是 schema 侧形状（files 需 mime），桩只承载文本
    prompt: { text: input.prompt.text },
    delivery: "steer",
    timeCreated: DateTime.makeUnsafe(0),
  })

const organizeInput = (over: Partial<BackgroundSessionInput> = {}): BackgroundSessionInput => ({
  mode: "organize",
  agent: "build",
  prompt: "整理该问题",
  expectedTools: [],
  directory: "/tmp/organize",
  ...over,
})

const retestInput = (over: Partial<BackgroundSessionInput> = {}): BackgroundSessionInput => {
  // 授权须在注册表真实签发：startBackground 逐次消费校验（任务 5.2）
  const issued = RetestAuthorization.issue({
    sessionID: "ses_origin",
    caseDigest: "digest",
    runs: 3,
    model: { providerID: "test", modelID: "test-model" },
    expectedTools: ["bash"],
  })
  return {
    mode: "retest",
    agent: "build",
    prompt: "复测该问题",
    expectedTools: ["bash"],
    directory: "/tmp/retest",
    originSessionID: "ses_origin",
    model: { providerID: "test", modelID: "test-model" },
    authorization: { id: issued.id, caseDigest: issued.caseDigest },
    ...over,
  }
}

// 测试与生命周期 fiber 的确定性握手：fake 进入阶段时 succeed(entered)，测试 await 后再推进
const gate = Effect.gen(function* () {
  const entered = yield* Deferred.make<void>()
  const open = yield* Deferred.make<void>()
  return { entered, open }
})

/** 门控与断言必须在同一个 scoped effect 内完成：外层 scope 关闭会触发 finalizer 取消存活 handle */
const inside = <A>(body: Effect.Effect<A, unknown, Scope.Scope>) => Effect.runPromise(Effect.scoped(body))

describe("PluginSession 后台会话生命周期", () => {
  test("organize 携带非空工具集合在 create 前拒绝", async () => {
    const created: string[] = []
    const archived: string[] = []
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make({
            sessions: fakeSessions({
              create: (input) =>
                Effect.sync(() => {
                  created.push(input.id ?? "ses_unspecified")
                  return fakeInfo(input.id ?? "ses_unspecified")
                }),
              update: (input) =>
                Effect.sync(() => {
                  archived.push(String(input.sessionID))
                  return fakeInfo(String(input.sessionID))
                }),
            }),
            execution: fakeExecution().service,
            pluginID: "test-plugin",
            withinLocation: fakeWithinLocation(["bash"]),
          })
          return yield* Effect.promise(() => domain.startBackground(organizeInput({ expectedTools: ["bash"] })))
        }),
      ),
    ).rejects.toThrow("预期工具集合必须为空")
    expect(created).toEqual([])
    expect(archived).toEqual([])
  })

  test("retest 缺少宿主执行授权在 create 前拒绝", async () => {
    const created: string[] = []
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make({
            sessions: fakeSessions({
              create: (input) =>
                Effect.sync(() => {
                  created.push(input.id ?? "ses_unspecified")
                  return fakeInfo(input.id ?? "ses_unspecified")
                }),
            }),
            execution: fakeExecution().service,
            pluginID: "test-plugin",
            withinLocation: fakeWithinLocation(["bash"]),
          })
          const { authorization: _dropped, ...input } = retestInput()
          return yield* Effect.promise(() => domain.startBackground(input))
        }),
      ),
    ).rejects.toThrow("缺少宿主执行授权")
    expect(created).toEqual([])
  })

  test("retest 缺少发起确认的原会话在 create 前拒绝（任务 5.2）", async () => {
    const created: string[] = []
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make({
            sessions: fakeSessions({
              create: (input) =>
                Effect.sync(() => {
                  created.push(input.id ?? "ses_unspecified")
                  return fakeInfo(input.id ?? "ses_unspecified")
                }),
            }),
            execution: fakeExecution().service,
            pluginID: "test-plugin",
            withinLocation: fakeWithinLocation(["bash"]),
          })
          const { originSessionID: _dropped, ...input } = retestInput()
          return yield* Effect.promise(() => domain.startBackground(input))
        }),
      ),
    ).rejects.toThrow("缺少发起确认的原会话")
    expect(created).toEqual([])
  })

  test("retest 授权按运行次数消费：超次数后再发车拒绝且不 create（任务 5.2）", async () => {
    const created: string[] = []
    const issued = RetestAuthorization.issue({
      sessionID: "ses_origin",
      caseDigest: "digest",
      runs: 1,
      model: { providerID: "test", modelID: "test-model" },
      expectedTools: ["bash"],
    })
    const makeDomain = () =>
      Effect.gen(function* () {
        return yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                created.push(input.id ?? "ses_unspecified")
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("复测完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation(["bash"]),
        })
      })
    await inside(
      Effect.gen(function* () {
        const domain = yield* makeDomain()
        const handle = yield* Effect.promise(() => domain.startBackground(retestInput({ authorization: { id: issued.id, caseDigest: issued.caseDigest } })))
        yield* Effect.promise(() => handle.done)
      }),
    )
    expect(created).toHaveLength(1)
    // 次数已用尽：同授权再次发车在 create 前拒绝
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* makeDomain()
          return yield* Effect.promise(() => domain.startBackground(retestInput({ authorization: { id: issued.id, caseDigest: issued.caseDigest } })))
        }),
      ),
    ).rejects.toThrow("exhausted")
    expect(created).toHaveLength(1)
  })

  test("retest 授权跨插件复用被拒绝（任务 5.2）", async () => {
    const issued = RetestAuthorization.issue({
      sessionID: "ses_origin",
      caseDigest: "digest",
      runs: 2,
      model: { providerID: "test", modelID: "test-model" },
      expectedTools: ["bash"],
    })
    const makeDomain = (pluginID: string) =>
      Effect.gen(function* () {
        return yield* PluginSession.make({
          sessions: fakeSessions({
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("复测完成")]),
          }),
          execution: fakeExecution().service,
          pluginID,
          withinLocation: fakeWithinLocation(["bash"]),
        })
      })
    // 绑定方首次消费成功
    await inside(
      Effect.gen(function* () {
        const domain = yield* makeDomain("test-plugin")
        const handle = yield* Effect.promise(() => domain.startBackground(retestInput({ authorization: { id: issued.id, caseDigest: issued.caseDigest } })))
        yield* Effect.promise(() => handle.done)
      }),
    )
    // 另一插件复用同一授权（剩余次数仍在）被拒绝
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const other = yield* makeDomain("other-plugin")
          return yield* Effect.promise(() => other.startBackground(retestInput({ authorization: { id: issued.id, caseDigest: issued.caseDigest } })))
        }),
      ),
    ).rejects.toThrow("plugin-mismatch")
  })

  test("位置来源必须二选一：parentID 与 directory 同时给或都不给都拒绝", async () => {
    const domainInput = {
      sessions: fakeSessions(),
      execution: fakeExecution().service,
      pluginID: "test-plugin",
      withinLocation: fakeWithinLocation([]),
    }
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make(domainInput)
          return yield* Effect.promise(() => domain.startBackground(organizeInput({ parentID: "ses_parent" })))
        }),
      ),
    ).rejects.toThrow("二选一")
    // oxlint-disable-next-line typescript-eslint/await-thenable -- bun:test 的 expect().rejects.toThrow 返回 Promise，类型感知误判
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make(domainInput)
          const { directory: _dropped, ...input } = organizeInput()
          return yield* Effect.promise(() => domain.startBackground(input))
        }),
      ),
    ).rejects.toThrow("二选一")
  })

  test("organize 预期空工具但实际物化非空则预检拒绝且不 admission", async () => {
    const admissions: string[] = []
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            prompt: (input) =>
              Effect.sync(() => {
                admissions.push(input.sessionID)
                return admittedFake(input)
              }),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          // 目标 Location 实际物化出 bash，与 organize 的空预期不一致
          withinLocation: fakeWithinLocation(["bash"]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    if (result.status !== "failure") throw new Error("应为 failure 结果")
    expect(result.reason).toContain("工具集合不匹配")
    expect(admissions).toEqual([])
  })

  test("无已配置模型：organize 在 create 前失败关闭，不隐式改用其他模型", async () => {
    const created: string[] = []
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                created.push(input.id ?? "ses_unspecified")
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([], { withoutDefault: true }),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    if (result.status !== "failure") throw new Error("应为 failure 结果")
    expect(result.reason).toContain("无已配置模型")
    expect(result.failureKind).toBe("model_unavailable")
    expect(created).toEqual([])
  })

  test("organize 指定模型不在可用集：发车前失败关闭，不静默回退", async () => {
    const created: string[] = []
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                created.push(input.id ?? "ses_unspecified")
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          // 可用集只有 test/test-model，指定 other/other-model 精确匹配失败
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() =>
          domain.startBackground(organizeInput({ model: { providerID: "other", modelID: "other-model" } })),
        )
        return yield* Effect.promise(() => handle.done)
      }),
    )
    if (result.status !== "failure") throw new Error("应为 failure 结果")
    expect(result.reason).toContain("发车前模型解析与固定值不一致")
    expect(result.failureKind).toBe("model_unavailable")
    expect(created).toEqual([])
  })

  test("organize 模型存在但提供方缺少本地凭证：归类为 auth 且在 create 前拒绝", async () => {
    const created: string[] = []
    const explicit = {
      ...ModelV2.Info.empty(ProviderV2.ID.make("noauth"), ModelV2.ID.make("noauth-model")),
      api: { id: ModelV2.ID.make("noauth-model"), type: "aisdk" as const, package: "@ai-sdk/anthropic" as const },
    }
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                created.push(input.id ?? "ses_unspecified")
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([], { knownModels: [explicit], availableProviders: [] }),
        })
        const handle = yield* Effect.promise(() =>
          domain.startBackground(organizeInput({ model: { providerID: "noauth", modelID: "noauth-model" } })),
        )
        return yield* Effect.promise(() => handle.done)
      }),
    )
    if (result.status !== "failure") throw new Error("应为 failure 结果")
    expect(result.failureKind).toBe("auth")
    expect(created).toEqual([])
  })

  test("organize 未指定模型时以解析出的固定模型 create（agent 无提示取目录默认）", async () => {
    const createdInputs: Array<Parameters<SessionV2.Interface["create"]>[0]> = []
    await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                createdInputs.push(input)
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("整理完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    expect(createdInputs).toHaveLength(1)
    const model = createdInputs[0]?.model
    expect(model && String(model.providerID)).toBe("test")
    expect(model && String(model.id)).toBe("test-model")
  })

  test("organize 发车前解析并固定模型：解析出的固定值随 create 传入（directory 来源）", async () => {
    const createdInputs: Array<Parameters<SessionV2.Interface["create"]>[0]> = []
    await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                createdInputs.push(input)
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("整理完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        // producer 侧解析失败已下沉：organize 不带 model 入参时由 host 在目录作用域解析固定
        const handle = yield* Effect.promise(() => domain.startBackground({ ...organizeInput(), model: undefined }))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    expect(createdInputs).toHaveLength(1)
    const model = createdInputs[0]?.model
    expect(model && String(model.providerID)).toBe("test")
    expect(model && String(model.id)).toBe("test-model")
  })

  test("organize 模型解析只依赖目录：即使目录默认模型不可用，显式固定模型的 organize 仍发车", async () => {
    const createdInputs: Array<Parameters<SessionV2.Interface["create"]>[0]> = []
    await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                createdInputs.push(input)
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("整理完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          // 目录默认模型缺失（withoutDefault），但 organize 显式固定模型在可用集内
          withinLocation: fakeWithinLocation([], { withoutDefault: true }),
        })
        const handle = yield* Effect.promise(() =>
          domain.startBackground(organizeInput({ model: { providerID: "test", modelID: "test-model" } })),
        )
        const result = yield* Effect.promise(() => handle.done)
        expect(result).toEqual({ status: "success", text: "整理完成" })
      }),
    )
    expect(createdInputs).toHaveLength(1)
  })

  test("retest 仍被授权约束：无授权时 organize 之外的 retest 在 create 前拒绝", async () => {
    const created: string[] = []
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make({
            sessions: fakeSessions({
              create: (input) =>
                Effect.sync(() => {
                  created.push(input.id ?? "ses_unspecified")
                  return fakeInfo(input.id ?? "ses_unspecified")
                }),
            }),
            execution: fakeExecution().service,
            pluginID: "test-plugin",
            withinLocation: fakeWithinLocation([]),
          })
          const { authorization: _dropped, ...input } = retestInput()
          return yield* Effect.promise(() => domain.startBackground(input))
        }),
      ),
    ).rejects.toThrow("缺少宿主执行授权")
    expect(created).toEqual([])
  })

  test("等待父会话落定期间取消则不再 create", async () => {
    const created: string[] = []
    const archived: string[] = []
    const createdInputs: Array<Parameters<SessionV2.Interface["create"]>[0]> = []
    const { service, interrupts } = fakeExecution()
    const outcome = await inside(
      Effect.gen(function* () {
        const g = yield* gate
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            wait: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(g.entered, undefined)
                yield* Deferred.await(g.open)
              }),
            create: (input) =>
              Effect.sync(() => {
                createdInputs.push(input)
                created.push(input.id ?? "ses_unspecified")
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
            update: (input) =>
              Effect.sync(() => {
                archived.push(String(input.sessionID))
                return fakeInfo(String(input.sessionID))
              }),
          }),
          execution: service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() =>
          domain.startBackground({
            mode: "organize",
            agent: "build",
            prompt: "整理该问题",
            expectedTools: [],
            parentID: "ses_parent",
          }),
        )
        yield* Deferred.await(g.entered)
        yield* Effect.promise(() => handle.cancel())
        return { result: yield* Effect.promise(() => handle.done), handleID: handle.id }
      }),
    )
    expect(outcome.result).toEqual({ status: "cancelled" })
    expect(created).toEqual([])
    expect(createdInputs).toEqual([])
    expect(archived).toEqual([])
    expect(interrupts).toContain(outcome.handleID)
  })

  test("父会话路径经 create 传 parentID 且不带显式 Location，归因继承原 Location", async () => {
    const createdInputs: Array<Parameters<SessionV2.Interface["create"]>[0]> = []
    await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            // 目标 Location 规范 ref 取自父会话持久化行：提供 get 返回父会话信息
            get: (id) => Effect.succeed(fakeInfo(String(id))),
            create: (input) =>
              Effect.sync(() => {
                createdInputs.push(input)
                return fakeInfo(input.id ?? "ses_unspecified")
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("继承路径完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() =>
          domain.startBackground({
            mode: "organize",
            agent: "build",
            prompt: "整理该问题",
            expectedTools: [],
            parentID: "ses_parent",
          }),
        )
        return yield* Effect.promise(() => handle.done)
      }),
    )
    expect(createdInputs).toHaveLength(1)
    expect(String(createdInputs[0]?.parentID)).toBe("ses_parent")
    expect(createdInputs[0]?.location).toBeUndefined()
  })

  test("已 admission 未 resume 的窗口内取消则不再发车", async () => {
    const attempts: string[] = []
    const resumes: string[] = []
    const { service, interrupts } = fakeExecution()
    const outcome = await inside(
      Effect.gen(function* () {
        const g = yield* gate
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            prompt: (input) =>
              Effect.gen(function* () {
                attempts.push(input.sessionID)
                yield* Deferred.succeed(g.entered, undefined)
                yield* Deferred.await(g.open)
                return admittedFake(input)
              }),
            resume: (sessionID) =>
              Effect.sync(() => {
                resumes.push(sessionID)
              }),
          }),
          execution: service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation(["bash"]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(retestInput()))
        yield* Deferred.await(g.entered)
        yield* Effect.promise(() => handle.cancel())
        return yield* Effect.promise(() => handle.done)
      }),
    )
    expect(outcome).toEqual({ status: "cancelled" })
    expect(attempts).toHaveLength(1)
    expect(resumes).toEqual([])
    expect(interrupts.length).toBeGreaterThan(0)
  })

  test("执行中取消触发真实 interrupt 并落 cancelled", async () => {
    // gate 在测试作用域构造（Deferred 与 runtime 无关），fake resume 才能引用同一个 gate
    const g = {
      entered: Effect.runSync(Deferred.make<void>()),
      open: Effect.runSync(Deferred.make<void>()),
    }
    const resumes: string[] = []
    const archived: string[] = []
    const { service, interrupts } = fakeExecution()
    const outcome = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            update: (input) =>
              Effect.sync(() => {
                archived.push(String(input.sessionID))
                return fakeInfo(String(input.sessionID))
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: (sessionID) =>
              Effect.gen(function* () {
                resumes.push(sessionID)
                yield* Deferred.succeed(g.entered, undefined)
                yield* Deferred.await(g.open)
              }),
          }),
          execution: service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        yield* Deferred.await(g.entered)
        yield* Effect.promise(() => handle.cancel())
        return { result: yield* Effect.promise(() => handle.done), handleID: handle.id }
      }),
    )
    expect(outcome.result).toEqual({ status: "cancelled" })
    expect(resumes).toHaveLength(1)
    expect(interrupts.filter((id) => id === outcome.handleID).length).toBeGreaterThan(0)
    expect(archived).toEqual([outcome.handleID])
  })

  test("settled 观察点：pending wake 重新活动则继续等待下一边界", async () => {
    const active = new Set<SessionSchema.ID>()
    const child = SessionSchema.ID.make("ses_child")
    const outcome = await inside(
      Effect.gen(function* () {
        const gates = [yield* gate, yield* gate]
        let calls = 0
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            wait: () => {
              const index = Math.min(calls++, gates.length - 1)
              return Effect.gen(function* () {
                yield* Deferred.succeed(gates[index].entered, undefined)
                yield* Deferred.await(gates[index].open)
              })
            },
          }),
          execution: fakeExecution({ active: Effect.sync(() => new Set(active)) }).service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const settledPromise = domain.settled(child)
        // 第一次观察点：会话仍活动（模拟 pending wake 重启执行）→ 必须继续等待
        yield* Deferred.await(gates[0].entered)
        active.add(child)
        yield* Deferred.succeed(gates[0].open, undefined)
        // 循环确实进入第二次等待；放行后观察点不再活动 → 落定
        yield* Deferred.await(gates[1].entered)
        active.delete(child)
        yield* Deferred.succeed(gates[1].open, undefined)
        return yield* Effect.promise(() => settledPromise)
      }),
    )
    expect(outcome).toBeUndefined()
  })

  test("真实执行错误不被 wait 吞掉：resume 失败落为 failure 并 interrupt 残余", async () => {
    const { service, interrupts } = fakeExecution()
    const archived: string[] = []
    const outcome = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            update: (input) =>
              Effect.sync(() => {
                archived.push(String(input.sessionID))
                return fakeInfo(String(input.sessionID))
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: (sessionID) => Effect.fail(new SessionV2.NotFoundError({ sessionID })),
            wait: () => Effect.void,
          }),
          execution: service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return { result: yield* Effect.promise(() => handle.done), handleID: handle.id }
      }),
    )
    if (outcome.result.status !== "failure") throw new Error("应为 failure 结果")
    expect(outcome.result.reason).toContain("后台会话执行失败")
    expect(interrupts).toContain(outcome.handleID)
    expect(archived).toEqual([outcome.handleID])
  })

  test("成功路径携带最终 assistant 文本并 interrupt 剩余活动", async () => {
    const { service, interrupts } = fakeExecution()
    const archived: Array<{ id: string; timestamp: number | null | undefined }> = []
    const outcome = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified", input.parentID?.toString())),
            get: (sessionID) => Effect.succeed(fakeInfo(String(sessionID))),
            update: (input) =>
              Effect.sync(() => {
                archived.push({ id: String(input.sessionID), timestamp: input.archived })
                return fakeInfo(String(input.sessionID))
              }),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("最终结论：工具描述有歧义")]),
          }),
          execution: service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() =>
          domain.startBackground({
            mode: "organize",
            agent: "build",
            prompt: "整理该问题",
            expectedTools: [],
            parentID: "ses_parent",
          }),
        )
        return { result: yield* Effect.promise(() => handle.done), handleID: handle.id }
      }),
    )
    expect(outcome.result).toEqual({ status: "success", text: "最终结论：工具描述有歧义" })
    expect(interrupts).toContain(outcome.handleID)
    expect(archived).toEqual([{ id: outcome.handleID, timestamp: expect.any(Number) }])
    expect(archived.some((entry) => entry.id === "ses_parent")).toBe(false)
  })

  test("归档失败只告警，不覆盖成功结果", async () => {
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            update: () => Effect.die(new Error("archive failed")),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    expect(result).toEqual({ status: "success", text: "完成" })
  })

  test("归档失败不覆盖原执行失败原因", async () => {
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            update: () => Effect.die(new Error("archive failed")),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.die(new Error("execution failed")),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    if (result.status !== "failure") throw new Error("应为 failure 结果")
    expect(result.reason).toContain("execution failed")
    expect(result.reason).not.toContain("archive failed")
  })

  test("无 assistant 文本则失败", async () => {
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([userMessage("整理")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        return yield* Effect.promise(() => handle.done)
      }),
    )
    if (result.status !== "failure") throw new Error("应为 failure 结果")
    expect(result.reason).toContain("assistant")
  })

  test("get 回填 purpose，不存在的 Session 返回 undefined", async () => {
    SessionPurpose.register("ses_registered", "tool-insight")
    const outcome = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            get: (sessionID) =>
              sessionID === "ses_registered"
                ? Effect.succeed(fakeInfo("ses_registered"))
                : Effect.fail(new SessionV2.NotFoundError({ sessionID })),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const registered = yield* Effect.promise(() => domain.get("ses_registered"))
        const missing = yield* Effect.promise(() => domain.get("ses_missing"))
        return { registered, missing }
      }),
    )
    expect(outcome.registered).toMatchObject({ id: "ses_registered", purpose: "tool-insight" })
    expect(outcome.missing).toBeUndefined()
  })

  test("retest 隔离目录登记 purpose，get 回填持久 projectID；授权失败仍不创建", async () => {
    const directory = `/tmp/opennovel-retest-purpose-${Date.now()}`
    const created: string[] = []
    const outcome = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) =>
              Effect.sync(() => {
                created.push(input.id ?? "ses_purpose")
                return fakeInfo(input.id ?? "ses_purpose")
              }),
            get: (sessionID) => Effect.succeed(fakeInfo(String(sessionID))),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("复测完成")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation(["bash"]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(retestInput({ directory })))
        yield* Effect.promise(() => handle.done)
        const createdID = created[0]!
        const persisted = yield* Effect.promise(() => domain.get(createdID))
        return { persisted }
      }),
    )
    expect(SessionPurpose.lookupLocation(directory)).toBe("tool-insight")
    expect(outcome.persisted).toMatchObject({ projectID: "prj_test", purpose: "tool-insight" })

    const before = SessionPurpose.lookup("ses_missing_directory")
    await expect(
      inside(
        Effect.gen(function* () {
          const domain = yield* PluginSession.make({
            sessions: fakeSessions(),
            execution: fakeExecution().service,
            pluginID: "test-plugin",
            withinLocation: fakeWithinLocation(["bash"]),
          })
          return yield* Effect.promise(() => domain.startBackground(retestInput({ directory: undefined })))
        }),
      ),
    ).rejects.toThrow("二选一")
    expect(SessionPurpose.lookup("ses_missing_directory")).toBe(before)
  })
  test("完成后的重复取消幂等：done 保持既有结果", async () => {
    const result = await inside(
      Effect.gen(function* () {
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () => Effect.void,
            wait: () => Effect.void,
            messages: () => Effect.succeed([assistantMessage("done")]),
          }),
          execution: fakeExecution().service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        })
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        const done = yield* Effect.promise(() => handle.done)
        yield* Effect.promise(() => handle.cancel())
        yield* Effect.promise(() => handle.cancel())
        const doneAgain = yield* Effect.promise(() => handle.done)
        return { done, doneAgain }
      }),
    )
    expect(result.done).toEqual({ status: "success", text: "done" })
    expect(result.doneAgain).toEqual(result.done)
  })

  test("scope 关闭经 finalizer 对存活 handle 执行真实 cancel（任务 2.3）", async () => {
    const { service, interrupts } = fakeExecution()
    const outcome = await inside(
      Effect.gen(function* () {
        const g = yield* gate
        // 手动 scope 持有 domain：显式 close 模拟插件卸载/关开关
        const scope = yield* Scope.make()
        const domain = yield* PluginSession.make({
          sessions: fakeSessions({
            create: (input) => Effect.sync(() => fakeInfo(input.id ?? "ses_unspecified")),
            prompt: (input) => Effect.sync(() => admittedFake(input)),
            resume: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(g.entered, undefined)
                yield* Deferred.await(g.open)
              }),
          }),
          execution: service,
          pluginID: "test-plugin",
          withinLocation: fakeWithinLocation([]),
        }).pipe(Effect.provideService(Scope.Scope, scope))
        const handle = yield* Effect.promise(() => domain.startBackground(organizeInput()))
        yield* Deferred.await(g.entered)
        yield* Scope.close(scope, Exit.void)
        return { result: yield* Effect.promise(() => handle.done), handleID: handle.id }
      }),
    )
    expect(outcome.result).toEqual({ status: "cancelled" })
    expect(interrupts).toContain(outcome.handleID)
  })

  test("purpose 注册表 tombstone 保留到进程退出", () => {
    SessionPurpose.register("ses_tombstone", "tool-insight")
    expect(SessionPurpose.lookup("ses_tombstone")).toBe("tool-insight")
    expect(SessionPurpose.lookup("ses_never_registered")).toBeUndefined()
  })
})
