export * as SessionRunnerModel from "./model"

import { makeLocationNode } from "../../effect/app-node"
import { type Model, ProviderOptions } from "@opennovel-ai/llm"
import * as AnthropicMessages from "@opennovel-ai/llm/protocols/anthropic-messages"
import * as OpenAICompatibleChat from "@opennovel-ai/llm/protocols/openai-compatible-chat"
import * as OpenAIResponses from "@opennovel-ai/llm/protocols/openai-responses"
import { Auth, type AnyRoute } from "@opennovel-ai/llm/route"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { produce } from "immer"
import { AgentV2 } from "../../agent"
import { Catalog } from "../../catalog"
import { Credential } from "../../credential"
import { Integration } from "../../integration"
import { ModelV2 } from "../../model"
import { PluginBoot } from "../../plugin/boot"
import { PROVIDER_OPTIONS_KEY } from "../../plugin/reasoning-variant"
import { ProviderV2 } from "../../provider"
import { SessionSchema } from "../schema"

export class ModelNotSelectedError extends Schema.TaggedErrorClass<ModelNotSelectedError>()(
  "SessionRunnerModel.ModelNotSelectedError",
  {
    sessionID: SessionSchema.ID,
  },
) {
  override get message() {
    return `No model is available for session ${this.sessionID}`
  }
}

export class ModelUnavailableError extends Schema.TaggedErrorClass<ModelUnavailableError>()(
  "SessionRunnerModel.ModelUnavailableError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
  },
) {
  override get message() {
    return `Model unavailable: ${this.providerID}/${this.modelID}`
  }
}

export class VariantUnavailableError extends Schema.TaggedErrorClass<VariantUnavailableError>()(
  "SessionRunnerModel.VariantUnavailableError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
    variant: ModelV2.VariantID,
  },
) {
  override get message() {
    return `Variant unavailable for ${this.providerID}/${this.modelID}: ${this.variant}`
  }
}

export class UnsupportedApiError extends Schema.TaggedErrorClass<UnsupportedApiError>()(
  "SessionRunnerModel.UnsupportedApiError",
  {
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
    api: Schema.String,
  },
) {
  override get message() {
    return `Unsupported API for ${this.providerID}/${this.modelID}: ${this.api}`
  }
}

export type Error =
  | ModelNotSelectedError
  | ModelUnavailableError
  | VariantUnavailableError
  | UnsupportedApiError
  | Integration.AuthorizationError

export interface Interface {
  readonly resolve: (session: SessionSchema.Info) => Effect.Effect<Model, Error>
}

export class Service extends Context.Service<Service, Interface>()("@opennovel/v2/SessionRunnerModel") {}

/** Test or embedding seam for supplying a model resolver directly. */
export const layerWith = (resolve: Interface["resolve"]) => Layer.succeed(Service, Service.of({ resolve }))

const apiKey = (model: ModelV2.Info, credential?: Credential.Value) => {
  if (credential?.type === "key") return Auth.value(credential.key)
  if (credential?.type === "oauth") return Auth.value(credential.access)
  const value = model.request.body.apiKey ?? model.api.settings?.apiKey
  if (typeof value === "string") return Auth.value(value)
}

const withDefaults = (model: ModelV2.Info, route: AnyRoute, providerOptions?: ProviderOptions) => {
  const body = model.request.body
  const httpBody = Object.hasOwn(body, "apiKey")
    ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== "apiKey"))
    : body
  return route
    .with({
      provider: model.providerID,
      endpoint: model.api.url === undefined ? undefined : { baseURL: model.api.url },
      headers: model.request.headers,
      http: { body: httpBody },
      limits: { context: model.limit.context, output: model.limit.output },
    })
    .with({ providerOptions })
}

const withVariant = (
  model: ModelV2.Info,
  variantID: ModelV2.VariantID | undefined,
): Effect.Effect<{ model: ModelV2.Info; providerOptions?: ProviderOptions }, VariantUnavailableError> => {
  const id = variantID === "default" || variantID === undefined ? model.request.variant : variantID
  const variant = model.variants.find((item) => item.id === id)
  if (!variant && variantID !== undefined && variantID !== "default")
    return Effect.fail(
      new VariantUnavailableError({
        providerID: model.providerID,
        modelID: model.id,
        variant: variantID,
      }),
    )
  if (!variant) return Effect.succeed({ model, providerOptions: undefined })
  // 方言表把 SDK 语义键以载体内键存进 variant.body（ModelV2 schema 无 settings 层），
  // 此处拆出后改走 route defaults 的 providerOptions 通道，剩余键才进 HTTP body overlay。
  let providerOptions: ProviderOptions | undefined
  const resolved = produce(model, (draft) => {
    Object.assign(draft.request.headers, variant.headers)
    const body = { ...variant.body }
    const carried = Schema.decodeUnknownOption(ProviderOptions)(body[PROVIDER_OPTIONS_KEY])
    delete body[PROVIDER_OPTIONS_KEY]
    Object.assign(draft.request.body, body)
    if (Option.isSome(carried)) providerOptions = carried.value
  })
  return Effect.succeed({ model: resolved, providerOptions })
}

const apiName = (model: ModelV2.Info) =>
  model.api.type === "aisdk" ? `${model.api.type}:${model.api.package}` : model.api.type

