/**
 * 工具改进日志证据层 — 稳定 ID、字段白名单脱敏与独立正文例外。
 *
 * 本模块是事件到 JSONL 记录之间的唯一过滤层：调用方（事件采集器、用户入口）只传
 * 原始事实，落盘条目一律经过这里。默认不落任何正文、完整工具参数、工具输出原文
 * 或密钥形状值；正文片段只能经 content_exception 单独保存，本地保留与模型使用是
 * 两项独立授权，缺省对模型不可见。
 */

import { createHash } from "node:crypto"
import { isToolErrorCategory } from "../v2/effect/tool-failure.js"

/** 脱敏摘要的长度上限：证据是事实索引，不是输出转储 */
export const TOOL_INSIGHT_SUMMARY_MAX_CHARS = 200

/** 用户主动记录/新发生实例使用的 ULID（跨重启不重复、时间可排序） */
const ULID_ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

export function createUlid(time = Date.now()): string {
  let remaining = time
  let id = ""
  for (let index = 0; index < 10; index++) {
    id = ULID_ENCODING[remaining % 32] + id
    remaining = Math.floor(remaining / 32)
  }
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  let buffer = 0
  let bitsLeft = 0
  let byteIndex = 0
  for (let index = 0; index < 16; index++) {
    if (bitsLeft < 5) {
      buffer = (buffer << 8) | bytes[byteIndex++]
      bitsLeft += 8
    }
    id += ULID_ENCODING[(buffer >> (bitsLeft - 5)) & 31]
    bitsLeft -= 5
  }
  return id
}

function stableHash(input: string): string {
  return createHash("sha256").update(input).digest("hex")
}

export interface DerivedEvidenceIDInput {
  projectID: string
  /** 事件信封 ID（跨重启不重用，派生 ID 因此不随重启重复） */
  eventID: string
  kind: ToolInsightEvidenceKind
}

/** 自动证据 ID：由项目、事件信封 ID 和证据种类确定性派生 */
export function deriveEvidenceID(input: DerivedEvidenceIDInput): string {
  return `evi_${stableHash(`${input.projectID}\u0000${input.eventID}\u0000${input.kind}`).slice(0, 16)}`
}

/** 单次调用问题的发生实例 ID：项目 + 会话 + callID + 指纹派生 */
export function deriveCallOccurrenceID(input: {
  projectID: string
  sessionID: string
  callID: string
  fingerprint: string
}): string {
  return `oci_${stableHash(`${input.projectID}\u0000${input.sessionID}\u0000${input.callID}\u0000${input.fingerprint}`).slice(0, 16)}`
}

/** turn 轨迹问题的发生实例 ID：项目 + 会话 + assistantMessageID + 稳定目标 + 指纹派生 */
export function deriveTurnOccurrenceID(input: {
  projectID: string
  sessionID: string
  assistantMessageID: string
  goal: string
  fingerprint: string
}): string {
  return `oci_${stableHash(
    `${input.projectID}\u0000${input.sessionID}\u0000${input.assistantMessageID}\u0000${input.goal}\u0000${input.fingerprint}`,
  ).slice(0, 16)}`
}

export type ToolInsightEvidenceKind =
  | "tool_called"
  | "tool_failed"
  | "tool_success"
  | "trajectory"
  | "user_report"
  | "content_exception"
  | "real_state"

export interface ToolInsightEvidence {
  id: string
  ts: number
  kind: ToolInsightEvidenceKind
  projectID: string
  sessionID?: string
  /** callID 只在同项目、同会话内关联 */
  callID?: string
  /** provider turn 边界（assistantMessageID） */
  turnID?: string
  agent?: string
  model?: string
  appVersion?: string
  trigger: "auto" | "user"
  occurrenceID?: string
  /** 白名单化脱敏字段；实现保证不含正文/密钥/绝对路径/完整参数 */
  fields: Record<string, unknown>
}

/** 密钥形状的参数/字段名：命中即整体丢弃该键，不做值级转写 */
const SECRET_KEY_PATTERN =
  /pass(?:word)?|secret|token|authorization|auth|api[-_]?key|apikey|credential|private[-_]?key|cookie|bearer/i

/** 允许保留标量枚举值的非内容参数键：工具模式/格式类选择，不含自由文本 */
const SAFE_ENUM_KEYS = new Set(["mode", "type", "format", "kind", "style", "language", "level", "status"])

