/**
 * 工具洞察设置的纯逻辑（组件在 settings-tool-insight.tsx）：日志目录草稿的提交判定。
 * 与服务端语义对齐：全局配置对 toolInsight 字段是深合并，清空目录必须显式发送
 * 空串（缺键会保留旧值）；空串经窄解析器归一为「使用项目内默认位置」。
 */

/** 绝对路径判定：POSIX 根、Windows 盘符或 UNC 共享 */
export function isAbsoluteDirectoryPath(value: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)
}

export type DirectoryCommit =
  | { action: "skip" }
  | { action: "invalid" }
  | { action: "save"; value: string }

/**
 * 目录草稿提交判定：未编辑跳过；非法绝对路径拒绝提交（行内提示可见，保留草稿
 * 供修改）；与已保存值相同跳过；其余按修剪后的值保存（空串 = 清空回默认）。
 */
export function resolveDirectoryCommit(input: { saved: string; draft: string | undefined }): DirectoryCommit {
  if (input.draft === undefined) return { action: "skip" }
  const value = input.draft.trim()
  if (value !== "" && !isAbsoluteDirectoryPath(value)) return { action: "invalid" }
  if (value === input.saved) return { action: "skip" }
  return { action: "save", value }
}

export interface ModelSourceSummary {
  agentModel?: { providerID: string; modelID: string }
  defaultModel?: { providerID: string; modelID: string }
  effectiveSource: "agent" | "default" | "unresolved"
}

const FAILURE_KIND_LABELS: Record<string, string> = {
  auth: "认证阻塞（缺少或失效凭证）",
  model_unavailable: "模型阻塞（模型不可用）",
  permission_not_ready: "权限未就绪",
  retryable: "临时故障（已退避）",
  invalid_output: "归因输出无效",
  evidence_insufficient: "证据不足",
}

export function failureKindLabel(kind: string | undefined): string {
  if (kind === undefined || kind === "") return "未知失败类别"
  return FAILURE_KIND_LABELS[kind] ?? kind
}

const DISPOSITION_LABELS: Record<string, string> = {
  tool_defect: "工具实现缺陷",
  invalid_invocation: "无效调用",
  guard_rejected: "正常守卫拒绝",
  provider_failure: "Provider 故障",
  expected_not_found: "预期不存在",
  unknown: "未知类别",
}

export function dispositionLabel(value: string | undefined): string {
  if (value === undefined || value === "") return "未标记处置类别"
  return DISPOSITION_LABELS[value] ?? value
}

const SETTLEMENT_LABELS: Record<string, string> = {
  completed: "已完成",
  error: "失败",
  running: "执行中",
  pending: "等待中",
  unknown: "未知结算",
}

export function settlementLabel(value: string): string {
  return SETTLEMENT_LABELS[value] ?? value
}

const ORGANIZE_STATUS_LABELS: Record<string, string> = {
  pending: "待整理",
  organized: "已整理",
  failed: "整理失败",
}

export function organizeStatusLabel(value: string): string {
  return ORGANIZE_STATUS_LABELS[value] ?? value
}

const FEEDBACK_SCOPE_LABELS: Record<string, string> = {
  writing_result: "写作结果",
  tool: "工具行为",
  workflow: "流程问题",
  unclassified: "待确认对象",
  unknown: "未知范围",
  legacy: "历史分类",
}

export function feedbackScopeLabel(value: string): string {
  return FEEDBACK_SCOPE_LABELS[value] ?? value
}

export function describeModelSource(model: ModelSourceSummary | undefined): { title: string; hint: string } {
  if (model === undefined || model.effectiveSource === "unresolved") {
    return { title: "未解析到可用模型", hint: "请为「归因整理」智能体指定模型，或检查全局默认模型与提供方凭证。" }
  }
  if (model.effectiveSource === "agent" && model.agentModel !== undefined) {
    return {
      title: `${model.agentModel.providerID}/${model.agentModel.modelID}`,
      hint: "来源：归因整理智能体配置（insight-organizer）",
    }
  }
  if (model.defaultModel !== undefined) {
    return {
      title: `${model.defaultModel.providerID}/${model.defaultModel.modelID}`,
      hint: "来源：全局默认模型（未单独配置归因整理智能体）",
    }
  }
  return { title: "未解析到可用模型", hint: "请检查模型配置。" }
}

export interface DiagnosticFilterDraft {
  sessionID: string
  callID: string
  tool: string
  fingerprint: string
  novelID: string
  range: "all" | "hour" | "day"
}

export const EMPTY_DIAGNOSTIC_FILTERS: DiagnosticFilterDraft = {
  sessionID: "",
  callID: "",
  tool: "",
  fingerprint: "",
  novelID: "",
  range: "all",
}

export interface DiagnosticsQueryParams {
  sessionID?: string
  callID?: string
  tool?: string
  fingerprint?: string
  novelID?: string
  since?: string
  cursor?: string
  limit: string
  includeContent?: "true"
}

/** 诊断查询参数组装：裁剪空白、空值不下发，时间窗口在查询时刻固定，避免翻页游标漂移。 */
export function buildDiagnosticsParams(
  draft: DiagnosticFilterDraft,
  options?: { cursor?: string; limit?: number; includeContent?: boolean; now?: number },
): DiagnosticsQueryParams {
  const limit = options?.limit ?? 20
  const now = options?.now ?? Date.now()
  const since =
    draft.range === "hour" ? now - 60 * 60 * 1000 : draft.range === "day" ? now - 24 * 60 * 60 * 1000 : undefined
  const put = (value: string) => {
    const trimmed = value.trim()
    return trimmed === "" ? undefined : trimmed
  }
  const sessionID = put(draft.sessionID)
  const callID = put(draft.callID)
  const tool = put(draft.tool)
  const fingerprint = put(draft.fingerprint)
  const novelID = put(draft.novelID)
  return {
    ...(sessionID === undefined ? {} : { sessionID }),
    ...(callID === undefined ? {} : { callID }),
    ...(tool === undefined ? {} : { tool }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(novelID === undefined ? {} : { novelID }),
    ...(since === undefined ? {} : { since: String(since) }),
    ...(options?.cursor === undefined ? {} : { cursor: options.cursor }),
    limit: String(limit),
    ...(options?.includeContent === true ? { includeContent: "true" as const } : {}),
  }
}