export const fromCatalogModel = (
  model: ModelV2.Info,
  credential?: Credential.Value,
  providerOptions?: ProviderOptions,
): Effect.Effect<Model, UnsupportedApiError> => {
  const resolved =
    credential?.type !== "key" || credential.metadata === undefined
      ? model
      : produce(model, (draft) => {
          Object.assign(draft.request.body, credential.metadata)
        })
  const key = apiKey(resolved, credential)
  const compatibility =
    resolved.capabilities.systemUpdates === undefined
      ? undefined
      : { systemUpdates: resolved.capabilities.systemUpdates }
  if (resolved.api.type === "aisdk" && resolved.api.package === "@ai-sdk/openai") {
    return Effect.succeed(
      withDefaults(resolved, OpenAIResponses.route, providerOptions)
        .with({ auth: key === undefined ? Auth.none : Auth.bearer(key) })
        .model({ id: resolved.api.id, ...(compatibility === undefined ? {} : { compatibility }) }),
    )
  }
  if (resolved.api.type === "aisdk" && resolved.api.package === "@ai-sdk/anthropic") {
    return Effect.succeed(
      withDefaults(resolved, AnthropicMessages.route, providerOptions)
        .with({ auth: key === undefined ? Auth.none : Auth.header("x-api-key", key) })
        .model({ id: resolved.api.id, ...(compatibility === undefined ? {} : { compatibility }) }),
    )
  }
  if (resolved.api.type === "aisdk" && resolved.api.package === "@ai-sdk/openai-compatible" && resolved.api.url) {
    return Effect.succeed(
      withDefaults(resolved, OpenAICompatibleChat.route, providerOptions)
        .with({ auth: key === undefined ? Auth.none : Auth.bearer(key) })
        .model({ id: resolved.api.id, ...(compatibility === undefined ? {} : { compatibility }) }),
    )
  }
  return Effect.fail(
    new UnsupportedApiError({
      providerID: resolved.providerID,
      modelID: resolved.id,
      api: apiName(resolved),
    }),
  )
}

export const resolve = (
  session: SessionSchema.Info,
  model: ModelV2.Info,
  credential?: Credential.Value,
  agentVariant?: ModelV2.VariantID,
) =>
  withVariant(model, session.model?.variant ?? agentVariant).pipe(
    Effect.flatMap(({ model: resolved, providerOptions }) => fromCatalogModel(resolved, credential, providerOptions)),
  )

export const supported = (model: ModelV2.Info) =>
  model.api.type === "aisdk" &&
  (model.api.package === "@ai-sdk/openai" ||
    model.api.package === "@ai-sdk/anthropic" ||
    (model.api.package === "@ai-sdk/openai-compatible" && model.api.url !== undefined))

/** Resolves models from the catalog belonging to the current Location runtime. */
export const locationLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const catalog = yield* Catalog.Service
    const integrations = yield* Integration.Service
    const pluginBoot = yield* PluginBoot.Service
    const agents = yield* AgentV2.Service
    return Service.of({
      resolve: Effect.fn("SessionRunnerModel.resolve")(function* (session) {
        // 内置插件的 catalog 注册在层启动后异步进行（PluginInternal.boot fork），且
        // State.batch 的 reload 在批末才提交，等待插件 active 不足以保证数据可见。
        // 解析前等待引导门放行（无 PluginInternal 的层图默认立即通过）。
        yield* pluginBoot.ready
        // Location plugins populate and filter the catalog asynchronously during layer startup.
        const available = yield* catalog.model.available()
        // 代理级回落：会话未显式指定模型时，使用其代理解析结果（含默认代理解析）配置的模型；
        // 代理配置的模型不在可用目录时显式失败，不静默回落目录默认（与显式模型失败语义对齐）
        const agentModel = session.model ? undefined : (yield* agents.select(session.agent)).info?.model
        const defaultModel = session.model || agentModel ? undefined : yield* catalog.model.default()
        // 显式指定的模型不可用时必须显式失败：静默换模型会让脚本化命令执行错误的 provider
        const selected = session.model
          ? available.find((model) => model.providerID === session.model?.providerID && model.id === session.model.id)
          : agentModel
            ? available.find((model) => model.providerID === agentModel.providerID && model.id === agentModel.id)
            : defaultModel && supported(defaultModel)
              ? defaultModel
              : available.find(supported)
        if (!selected && session.model)
          return yield* new ModelUnavailableError({
            providerID: session.model.providerID,
            modelID: session.model.id,
          })
        if (!selected && agentModel)
          return yield* new ModelUnavailableError({
            providerID: agentModel.providerID,
            modelID: agentModel.id,
          })
        if (!selected) return yield* new ModelNotSelectedError({ sessionID: session.id })
        const provider = yield* catalog.provider.get(selected.providerID)
        const connection = yield* integrations.connection.active(
          provider?.integrationID ?? Integration.ID.make(selected.providerID),
        )
        return yield* resolve(
          session,
          selected,
          connection ? yield* integrations.connection.resolve(connection) : undefined,
          agentModel?.variant,
        )
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer: locationLayer,
  deps: [AgentV2.node, Catalog.node, Integration.node, PluginBoot.node],
})
