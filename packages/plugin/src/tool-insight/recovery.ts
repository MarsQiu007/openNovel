/**
 * 失败归因只读预览（tool-insight-trustworthy-loop 任务 2.3）：
 * 确认前只读取问题文档构造目标快照与最大模型请求数，不修改 pending、代次或队列。
 */
import { readdirSync, readFileSync } from "node:fs"
import { toolInsightIssuePath, type ToolInsightPaths } from "@opennovel-ai/novel-store"
import { parseIssueDoc, type ToolInsightIssueMeta } from "./issue-doc.js"

/** 单指纹单次确认的最大模型尝试次数（首次 + 1 次临时故障退避） */
export const MAX_ATTEMPTS_PER_FINGERPRINT = 2

export interface ToolInsightRecoveryTarget {
  fingerprint: string
  title: string
  tool: string
  failureKind: string | null
  organizeError: string | null
  pendingCount: number
}

export interface ToolInsightRecoveryPreview {
  targets: ToolInsightRecoveryTarget[]
  totalFingerprints: number
  maxModelRequests: number
}

export function readFailedIssueMetas(paths: ToolInsightPaths, fingerprints?: readonly string[]): ToolInsightIssueMeta[] {
  const selected = fingerprints === undefined ? undefined : new Set(fingerprints)
  let names: string[] = []
  try {
    names = readdirSync(paths.issuesDir).filter((name) => name.endsWith(".md"))
  } catch {
    return []
  }
  return names
    .flatMap((name) => {
      let text: string
      try {
        text = readFileSync(toolInsightIssuePath(paths, name.slice(0, -3)), "utf-8")
      } catch {
        return []
      }
      const parsed = parseIssueDoc(text)
      return parsed.error ? [] : [parsed.meta]
    })
    .filter((meta) => meta.organize_status === "failed" && (selected === undefined || selected.has(meta.fingerprint)))
    .sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0))
}

export function previewFailedRecovery(paths: ToolInsightPaths, fingerprints?: readonly string[]): ToolInsightRecoveryPreview {
  const targets = readFailedIssueMetas(paths, fingerprints).map((meta) => ({
    fingerprint: meta.fingerprint,
    title: meta.title,
    tool: meta.tool,
    failureKind: meta.failure_kind ?? null,
    organizeError: meta.organize_error,
    pendingCount: meta.pending_evidence_ids.length,
  }))
  return {
    targets,
    totalFingerprints: targets.length,
    maxModelRequests: targets.length * MAX_ATTEMPTS_PER_FINGERPRINT,
  }
}