/**
 * 路径脱敏：绝对路径（Windows 盘符或 POSIX 根）替换为「相对锚点或扩展名」，
 * 不保留任何可定位原书/用户目录的完整路径。
 */
export function redactPaths(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s"'`,;)）\]]+/g, (match) => `<path:${pathHint(match)}>`)
    .replace(/(?<![\w:])[\\/](?:[^\s"'`,;)）\]][^\s"'`,;)）\]]*){2,}/g, (match) => `<path:${pathHint(match)}>`)
}

function pathHint(path: string): string {
  const base = path.split(/[\\/]/).filter(Boolean).pop() ?? ""
  const dot = base.lastIndexOf(".")
  return dot > 0 ? base.slice(dot + 1).slice(0, 12) : "noext"
}

/** 文本脱敏：密钥形状键值对、绝对路径统一清洗后按上限截断 */
export function redactSummary(text: string, maxChars = TOOL_INSIGHT_SUMMARY_MAX_CHARS): string {
  const scrubbed = redactPaths(
    text
      .replace(/\b([A-Za-z][\w-]*(?:[-_]?key|token|secret|password|credential))\s*[=:]\s*\S+/gi, "$1=<redacted>")
      .replace(/\b(bearer|sk-|ghp_|gho_|xox[bpars]-)[\w.-]+/gi, "<redacted>"),
  )
  if (scrubbed.length <= maxChars) return scrubbed
  return `${scrubbed.slice(0, maxChars)}…(截断)`
}

/** 事件信封等不可信输入的对象守卫：收窄为键值记录，供各白名单函数安全取字段 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Tool.Called 白名单：工具名、参数键集合、非内容枚举值；完整参数不落盘 */
export function redactToolCalled(tool: string, input: unknown): Record<string, unknown> {
  const fields: Record<string, unknown> = { tool }
  if (isRecord(input)) {
    const keys = Object.keys(input)
    fields.paramKeys = keys.sort()
    const enums: Record<string, unknown> = {}
    for (const key of keys) {
      if (!SAFE_ENUM_KEYS.has(key) || SECRET_KEY_PATTERN.test(key)) continue
      const value = input[key]
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        enums[key] = typeof value === "string" && value.length <= 32 ? value : `<len:${String(value).length}>`
      }
    }
    if (Object.keys(enums).length > 0) fields.paramEnums = enums
  }
  return fields
}

/** 采集层失败处置类别：区分工具缺陷、无效调用、正常守卫、provider 故障与预期不存在 */
export const TOOL_INSIGHT_DISPOSITIONS = [
  "tool_defect",
  "invalid_invocation",
  "guard_rejected",
  "provider_failure",
  "expected_not_found",
  "unknown",
] as const
export type ToolInsightDisposition = (typeof TOOL_INSIGHT_DISPOSITIONS)[number]

export interface FailureClassification {
  errorCategory: string
  disposition: ToolInsightDisposition
  /** 命中的确定性签名标识；事件自带类别或未命中时为 undefined */
  signature?: string
}

const DISPOSITION_BY_CATEGORY: Record<string, ToolInsightDisposition> = {
  not_found: "expected_not_found",
  param_error: "invalid_invocation",
  state_conflict: "guard_rejected",
  gate_blocked: "guard_rejected",
  content_rejected: "guard_rejected",
  internal: "tool_defect",
}

/** 有序确定性签名表：仅在事件未携带稳定类别时匹配脱敏错误码与摘要，绝不使用构造器名 */
const FAILURE_SIGNATURES: ReadonlyArray<{
  signature: string
  pattern: RegExp
  errorCategory: string
  disposition: ToolInsightDisposition
}> = [
  {
    signature: "provider_auth",
    pattern: /\b401\b|\b403\b|unauthorized|invalid api key|authentication failed|未收到Authorization参数/i,
    errorCategory: "provider_auth",
    disposition: "provider_failure",
  },
  {
    signature: "provider_quota",
    pattern: /\b429\b|too many requests|quota exceeded|insufficient[\w ]*(quota|balance)|余额不足|限流/i,
    errorCategory: "provider_quota",
    disposition: "provider_failure",
  },
  {
    signature: "timeout",
    pattern: /timeout|timed out|ECONNRESET|ETIMEDOUT|请求超时/i,
    errorCategory: "timeout",
    disposition: "provider_failure",
  },
  {
    signature: "param_validation",
    pattern: /参数[\w\s]*(?:错误|非法|缺失|必填|不符)|invalid[\w ]*(?:param|input|argument)|不是合法 JSON|须为[\w\s-]*整数/i,
    errorCategory: "param_error",
    disposition: "invalid_invocation",
  },
  {
    signature: "patch_format",
    pattern: /patch[\w ]*(?:format|invalid|failed)|补丁[\w\s]*(?:格式|失败)|invalid diff/i,
    errorCategory: "patch_format",
    disposition: "invalid_invocation",
  },
  {
    signature: "permission_denied",
    pattern: /permission[\w ]*denied|没有权限|权限不足|EACCES/i,
    errorCategory: "permission_denied",
    disposition: "guard_rejected",
  },
  {
    signature: "state_conflict",
    pattern: /状态[\w\s]*(?:冲突|不一致|已变化)|游标已推进|revision[\w ]*mismatch/i,
    errorCategory: "state_conflict",
    disposition: "guard_rejected",
  },
  {
    signature: "not_found",
    pattern: /\bnot[ _]found\b|不存在|未找到|ENOENT/i,
    errorCategory: "not_found",
    disposition: "expected_not_found",
  },
]

/** 失败类别与处置归一：优先事件稳定类别，其次确定性签名，未命中保持 unknown */
export function classifyFailureFacts(fields: Record<string, unknown>): FailureClassification {
  if (typeof fields.errorType === "string" && isToolErrorCategory(fields.errorType)) {
    return { errorCategory: fields.errorType, disposition: DISPOSITION_BY_CATEGORY[fields.errorType] ?? "unknown" }
  }
  const haystack = [typeof fields.errorCode === "string" || typeof fields.errorCode === "number" ? String(fields.errorCode) : "", typeof fields.errorDigest === "string" ? fields.errorDigest : ""]
    .filter((part) => part.length > 0)
    .join(" ")
  for (const entry of FAILURE_SIGNATURES) {
    if (entry.pattern.test(haystack)) {
      return { errorCategory: entry.errorCategory, disposition: entry.disposition, signature: entry.signature }
    }
  }
  return { errorCategory: "unknown", disposition: "unknown" }
}

/** 正常守卫与预期不存在只记录证据，不在首次发生时自动建立工具缺陷文档 */
export const shouldDocumentCallFailure = (disposition: ToolInsightDisposition): boolean =>
  disposition !== "guard_rejected" && disposition !== "expected_not_found"

/** Tool.Failed 白名单：错误类型、稳定错误码与截断脱敏摘要；完整错误不落盘 */
export function redactToolFailed(tool: string, error: unknown): Record<string, unknown> {
  const fields: Record<string, unknown> = { tool }
  if (isRecord(error)) {
    // 类别词表校验（双保险）：只透传命中类别词表的 name，构造器名/运行时类型名不充当类别
    if (typeof error.name === "string" && isToolErrorCategory(error.name)) fields.errorType = error.name
    if (typeof error.code === "string" || typeof error.code === "number") fields.errorCode = error.code
    const message =
      typeof error.message === "string"
        ? error.message
        : error instanceof Error
          ? error.message
          : `object:${error.constructor?.name ?? "unknown"}`
    fields.errorDigest = redactSummary(message)
  } else {
    fields.errorDigest = redactSummary(String(error))
  }
  return fields
}

/** ID 形态参数键：值为可定位失败目标对象的标识符，白名单提取（D10） */
const ID_KEY_PATTERN = /(?:^|_)id$/

/**
 * 失败证据的脱敏标识符摘要（D10）：只取 ID 形态键（`*_id`/`id`）的标量值，短标识
 * 截断或短哈希转写，与 paramKeys 并存；正文键、非标量值与密钥形状键一律不进，
 * 证据不含正文片段或完整参数值。
 */
export function redactParamIdentifiers(input: unknown): Record<string, string> | undefined {
  if (!isRecord(input)) return undefined
  const identifiers: Record<string, string> = {}
  for (const key of Object.keys(input).sort()) {
    if (!ID_KEY_PATTERN.test(key) || SECRET_KEY_PATTERN.test(key)) continue
    const value = input[key]
    const raw =
      typeof value === "string"
        ? value
        : typeof value === "number" && Number.isFinite(value)
          ? String(value)
          : undefined
    if (raw === undefined || raw.trim() === "") continue
    // 短标识（无空白且 ≤64 字符）截断保留，自由文本形状转写短哈希：完整参数值不落盘
    identifiers[key] = /\s/.test(raw) || raw.length > 64 ? stableHash(raw).slice(0, 8) : raw.slice(0, 12)
  }
  return Object.keys(identifiers).length > 0 ? identifiers : undefined
}

/** Tool.Success 白名单：成功标志、输出文件类别与核验标识；不保存 result/content 原文 */
export function redactToolSuccess(
  tool: string,
  outputPaths: readonly string[] | undefined,
  statusKeys: readonly string[] | undefined,
): Record<string, unknown> {
  const fields: Record<string, unknown> = { tool, success: true }
  if (outputPaths?.length) {
    // 路径只保留相对锚点或扩展名
    fields.outputKinds = outputPaths.map((path) => pathHint(path))
  }
  if (statusKeys?.length) fields.statusKeys = [...statusKeys].sort()
  return fields
}

/** 用户正文例外：片段本体只在用户同意本地保留时保存，模型可见性由独立授权控制 */
export interface ToolInsightContentException {
  kind: "content_exception"
  id: string
  ts: number
  /** 片段长度（字符数）；不保存派生摘要，避免旁路泄露 */
  length: number
  /** 用户同意本地保留的授权时间 */
  retainedAt: number
  /** 分享风险标记：含正文的问题文档共享前必须显著提示 */
  shareWarning: true
  /** 绑定该片段的模型使用授权（grants 为空即对模型不可见） */
  grants: ToolInsightContentGrant[]
  /** 片段本体（仅本地保留授权下保存于此，不进入模型构造器输入） */
  text: string
}

export interface ToolInsightContentGrant {
  /** 不可伪造的授权 ID，宿主/插件按此核验 */
  id: string
  /** 授权用途：单次归因或一组复测运行 */
  purpose: "organize" | "retest"
  /** 绑定案例或问题摘要（跨案例复用无效） */
  subjectDigest: string
  providerID?: string
  modelID?: string
  grantedAt: number
}

/** 从 JSONL/持久化恢复授权片段时逐条核验形状：损坏条目不参与授权 */
export function isContentGrant(value: unknown): value is ToolInsightContentGrant {
  if (!isRecord(value)) return false
  return (
    typeof value.id === "string" &&
    (value.purpose === "organize" || value.purpose === "retest") &&
    typeof value.subjectDigest === "string" &&
    (value.providerID === undefined || typeof value.providerID === "string") &&
    (value.modelID === undefined || typeof value.modelID === "string") &&
    typeof value.grantedAt === "number"
  )
}

/**
 * 创建正文例外证据。片段文本必须来自用户显式输入（不能经普通反馈字段绕入）；
 * 创建时只带本地保留授权，模型授权须另行签发。
 */
export function createContentException(input: { text: string; retainedAt?: number }): ToolInsightContentException {
  const ts = input.retainedAt ?? Date.now()
  return {
    kind: "content_exception",
    id: `exc_${createUlid(ts)}`,
    ts,
    length: input.text.length,
    retainedAt: ts,
    shareWarning: true,
    grants: [],
    text: input.text,
  }
}

/** 签发模型使用授权：绑定用途、案例/问题摘要与（可选）目标模型范围 */
export function grantContentModelUse(
  exception: ToolInsightContentException,
  input: { purpose: "organize" | "retest"; subjectDigest: string; providerID?: string; modelID?: string; grantedAt?: number },
): ToolInsightContentGrant {
  const grant: ToolInsightContentGrant = {
    id: `cgr_${createUlid()}`,
    purpose: input.purpose,
    subjectDigest: input.subjectDigest,
    providerID: input.providerID,
    modelID: input.modelID,
    grantedAt: input.grantedAt ?? Date.now(),
  }
  exception.grants.push(grant)
  return grant
}

/** 模型构造器取用片段的唯一入口：无匹配授权时返回 undefined（不可见） */
export function modelVisibleContent(
  exception: ToolInsightContentException,
  input: { purpose: "organize" | "retest"; subjectDigest: string; providerID?: string; modelID?: string },
): string | undefined {
  const matched = exception.grants.find(
    (grant) =>
      grant.purpose === input.purpose &&
      grant.subjectDigest === input.subjectDigest &&
      (input.providerID === undefined || grant.providerID === undefined || grant.providerID === input.providerID) &&
      (input.modelID === undefined || grant.modelID === undefined || grant.modelID === input.modelID),
  )
  return matched?.id ? exception.text : undefined
}
