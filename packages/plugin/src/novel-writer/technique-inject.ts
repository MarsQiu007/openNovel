import type { RetrievedTechnique } from "./technique.js"

const TECHNIQUE_BUDGET_TOKENS = 1000

function techniqueTokens(t: RetrievedTechnique): number {
  return Math.ceil(
    (
      t.entry.name.length +
      t.entry.instruction.length +
      (t.entry.whenToUse?.length ?? 0) +
      (t.entry.commonMisuse?.length ?? 0)
    ) / 1.5,
  )
}

/** 以 1000 token 预算贪心保留；超长条目跳过并继续尝试后续较短条目。 */
export function trimTechniquesToBudget(
  techniques: readonly RetrievedTechnique[],
  options?: { preserveOrder?: boolean },
): { kept: RetrievedTechnique[]; trimmed: RetrievedTechnique[] } {
  const ordered = options?.preserveOrder
    ? [...techniques]
    : [...techniques].sort((a, b) => b.matchScore - a.matchScore)
  let total = 0
  const kept: RetrievedTechnique[] = []
  const trimmed: RetrievedTechnique[] = []

  for (const t of ordered) {
    const tokens = techniqueTokens(t)
    if (total + tokens > TECHNIQUE_BUDGET_TOKENS) {
      trimmed.push(t)
      continue
    }
    total += tokens
    kept.push(t)
  }

  return { kept, trimmed }
}

export function applyP7Budget(techniques: RetrievedTechnique[]): RetrievedTechnique[] {
  return trimTechniquesToBudget(techniques).kept
}

export function formatTechniquesForPrompt(techniques: RetrievedTechnique[]): string {
  if (techniques.length === 0) return ""
  return `## 写作技法指导\n\n${formatTechniqueGuidanceLines(techniques).join("\n")}`
}

/** "写作技法指导"段落的正文行（不含标题），供快照注入段与 formatTechniquesForPrompt 共用 */
export function formatTechniqueGuidanceLines(techniques: RetrievedTechnique[]): string[] {
  if (techniques.length === 0) return []
  const lines = techniques.flatMap((t, i) => {
    const block = [`${i + 1}. ${t.entry.name}`]
    if (t.entry.whenToUse?.trim()) block.push(`   适用：${t.entry.whenToUse.trim()}`)
    block.push(`   做法：${t.entry.instruction}`)
    if (t.entry.commonMisuse?.trim()) block.push(`   避免：${t.entry.commonMisuse.trim()}`)
    return block
  })
  return ["以下是和当前场景匹配的写作技法，写作时酌情参考：", "", ...lines]
}

/**
 * shadow mode 候选报告：每行携带 id/name/instruction，
 * 供 pipeline 步骤 2.5 报告与 auditor 调 record_technique_feedback 引用。
 */
export function formatTechniquesForShadow(techniques: RetrievedTechnique[]): string[] {
  return techniques.map((t) => {
    const conf = t.entry.confidence.toFixed(2)
    const reason = t.matchReason ? `｜${t.matchReason}` : ""
    const when = t.entry.whenToUse?.trim() ? `｜适用：${t.entry.whenToUse.trim()}` : ""
    return `- [${t.entry.id}] ${t.entry.name}（置信度:${conf}${reason}${when}）：${t.entry.instruction}`
  })
}

/** 按需搜索使用的紧凑候选卡（不重复堆长证据，详情由 read_technique 返回）。 */
export function formatTechniqueCandidate(t: RetrievedTechnique, maxInstruction = 120): string {
  const conf = t.entry.confidence.toFixed(2)
  const reason = t.matchReason ? `｜${t.matchReason}` : ""
  const when = t.entry.whenToUse?.trim() ? `｜适用：${t.entry.whenToUse.trim()}` : ""
  return `- [${t.entry.id}] ${t.entry.name}（${t.entry.status}/${conf}${reason}${when}）：${t.entry.instruction.slice(0, maxInstruction)}`
}
