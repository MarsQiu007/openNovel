import { Schema } from "effect"
import { describe, expect } from "bun:test"
import { Effect, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { LLM, Message } from "@opennovel-ai/llm"
import { Catalog } from "@opennovel-ai/core/catalog"
import { Config } from "@opennovel-ai/core/config"
import { ConfigCompaction } from "@opennovel-ai/core/config/compaction"
import { ConfigProviderPlugin } from "@opennovel-ai/core/config/plugin/provider"
import { Credential } from "@opennovel-ai/core/credential"
import { EventV2 } from "@opennovel-ai/core/event"
import { Integration } from "@opennovel-ai/core/integration"
import { ModelV2 } from "@opennovel-ai/core/model"
import { PluginV2 } from "@opennovel-ai/core/plugin"
import { PluginHost } from "@opennovel-ai/core/plugin/host"
import { ClaudeContextCapsPlugin } from "@opennovel-ai/core/plugin/provider/claude-context-caps"
import { OpenAIContextCapsPlugin } from "@opennovel-ai/core/plugin/provider/openai-context-caps"
import { ProviderV2 } from "@opennovel-ai/core/provider"
import { SessionCompaction } from "@opennovel-ai/core/session/compaction"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionSchema } from "@opennovel-ai/core/session/schema"
import { SessionWatermark } from "@opennovel-ai/core/session/watermark"
import { SessionRunnerModel } from "@opennovel-ai/core/session/runner/model"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const openai = Integration.ID.make("openai")
const gptFamily = "gpt"

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected value")
  return value
}

const seed = (
  provider: string,
  id: string,
  options: {
    readonly family?: string
    readonly apiID?: string
    readonly limit?: ModelV2.Info["limit"]
    readonly cost?: ModelV2.MutableInfo["cost"]
  },
) =>
  Effect.gen(function* () {
    const catalog = yield* Catalog.Service
    yield* catalog.transform((draft) => {
      draft.model.update(ProviderV2.ID.make(provider), ModelV2.ID.make(id), (model) => {
        if (options.family !== undefined) model.family = ModelV2.Family.make(options.family)
        if (options.apiID !== undefined) model.api.id = ModelV2.ID.make(options.apiID)
        if (options.limit !== undefined) model.limit = options.limit
        if (options.cost !== undefined) model.cost = options.cost
      })
    })
  })

const addClaude = Effect.fn(function* () {
  const host = yield* PluginHost.make(yield* PluginV2.Service)
  yield* ClaudeContextCapsPlugin.effect(host)
})

const addOpenAI = Effect.fn(function* () {
  const host = yield* PluginHost.make(yield* PluginV2.Service)
  yield* OpenAIContextCapsPlugin.effect(host)
})

const limit = (provider: string, id: string) =>
  Effect.gen(function* () {
    const catalog = yield* Catalog.Service
    return required(yield* catalog.model.get(ProviderV2.ID.make(provider), ModelV2.ID.make(id))).limit
  })

const cost = (input: number, output: number, tier?: number, tierInput = input) => [
  { input, output, cache: { read: 0, write: 0 } },
  ...(tier === undefined
    ? []
    : [{ input: tierInput, output, cache: { read: 0, write: 0 }, tier: { type: "context" as const, size: tier } }]),
]

