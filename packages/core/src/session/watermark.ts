export * as SessionWatermark from "./watermark"

import { Context, Effect, Layer, Schema } from "effect"
import { Model } from "@opennovel-ai/schema/model"
import { AgentV2 } from "../agent"
import { Catalog } from "../catalog"
import { Config } from "../config"
import { Database } from "../database/database"
import { makeLocationNode } from "../effect/app-node"
import { SessionCompaction } from "./compaction"
import { SessionContextEpoch } from "./context-epoch"
import { MessageDecodeError } from "./error"
import { SessionHistory } from "./history"
import { SessionSchema } from "./schema"
import { compute, estimateText } from "./watermark-core"

export {
  compute,
  estimateText,
  findAnchor,
  type Entry,
} from "./watermark-core"

export class ModelNotResolvedError extends Schema.TaggedErrorClass<ModelNotResolvedError>()(
  "SessionWatermark.ModelNotResolvedError",
  { sessionID: SessionSchema.ID },
) {
  override get message() {
    return `No model resolvable for session ${this.sessionID}, context watermark unavailable`
  }
}

export interface Interface {
  /** 计算会话当前统一水位快照（实测锚点 + 保守后缀估算）。模型未配置或历史解码失败时报错，由调用方降级。 */
  readonly get: (
    session: SessionSchema.Info,
  ) => Effect.Effect<SessionSchema.ContextWatermark, ModelNotResolvedError | MessageDecodeError>
}

export class Service extends Context.Service<Service, Interface>()("@opennovel/v2/SessionWatermark") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const agents = yield* AgentV2.Service
    const catalog = yield* Catalog.Service
    const config = yield* Config.Service
    return Service.of({
      get: Effect.fn("SessionWatermark.get")(function* (session) {
        // 与 runner 同款解析：agent 走默认回退；模型先取会话指定，不可用回退 catalog 默认
        const agent = yield* agents.select(session.agent)
        const selected = (session.model
          ? yield* catalog.model.get(session.model.providerID, session.model.id)
          : undefined) ?? (yield* catalog.model.default())
        if (!selected) return yield* new ModelNotResolvedError({ sessionID: session.id })
        const epoch = yield* SessionContextEpoch.stored(db, session.id)
        const entries = yield* SessionHistory.entriesForRunner(db, session.id, epoch?.baseline_seq ?? 0)
        const compaction = SessionCompaction.settings(yield* config.entries())
        return compute({
          entries,
          agent: agent.id,
          // 锚点按实际运行的模型（含会话 variant）匹配，回退后与指定不一致时自然失配走保守估算
          model: Model.Ref.make({
            id: selected.id,
            providerID: selected.providerID,
            ...(session.model?.variant === undefined ? {} : { variant: session.model.variant }),
          }),
          window: selected.limit.context > 0 ? selected.limit.context : undefined,
          output: selected.limit.output > 0 ? selected.limit.output : undefined,
          buffer: compaction.buffer,
          ...(epoch === undefined ? {} : { baselineTokens: estimateText(epoch.baseline) }),
        })
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [AgentV2.node, Catalog.node, Config.node, Database.node],
})
