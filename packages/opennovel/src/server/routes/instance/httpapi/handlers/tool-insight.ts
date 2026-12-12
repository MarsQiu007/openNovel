import * as InstanceState from "@/effect/instance-state"
import { AgentV2 } from "@opennovel-ai/core/agent"
import { Catalog } from "@opennovel-ai/core/catalog"
import { Global } from "@opennovel-ai/core/global"
import { FSUtil } from "@opennovel-ai/core/fs-util"
import { Location } from "@opennovel-ai/core/location"
import { LocationServiceMap } from "@opennovel-ai/core/location-services"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { PluginFile } from "@opennovel-ai/core/plugin/file"
import { PluginSession } from "@opennovel-ai/core/plugin/session"
import { SessionPurpose } from "@opennovel-ai/core/plugin/session-purpose"
import { SessionSchema } from "@opennovel-ai/core/session/schema"
import { SessionExecution } from "@opennovel-ai/core/session/execution"
import { SessionV2 } from "@opennovel-ai/core/session"
import {
  getToolInsightStatus,
  queryToolInsightDiagnostics,
  type DiagnosticSessionSource,
  type DiagnosticToolCall,
  type ToolInsightModelSource,
} from "@opennovel-ai/plugin/tool-insight/diagnostics"
import { openToolInsightGate } from "@opennovel-ai/plugin/tool-insight/gate"
import { createToolInsightOrganizer } from "@opennovel-ai/plugin/tool-insight/organizer"
import { previewFailedRecovery } from "@opennovel-ai/plugin/tool-insight/recovery"
import { DateTime, Effect, Scope } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const toolInsightHandlers = HttpApiBuilder.group(InstanceHttpApi, "toolInsight", (handlers) =>
  Effect.gen(function* () {
    const sessions = yield* SessionV2.Service
    const execution = yield* SessionExecution.Service
    const locations = yield* LocationServiceMap.Service
    const file = PluginFile.makeFileDomain()

    const openCurrent = Effect.fn("ToolInsightHttpApi.openCurrent")(function* () {
      const ctx = yield* InstanceState.context
      // 与 handlers/global.ts 一致：请求处理时实时读取 Global.Path.config，不用 layer 构建时的 Global.Service 快照
      const gate = openToolInsightGate({ configDir: Global.Path.config, projectDirectory: ctx.directory })
      return { directory: ctx.directory, gate }
    })

    const resolveModelSource = (ref: Location.Ref) =>
      Effect.gen(function* () {
        const agents = yield* AgentV2.Service
        const catalog = yield* Catalog.Service
        const selection = yield* agents.select(AgentV2.ID.make("insight-organizer"))
        const agentModel = selection.info?.model
        const defaultModel = yield* catalog.model.default()
        const source: ToolInsightModelSource = {
          ...(agentModel === undefined ? {} : { agentModel: { providerID: agentModel.providerID, modelID: agentModel.id } }),
          ...(defaultModel === undefined ? {} : { defaultModel: { providerID: defaultModel.providerID, modelID: defaultModel.id } }),
          effectiveSource: agentModel !== undefined ? "agent" : defaultModel !== undefined ? "default" : "unresolved",
        }
        return source
      }).pipe(Effect.provide(locations.get(ref)), Effect.orDie)

    const makeSessionSource = (directory: string, ref: Location.Ref): DiagnosticSessionSource => ({
      listToolCalls: ({ sessionID, maxMessages = 500 }) =>
        Effect.runPromise(
          Effect.gen(function* () {
          const readSession = (id: SessionSchema.ID) =>
            sessions.get(id).pipe(
              Effect.flatMap((info) =>
                // 跨项目 sessionID 不读取消息，按无匹配处理（防止跨项目诊断越权）；
                // directoryColumn 在 Windows 读出为正斜杠，须经 FSUtil.resolve 归一后与实例目录比较
                FSUtil.resolve(info.location.directory) !== FSUtil.resolve(directory)
                  ? Effect.succeed({ id: id as string, messages: [], missing: false })
                  : sessions.messages({ sessionID: id, order: "asc", limit: maxMessages }).pipe(
                      Effect.map((messages) => ({ id: id as string, messages, missing: false })),
                    ),
              ),
              Effect.catchTag("Session.NotFoundError", () =>
                Effect.succeed({ id: id as string, messages: [], missing: true }),
              ),
            )
          const targets =
            sessionID !== undefined
              ? [{ id: sessionID }]
              : yield* sessions
                  .list({ directory: AbsolutePath.make(directory), limit: 50 })
                  .pipe(Effect.map((items) => items.filter((info) => SessionPurpose.lookup(info.id) !== "tool-insight")))
          const results = yield* Effect.forEach(targets, (target) => readSession(SessionSchema.ID.make(target.id)), {
            concurrency: 1,
          })
          const calls: DiagnosticToolCall[] = []
          const missingSessionIDs: string[] = []
          for (const result of results) {
            if (result.missing) missingSessionIDs.push(result.id)
            for (const message of result.messages) {
              if (message.type !== "assistant") continue
              for (const part of message.content) {
                if (part.type !== "tool") continue
                calls.push({
                  sessionID: result.id,
                  turnID: message.id,
                  callID: part.id,
                  tool: part.name,
                  status: part.state.status,
                  ts: DateTime.toEpochMillis(part.time.created),
                  ...(part.state.status === "pending" ? {} : { input: part.state.input }),
                  ...(part.state.status === "completed"
                    ? { output: part.state.structured ?? part.state.result }
                    : {}),
                  ...(part.state.status === "error" ? { error: part.state.error } : {}),
                })
              }
            }
          }
          return { calls, missingSessionIDs }
          }).pipe(Effect.provide(locations.get(ref)), Effect.orDie),
        ),
    })

    return handlers
      .handle("status", () =>
        Effect.gen(function* () {
          const { directory, gate } = yield* openCurrent()
          if (gate === undefined) {
            return { enabled: false, counts: { pending: 0, organized: 0, failed: 0, pendingEvidence: 0 } }
          }
          const summary = yield* Effect.promise(() =>
            getToolInsightStatus({
              paths: gate.paths,
              resolveModelSource: () =>
                Effect.runPromise(resolveModelSource(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
            }),
          )
          return { enabled: true, ...summary }
        }),
      )
      .handle("diagnostics", ({ query }) =>
        Effect.gen(function* () {
          const { directory, gate } = yield* openCurrent()
          if (gate === undefined) return { entries: [], total: 0 }
          const ref = Location.Ref.make({ directory: AbsolutePath.make(directory) })
          return yield* Effect.promise(() =>
            queryToolInsightDiagnostics({
              paths: gate.paths,
              projectDirectory: directory,
              source: makeSessionSource(directory, ref),
              query: {
                ...(query.novelID === undefined ? {} : { novelID: query.novelID }),
                ...(query.sessionID === undefined ? {} : { sessionID: query.sessionID }),
                ...(query.tool === undefined ? {} : { tool: query.tool }),
                ...(query.callID === undefined ? {} : { callID: query.callID }),
                ...(query.evidenceID === undefined ? {} : { evidenceID: query.evidenceID }),
                ...(query.fingerprint === undefined ? {} : { fingerprint: query.fingerprint }),
                ...(query.since === undefined ? {} : { since: query.since }),
                ...(query.until === undefined ? {} : { until: query.until }),
                ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
                ...(query.limit === undefined ? {} : { limit: query.limit }),
                includeContent: query.includeContent === "true",
              },
            }),
          )
        }),
      )
      .handle("recoveryPreview", ({ payload }) =>
        Effect.gen(function* () {
          const { gate } = yield* openCurrent()
          if (gate === undefined) return { targets: [], totalFingerprints: 0, maxModelRequests: 0 }
          return previewFailedRecovery(gate.paths, payload.fingerprints)
        }),
      )
      .handle("recoveryConfirm", ({ payload }) =>
        Effect.gen(function* () {
          const { directory, gate } = yield* openCurrent()
          const empty = { targets: [], totalFingerprints: 0, maxModelRequests: 0 }
          if (gate === undefined) return { confirmed: false, preview: empty, items: [] }
          const preview = previewFailedRecovery(gate.paths, payload.fingerprints)
          if (!payload.confirm || preview.totalFingerprints === 0) {
            return { confirmed: false, preview, items: [] }
          }
          // 复用宿主后台会话能力（与 novel-writer 同一 pluginID 与 Location 解析链）；
          // 绑定当前确认请求作用域，resumeFailed 等待全部落定后随请求收尾自动清理。
          const requestScope = yield* Scope.Scope
          const background = yield* PluginSession.make({
            sessions,
            execution,
            pluginID: "novel-writer",
            withinLocation: PluginSession.withinLocationFrom(locations),
          }).pipe(Effect.provideService(Scope.Scope, requestScope))
          const organizer = createToolInsightOrganizer({
            ctx: { file, paths: { config: Global.Path.config } },
            projectDirectory: directory,
            session: background,
          })
          const snapshot = preview.targets.map((target) => target.fingerprint)
          const report = yield* Effect.promise(() => organizer.resumeFailed({ fingerprints: snapshot }))
          return { confirmed: true, preview, items: report.items }
        }),
      )
  }),
)