describe("Context window caps", () => {
  it.effect("caps large Claude windows across providers and leaves small or already capped models alone", () =>
    Effect.gen(function* () {
      yield* seed("anthropic", "claude-opus", {
        family: "claude",
        limit: { context: 1_000_000, output: 64_000 },
      })
      yield* seed("openrouter", "claude-sonnet", {
        family: "claude",
        limit: { context: 1_000_000, output: 64_000 },
      })
      yield* seed("anthropic", "claude-haiku", {
        family: "claude",
        limit: { context: 200_000, output: 64_000 },
      })
      yield* seed("anthropic", "claude-small-input", {
        family: "claude",
        limit: { context: 1_000_000, input: 400_000, output: 64_000 },
      })
      yield* seed("anthropic", "claude-input-above-context", {
        family: "claude",
        limit: { context: 400_000, input: 500_000, output: 64_000 },
      })
      yield* seed("anthropic", "claude-low-input", {
        family: "claude",
        limit: { context: 500_000, input: 100_000, output: 128_000 },
      })
      yield* seed("google", "gemini", {
        family: "gemini",
        limit: { context: 1_000_000, output: 64_000 },
      })

      yield* addClaude()

      expect(yield* limit("anthropic", "claude-opus")).toEqual({ context: 432_000, output: 64_000 })
      expect(yield* limit("openrouter", "claude-sonnet")).toEqual({ context: 432_000, output: 64_000 })
      expect(yield* limit("anthropic", "claude-haiku")).toEqual({ context: 200_000, output: 64_000 })
      expect(yield* limit("anthropic", "claude-small-input")).toEqual({
        context: 432_000,
        input: 400_000,
        output: 64_000,
      })
      expect(yield* limit("anthropic", "claude-low-input")).toEqual({
        context: 228_000,
        input: 100_000,
        output: 128_000,
      })
      expect(yield* limit("anthropic", "claude-input-above-context")).toEqual({
        context: 400_000,
        input: 500_000,
        output: 64_000,
      })
      expect(yield* limit("google", "gemini")).toEqual({ context: 1_000_000, output: 64_000 })
    }),
  )

  it.effect("keeps the trigger line at or below limit.input when Claude declares a smaller input window", () =>
    Effect.gen(function* () {
      yield* seed("anthropic", "claude-small-input", {
        family: "claude",
        limit: { context: 1_000_000, input: 400_000, output: 64_000 },
      })
      yield* addClaude()

      const capped = yield* limit("anthropic", "claude-small-input")
      const watermark = SessionWatermark.compute({
        entries: [],
        agent: "director",
        model: ModelV2.Ref.parse("anthropic/claude-small-input"),
        window: capped.context,
        output: capped.output,
        buffer: 20_000,
      })
      expect(watermark.window).toBe(432_000)
      expect(watermark.trigger?.tokens).toBe(368_000)
      expect(required(watermark.trigger).tokens).toBeLessThanOrEqual(required(capped.input))
    }),
  )

  it.effect("is idempotent when the Claude transform runs twice", () =>
    Effect.gen(function* () {
      yield* seed("anthropic", "claude-opus", {
        family: "claude",
        limit: { context: 1_000_000, input: 1_000_000, output: 64_000 },
      })
      yield* seed("anthropic", "claude-small-input", {
        family: "claude",
        limit: { context: 1_000_000, input: 400_000, output: 64_000 },
      })
      yield* addClaude()
      yield* addClaude()

      expect((yield* limit("anthropic", "claude-opus")).context).toBe(432_000)
      expect(yield* limit("anthropic", "claude-small-input")).toEqual({
        context: 432_000,
        input: 400_000,
        output: 64_000,
      })
    }),
  )

  it.effect("lets an explicit model config override the Claude cap", () =>
    Effect.gen(function* () {
      yield* seed("anthropic", "claude-opus", {
        family: "claude",
        limit: { context: 1_000_000, output: 64_000 },
      })
      yield* addClaude()
      const plugin = yield* PluginV2.Service
      const host = yield* PluginHost.make(plugin)
      const config = Config.Service.of({
        entries: () =>
          Effect.succeed([
            new Config.Document({
              type: "document",
              info: Schema.decodeUnknownSync(Config.Info)({
                providers: {
                  anthropic: { models: { "claude-opus": { limit: { context: 1_000_000, output: 64_000 } } } },
                },
              }),
            }),
          ]),
      })
      yield* ConfigProviderPlugin.Plugin.effect(host).pipe(Effect.provideService(Config.Service, config))

      expect((yield* limit("anthropic", "claude-opus")).context).toBe(1_000_000)
    }),
  )

  it.effect("applies official OpenAI caps to an OAuth-connected official provider only", () =>
    Effect.gen(function* () {
      const credentials = yield* Credential.Service
      yield* credentials.create({
        integrationID: openai,
        value: Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("chatgpt-browser"),
          refresh: "r",
          access: "a",
          expires: 0,
        }),
      })
      yield* seed("openai", "gpt-6.1-sol", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* seed("openai", "gpt-6.2-astra", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* seed("openai", "gpt-5.5", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* seed("openrouter", "openai/gpt-6.2-sol", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })

      yield* addOpenAI()

      expect(yield* limit("openai", "gpt-6.1-sol")).toEqual({
        context: 628_000,
        input: 500_000,
        output: 128_000,
      })
      expect(yield* limit("openai", "gpt-6.2-astra")).toEqual({
        context: 400_000,
        input: 272_000,
        output: 128_000,
      })
      expect(yield* limit("openai", "gpt-5.5")).toEqual({
        context: 400_000,
        input: 272_000,
        output: 128_000,
      })
      expect(yield* limit("openrouter", "openai/gpt-6.2-sol")).toEqual({
        context: 1_050_000,
        input: 922_000,
        output: 128_000,
      })
    }),
  )

  it.effect("caps official Sol/Terra by api.id without login and applies GPT price tiers across providers", () =>
    Effect.gen(function* () {
      yield* seed("openai", "gpt-6.1-sol", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* seed("openai", "gpt-4.1", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* seed("openrouter", "openai/gpt-6.2-sol", {
        apiID: "gpt-6.2-sol",
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
        cost: [
          cost(2, 10)[0],
          { input: 6, output: 10, cache: { read: 0, write: 0 }, tier: { type: "context", size: 500_000 } },
          { input: 4, output: 10, cache: { read: 0, write: 0 }, tier: { type: "context", size: 272_000 } },
          { input: 1, output: 10, cache: { read: 0, write: 0 }, tier: { type: "context", size: 128_000 } },
        ],
      })
      yield* seed("openrouter", "gpt-6.2-sol-fast", {
        apiID: "gpt-6.2-sol",
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
        cost: [
          cost(2, 10)[0],
          { input: 6, output: 10, cache: { read: 0, write: 0 }, tier: { type: "context", size: 500_000 } },
        ],
      })
      yield* seed("openai", "gpt-4.1-no-tier", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* addOpenAI()

      expect(yield* limit("openai", "gpt-6.1-sol")).toEqual({
        context: 628_000,
        input: 500_000,
        output: 128_000,
      })
      expect(yield* limit("openai", "gpt-4.1")).toEqual({
        context: 1_050_000,
        input: 922_000,
        output: 128_000,
      })
      expect((yield* limit("openrouter", "openai/gpt-6.2-sol")).input).toBe(272_000)
      expect((yield* limit("openrouter", "gpt-6.2-sol-fast")).input).toBe(500_000)
      expect(yield* limit("openai", "gpt-4.1-no-tier")).toEqual({
        context: 1_050_000,
        input: 922_000,
        output: 128_000,
      })
      const uncapped = yield* limit("openai", "gpt-4.1")
      const watermark = SessionWatermark.compute({
        entries: [],
        agent: "director",
        model: ModelV2.Ref.parse("openai/gpt-4.1"),
        window: uncapped.context,
        output: uncapped.output,
        buffer: 20_000,
      })
      expect(watermark.window).toBe(1_050_000)
      expect(watermark.trigger?.tokens).toBe(922_000)
    }),
  )

  it.effect("refreshes the OpenAI cap after OAuth login and logout connection updates", () =>
    Effect.gen(function* () {
      yield* seed("openai", "gpt-6.2-mini", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* addOpenAI()
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(922_000)

      const credentials = yield* Credential.Service
      const stored = yield* credentials.create({
        integrationID: openai,
        value: Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("chatgpt-headless"),
          refresh: "r",
          access: "a",
          expires: 0,
        }),
      })
      const events = yield* EventV2.Service
      yield* events.publish(Integration.Event.ConnectionUpdated, { integrationID: openai })
      yield* Effect.yieldNow
      yield* TestClock.adjust("50 millis")
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(500_000)

      yield* credentials.remove(stored.id)
      yield* events.publish(Integration.Event.ConnectionUpdated, { integrationID: openai })
      yield* Effect.yieldNow
      yield* TestClock.adjust("50 millis")
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(922_000)

      yield* credentials.create({
        integrationID: openai,
        value: Credential.Key.make({ type: "key", key: "api-key" }),
      })
      yield* events.publish(Integration.Event.ConnectionUpdated, { integrationID: openai })
      yield* Effect.yieldNow
      yield* TestClock.adjust("50 millis")
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(922_000)
    }),
  )

  it.effect("capped windows feed the hydrated model, watermark, and compaction threshold", () =>
    Effect.gen(function* () {
      yield* seed("anthropic", "claude-opus", {
        family: "claude",
        limit: { context: 1_000_000, input: 1_000_000, output: 64_000 },
      })
      yield* addClaude()
      const catalog = yield* Catalog.Service
      yield* catalog.transform((draft) => {
        draft.model.update(ProviderV2.ID.make("anthropic"), ModelV2.ID.make("claude-opus"), (model) => {
          model.api = {
            id: model.id,
            type: "aisdk",
            package: "@ai-sdk/anthropic",
            url: "https://anthropic.example/v1",
          }
        })
      })
      const model = required(yield* catalog.model.get(ProviderV2.ID.make("anthropic"), ModelV2.ID.make("claude-opus")))
      const resolved = yield* SessionRunnerModel.fromCatalogModel(model)

      expect(resolved.route.defaults.limits).toEqual({ context: 432_000, output: 64_000 })
      const ref = ModelV2.Ref.parse(`${resolved.provider}/${resolved.id}`)
      const watermark = SessionWatermark.compute({
        entries: [],
        agent: "director",
        model: ref,
        window: resolved.route.defaults.limits?.context,
        output: resolved.route.defaults.limits?.output,
        buffer: 20_000,
      })
      expect(watermark.window).toBe(432_000)
      expect(watermark.trigger?.tokens).toBe(368_000)

      const compaction = SessionCompaction.make({
        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 纯阈值用例不发布事件
        events: { publish: () => Effect.die("unused") } as unknown as EventV2.Interface,
        llm: { stream: () => Stream.empty },
        config: [
          new Config.Document({
            type: "document",
            info: new Config.Info({ compaction: new ConfigCompaction.Info({ auto: true }) }),
          }),
        ],
      })
      const input = {
        sessionID: SessionSchema.ID.make("ses_context_cap"),
        messageID: SessionMessage.ID.make("msg_context_cap"),
        entries: [],
        agent: "director",
        model: resolved,
        request: LLM.request({
          model: resolved,
          messages: [Message.user("A".repeat(1_600_000))],
          tools: [],
        }),
      }
      expect(compaction.thresholdExceeded(input)).toBe(true)
    }),
  )

  it.effect("treats credential read failures as signed out without blocking catalog materialization", () =>
    Effect.gen(function* () {
      const credentials = yield* Credential.Service
      yield* credentials.create({
        integrationID: openai,
        value: Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("chatgpt-browser"),
          refresh: "r",
          access: "a",
          expires: 0,
        }),
      })
      yield* seed("openai", "gpt-5.5", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      yield* seed("openai", "gpt-6.1-sol", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })

      const brokenCredentials = Credential.Service.of({
        all: () => credentials.all(),
        list: (id) => credentials.list(id),
        get: () => Effect.die(new Error("credential read failed")),
        create: (input) => credentials.create(input),
        update: (id, updates) => credentials.update(id, updates),
        remove: (id) => credentials.remove(id),
      })
      const host = yield* PluginHost.make(yield* PluginV2.Service)
      yield* OpenAIContextCapsPlugin.effect(host).pipe(Effect.provideService(Credential.Service, brokenCredentials))

      expect(yield* limit("openai", "gpt-5.5")).toEqual({
        context: 1_050_000,
        input: 922_000,
        output: 128_000,
      })
      expect(yield* limit("openai", "gpt-6.1-sol")).toEqual({
        context: 628_000,
        input: 500_000,
        output: 128_000,
      })
    }),
  )

  it.effect("keeps the connection update subscription alive after a failed catalog reload", () =>
    Effect.gen(function* () {
      yield* seed("openai", "gpt-6.2-mini", {
        family: gptFamily,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      })
      const host = yield* PluginHost.make(yield* PluginV2.Service)
      const state = { reloads: 0 }
      const flakyHost = {
        ...host,
        catalog: {
          ...host.catalog,
          reload: () => {
            state.reloads += 1
            if (state.reloads === 1) return Effect.die("catalog reload failed").pipe(Effect.asVoid)
            return host.catalog.reload()
          },
        },
      }
      yield* OpenAIContextCapsPlugin.effect(flakyHost)
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(922_000)

      const credentials = yield* Credential.Service
      yield* credentials.create({
        integrationID: openai,
        value: Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("chatgpt-browser"),
          refresh: "r",
          access: "a",
          expires: 0,
        }),
      })
      const events = yield* EventV2.Service
      yield* events.publish(Integration.Event.ConnectionUpdated, { integrationID: openai })
      yield* Effect.yieldNow
      yield* TestClock.adjust("50 millis")
      expect(state.reloads).toBe(1)
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(922_000)

      yield* events.publish(Integration.Event.ConnectionUpdated, { integrationID: openai })
      yield* Effect.yieldNow
      yield* TestClock.adjust("50 millis")
      expect(state.reloads).toBe(2)
      expect((yield* limit("openai", "gpt-6.2-mini")).input).toBe(500_000)
    }),
  )
})
