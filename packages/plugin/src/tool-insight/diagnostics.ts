/**
 * 工具改进日志只读诊断读取器（tool-insight-trustworthy-loop 任务 4.1 / design D6）。
 *
 * 按需联接四个本地事实源：会话历史（经宿主注入的只读 source）、tool-insight 脱敏证据、
 * 负反馈信号与问题文档。默认只返回元数据；只有 includeContent=true 时才把本地会话历史
 * 中的完整参数/返回/错误放进当前返回值，绝不写入证据、信号或任何模型请求。
 * 会话已删除而证据仍存在时返回带 sessionMissing 的部分关联，不伪造缺失内容。
 */
import { readdirSync, readFileSync } from "node:fs"
import { getNovelForSession, readToolInsightJsonl, toolInsightIssuePath, type ToolInsightPaths } from "@opennovel-ai/novel-store"
import { isRecord, type ToolInsightEvidence } from "./evidence.js"
import { parseIssueDoc, type ToolInsightIssueMeta } from "./issue-doc.js"
import { readSignals, upgradedSignalIDs } from "./signal-store.js"

export const DIAGNOSTIC_DEFAULT_LIMIT = 50
export const DIAGNOSTIC_MAX_LIMIT = 200

export interface DiagnosticToolCall {
  readonly sessionID: string
  readonly turnID: string
  readonly callID: string
  readonly tool: string
  readonly status: "pending" | "running" | "completed" | "error"
  readonly ts: number
  readonly input?: unknown
  readonly output?: unknown
  readonly error?: unknown
}

export interface DiagnosticSessionSource {
  listToolCalls: (input: { sessionID?: string; maxMessages?: number }) => Promise<{
    calls: DiagnosticToolCall[]
    missingSessionIDs: string[]
  }>
}

export interface ToolInsightDiagnosticQuery {
  novelID?: string
  sessionID?: string
  tool?: string
  callID?: string
  evidenceID?: string
  fingerprint?: string
  since?: number
  until?: number
  cursor?: string
  limit?: number
  includeContent?: boolean
}

export interface ToolInsightDiagnosticEntry {
  id: string
  ts: number
  sessionID?: string
  turnID?: string
  callID?: string
  tool: string
  novelID?: string
  settlement: "pending" | "running" | "completed" | "error" | "unknown"
  disposition?: string
  errorCategory?: string
  errorSignature?: string
  occurrenceID?: string
  fingerprint?: string
  issue?: {
    fingerprint: string
    title: string
    organizeStatus: string
    classification: string
    failureKind?: string
    organizeError?: string | null
  }
  feedback?: Array<{
    signalID: string
    targetScope: string
    feedbackCategory: string
    clarificationRequired: boolean
    upgraded: boolean
  }>
  sessionMissing?: boolean
  content?: {
    input?: unknown
    output?: unknown
    error?: unknown
  }
}

export interface ToolInsightModelSource {
  agentModel?: { providerID: string; modelID: string }
  defaultModel?: { providerID: string; modelID: string }
  effectiveSource: "agent" | "default" | "unresolved"
}

export interface ToolInsightStatusSummary {
  root: string
  model: ToolInsightModelSource
  counts: {
    pending: number
    organized: number
    failed: number
    pendingEvidence: number
  }
  recentFailure?: {
    fingerprint: string
    title: string
    failureKind?: string
    organizeError?: string | null
    updatedAt: string
  }
}

const isEvidenceRecord = (entry: unknown): entry is ToolInsightEvidence =>
  isRecord(entry) && typeof entry.id === "string" && isRecord(entry.fields)

function readIssueMetas(paths: ToolInsightPaths): Map<string, ToolInsightIssueMeta> {
  const map = new Map<string, ToolInsightIssueMeta>()
  let names: string[] = []
  try {
    names = readdirSync(paths.issuesDir).filter((name) => name.endsWith(".md"))
  } catch {
    return map
  }
  for (const name of names) {
    let text: string
    try {
      text = readFileSync(toolInsightIssuePath(paths, name.slice(0, -3)), "utf-8")
    } catch {
      continue
    }
    const parsed = parseIssueDoc(text)
    if (!parsed.error) map.set(parsed.meta.fingerprint, parsed.meta)
  }
  return map
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf-8").toString("base64url")
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor === "") return 0
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8"))
    if (isRecord(parsed) && typeof parsed.offset === "number" && Number.isSafeInteger(parsed.offset) && parsed.offset >= 0) {
      return parsed.offset
    }
  } catch {}
  return 0
}

