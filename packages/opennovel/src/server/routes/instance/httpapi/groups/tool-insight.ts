import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery, WorkspaceRoutingQueryFields } from "../middleware/workspace-routing"

const root = "/project/tool-insight"

const ModelRef = Schema.Struct({ providerID: Schema.String, modelID: Schema.String })

const ModelSource = Schema.Struct({
  agentModel: Schema.optional(ModelRef),
  defaultModel: Schema.optional(ModelRef),
  effectiveSource: Schema.Literals(["agent", "default", "unresolved"]),
})

export const ToolInsightStatusResponse = Schema.Struct({
  enabled: Schema.Boolean,
  root: Schema.optional(Schema.String),
  model: Schema.optional(ModelSource),
  counts: Schema.Struct({
    pending: Schema.Int,
    organized: Schema.Int,
    failed: Schema.Int,
    pendingEvidence: Schema.Int,
  }),
  recentFailure: Schema.optional(
    Schema.Struct({
      fingerprint: Schema.String,
      title: Schema.String,
      failureKind: Schema.optional(Schema.String),
      organizeError: Schema.optional(Schema.NullOr(Schema.String)),
      updatedAt: Schema.String,
    }),
  ),
})

const IssueSummary = Schema.Struct({
  fingerprint: Schema.String,
  title: Schema.String,
  organizeStatus: Schema.String,
  classification: Schema.String,
  failureKind: Schema.optional(Schema.String),
  organizeError: Schema.optional(Schema.NullOr(Schema.String)),
})

const FeedbackSummary = Schema.Struct({
  signalID: Schema.String,
  targetScope: Schema.String,
  feedbackCategory: Schema.String,
  clarificationRequired: Schema.Boolean,
  upgraded: Schema.Boolean,
})

const DiagnosticEntry = Schema.Struct({
  id: Schema.String,
  ts: Schema.Finite,
  sessionID: Schema.optional(Schema.String),
  turnID: Schema.optional(Schema.String),
  callID: Schema.optional(Schema.String),
  tool: Schema.String,
  novelID: Schema.optional(Schema.String),
  settlement: Schema.Literals(["pending", "running", "completed", "error", "unknown"]),
  disposition: Schema.optional(Schema.String),
  errorCategory: Schema.optional(Schema.String),
  errorSignature: Schema.optional(Schema.String),
  occurrenceID: Schema.optional(Schema.String),
  fingerprint: Schema.optional(Schema.String),
  issue: Schema.optional(IssueSummary),
  feedback: Schema.optional(Schema.Array(FeedbackSummary)),
  sessionMissing: Schema.optional(Schema.Boolean),
  content: Schema.optional(
    Schema.Struct({
      input: Schema.optional(Schema.Unknown),
      output: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
  ),
})

export const ToolInsightDiagnosticsResponse = Schema.Struct({
  entries: Schema.Array(DiagnosticEntry),
  nextCursor: Schema.optional(Schema.String),
  total: Schema.Int,
})

const FingerprintsPayload = Schema.Struct({
  fingerprints: Schema.optional(Schema.Array(Schema.String)),
})

const RecoveryPreviewResponse = Schema.Struct({
  targets: Schema.Array(
    Schema.Struct({
      fingerprint: Schema.String,
      title: Schema.String,
      tool: Schema.String,
      failureKind: Schema.NullOr(Schema.String),
      organizeError: Schema.NullOr(Schema.String),
      pendingCount: Schema.Int,
    }),
  ),
  totalFingerprints: Schema.Int,
  maxModelRequests: Schema.Int,
})

const RecoveryConfirmPayload = Schema.Struct({
  fingerprints: Schema.optional(Schema.Array(Schema.String)),
  confirm: Schema.Boolean,
})

const RecoveryConfirmResponse = Schema.Struct({
  confirmed: Schema.Boolean,
  preview: RecoveryPreviewResponse,
  items: Schema.Array(
    Schema.Struct({
      fingerprint: Schema.String,
      status: Schema.Literals(["organized", "failed", "skipped"]),
      reason: Schema.optional(Schema.String),
    }),
  ),
})

export const ToolInsightApi = HttpApi.make("toolInsight")
  .add(
    HttpApiGroup.make("toolInsight")
      .add(
        HttpApiEndpoint.get("status", `${root}/status`, {
          query: WorkspaceRoutingQuery,
          success: ToolInsightStatusResponse,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "toolInsight.status",
            summary: "工具改进日志状态摘要",
            description: "只读返回当前项目归因模型来源、待整理/失败数量与最近失败原因。",
          }),
        ),
        HttpApiEndpoint.get("diagnostics", `${root}/diagnostics`, {
          query: {
            ...WorkspaceRoutingQueryFields,
            novelID: Schema.optional(Schema.String),
            sessionID: Schema.optional(Schema.String),
            tool: Schema.optional(Schema.String),
            callID: Schema.optional(Schema.String),
            evidenceID: Schema.optional(Schema.String),
            fingerprint: Schema.optional(Schema.String),
            since: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
            until: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
            cursor: Schema.optional(Schema.String),
            limit: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(200))),
            includeContent: Schema.optional(Schema.Literal("true")),
          },
          success: ToolInsightDiagnosticsResponse,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "toolInsight.diagnostics",
            summary: "工具改进日志只读诊断",
            description: "按项目、书籍、会话、工具、调用与时间关联会话历史、证据、反馈与问题文档；默认不返回完整参数与正文。",
          }),
        ),
        HttpApiEndpoint.post("recoveryPreview", `${root}/recovery/preview`, {
          query: WorkspaceRoutingQuery,
          payload: FingerprintsPayload,
          success: RecoveryPreviewResponse,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "toolInsight.recoveryPreview",
            summary: "预览失败归因恢复批次",
            description: "只读构造失败恢复目标快照与最大模型请求数，不修改任何状态。",
          }),
        ),
        HttpApiEndpoint.post("recoveryConfirm", `${root}/recovery/confirm`, {
          query: WorkspaceRoutingQuery,
          payload: RecoveryConfirmPayload,
          success: RecoveryConfirmResponse,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "toolInsight.recoveryConfirm",
            summary: "确认并执行失败归因恢复",
            description: "confirm=true 时按当次确认串行恢复固定快照；否则零写入返回预览。",
          }),
        ),
      )
      .annotateMerge(OpenApi.annotations({ title: "toolInsight", description: "工具改进日志状态、诊断与失败恢复路由。" }))
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