function toIssueSummary(meta: ToolInsightIssueMeta | undefined) {
  if (meta === undefined) return undefined
  return {
    fingerprint: meta.fingerprint,
    title: meta.title,
    organizeStatus: meta.organize_status,
    classification: meta.classification,
    ...(meta.failure_kind === undefined ? {} : { failureKind: meta.failure_kind }),
    ...(meta.organize_error === undefined ? {} : { organizeError: meta.organize_error }),
  }
}

export async function queryToolInsightDiagnostics(input: {
  paths: ToolInsightPaths
  projectDirectory: string
  source: DiagnosticSessionSource
  query: ToolInsightDiagnosticQuery
}): Promise<{ entries: ToolInsightDiagnosticEntry[]; nextCursor?: string; total: number }> {
  const { paths, projectDirectory, source, query } = input
  const limit = Math.min(DIAGNOSTIC_MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? DIAGNOSTIC_DEFAULT_LIMIT)))
  const offset = decodeCursor(query.cursor)
  const issues = readIssueMetas(paths)
  const signals = readSignals(paths)
  const upgraded = upgradedSignalIDs(paths)
  const bookCache = new Map<string, string | undefined>()
  const bookOf = async (sessionID: string | undefined): Promise<string | undefined> => {
    if (sessionID === undefined) return undefined
    if (!bookCache.has(sessionID)) bookCache.set(sessionID, await getNovelForSession(sessionID, projectDirectory))
    return bookCache.get(sessionID)
  }

  const allEvidence = readToolInsightJsonl(paths.evidence).entries.filter(isEvidenceRecord)
  const filteredEvidence: ToolInsightEvidence[] = []
  for (const record of allEvidence) {
    const fields = record.fields
    if (query.evidenceID !== undefined && record.id !== query.evidenceID) continue
    if (query.sessionID !== undefined && record.sessionID !== query.sessionID) continue
    if (query.callID !== undefined && record.callID !== query.callID) continue
    if (query.tool !== undefined && fields.tool !== query.tool) continue
    if (query.fingerprint !== undefined && fields.fingerprint !== query.fingerprint) continue
    if (query.since !== undefined && record.ts < query.since) continue
    if (query.until !== undefined && record.ts > query.until) continue
    if (query.novelID !== undefined && (await bookOf(record.sessionID)) !== query.novelID) continue
    filteredEvidence.push(record)
  }

  const needSessionScan =
    query.sessionID !== undefined || query.callID !== undefined || query.tool !== undefined || query.evidenceID === undefined
  const sessionResult = needSessionScan
    ? await source.listToolCalls({ ...(query.sessionID === undefined ? {} : { sessionID: query.sessionID }), maxMessages: 500 })
    : { calls: [], missingSessionIDs: [] }
  const callsByKey = new Map<string, DiagnosticToolCall>()
  for (const call of sessionResult.calls) callsByKey.set(`${call.sessionID}\u0000${call.callID}`, call)

  const matchedCalls = new Set<string>()
  const entries: ToolInsightDiagnosticEntry[] = []

  for (const record of filteredEvidence) {
    const fields = record.fields
    const key = record.sessionID !== undefined && record.callID !== undefined ? `${record.sessionID}\u0000${record.callID}` : undefined
    const call = key === undefined ? undefined : callsByKey.get(key)
    if (key !== undefined) matchedCalls.add(key)
    const fingerprint = typeof fields.fingerprint === "string" ? fields.fingerprint : undefined
    const novelID = await bookOf(record.sessionID)
    const entry: ToolInsightDiagnosticEntry = {
      id: `evidence:${record.id}`,
      ts: record.ts,
      ...(record.sessionID === undefined ? {} : { sessionID: record.sessionID }),
      ...(call?.turnID ?? record.turnID ? { turnID: call?.turnID ?? record.turnID } : {}),
      ...(record.callID === undefined ? {} : { callID: record.callID }),
      tool: typeof fields.tool === "string" ? fields.tool : (call?.tool ?? "unknown"),
      ...(novelID === undefined ? {} : { novelID }),
      settlement: call?.status ?? (record.callID === undefined ? "unknown" : "unknown"),
      ...(typeof fields.disposition === "string" ? { disposition: fields.disposition } : {}),
      ...(isRecord(fields.issue) && typeof fields.issue.errorCategory === "string"
        ? { errorCategory: fields.issue.errorCategory }
        : {}),
      ...(typeof fields.errorSignature === "string" ? { errorSignature: fields.errorSignature } : {}),
      ...(record.occurrenceID === undefined ? {} : { occurrenceID: record.occurrenceID }),
      ...(fingerprint === undefined ? {} : { fingerprint }),
      ...(toIssueSummary(fingerprint === undefined ? undefined : issues.get(fingerprint)) === undefined
        ? {}
        : { issue: toIssueSummary(issues.get(fingerprint!))! }),
      ...(record.sessionID !== undefined && record.callID !== undefined && call === undefined ? { sessionMissing: true } : {}),
      ...(query.includeContent === true && call !== undefined
        ? { content: { input: call.input, output: call.output, error: call.error } }
        : {}),
    }
    entries.push(entry)
  }

  // 无失败证据但命中筛选条件的会话工具调用（如成功或进行中调用）同样可诊断
  for (const call of sessionResult.calls) {
    const key = `${call.sessionID}\u0000${call.callID}`
    if (matchedCalls.has(key)) continue
    if (query.callID !== undefined && call.callID !== query.callID) continue
    if (query.tool !== undefined && call.tool !== query.tool) continue
    if (query.fingerprint !== undefined || query.evidenceID !== undefined) continue
    if (query.since !== undefined && call.ts < query.since) continue
    if (query.until !== undefined && call.ts > query.until) continue
    const novelID = await bookOf(call.sessionID)
    if (query.novelID !== undefined && novelID !== query.novelID) continue
    entries.push({
      id: `call:${call.sessionID}:${call.callID}`,
      ts: call.ts,
      sessionID: call.sessionID,
      turnID: call.turnID,
      callID: call.callID,
      tool: call.tool,
      ...(novelID === undefined ? {} : { novelID }),
      settlement: call.status,
      ...(query.includeContent === true ? { content: { input: call.input, output: call.output, error: call.error } } : {}),
    })
  }

  entries.sort((a, b) => (a.ts === b.ts ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.ts - b.ts))

  // 会话级反馈关联：按会话与时间范围挂接低噪声信号（不复制提示原文）
  const feedbackBySession = new Map<string, NonNullable<ToolInsightDiagnosticEntry["feedback"]>>()
  for (const signal of signals) {
    if (query.sessionID !== undefined && signal.sessionID !== query.sessionID) continue
    if (query.since !== undefined && signal.ts < query.since) continue
    if (query.until !== undefined && signal.ts > query.until) continue
    const list = feedbackBySession.get(signal.sessionID) ?? []
    list.push({
      signalID: signal.id,
      targetScope: signal.targetScope,
      feedbackCategory: signal.feedbackCategory,
      clarificationRequired: signal.clarification_required ?? false,
      upgraded: upgraded.has(signal.id),
    })
    feedbackBySession.set(signal.sessionID, list)
  }
  for (const entry of entries) {
    const feedback = entry.sessionID === undefined ? undefined : feedbackBySession.get(entry.sessionID)
    if (feedback !== undefined && feedback.length > 0) entry.feedback = feedback
  }

  const page = entries.slice(offset, offset + limit)
  const nextOffset = offset + page.length
  return {
    entries: page,
    ...(nextOffset < entries.length ? { nextCursor: encodeCursor(nextOffset) } : {}),
    total: entries.length,
  }
}

export async function getToolInsightStatus(input: {
  paths: ToolInsightPaths
  resolveModelSource: () => Promise<ToolInsightModelSource>
}): Promise<ToolInsightStatusSummary> {
  const issues = [...readIssueMetas(input.paths).values()]
  const counts = { pending: 0, organized: 0, failed: 0, pendingEvidence: 0 }
  for (const meta of issues) {
    if (meta.organize_status === "pending") counts.pending++
    else if (meta.organize_status === "organized") counts.organized++
    else counts.failed++
    counts.pendingEvidence += meta.pending_evidence_ids.length
  }
  const recentFailure = issues
    .filter((meta) => meta.organize_status === "failed")
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))[0]
  return {
    root: input.paths.root,
    model: await input.resolveModelSource(),
    counts,
    ...(recentFailure === undefined
      ? {}
      : {
          recentFailure: {
            fingerprint: recentFailure.fingerprint,
            title: recentFailure.title,
            ...(recentFailure.failure_kind === undefined ? {} : { failureKind: recentFailure.failure_kind }),
            organizeError: recentFailure.organize_error,
            updatedAt: recentFailure.updated_at,
          },
        }),
  }
}
