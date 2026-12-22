import type { RetrievedTechnique, TechniqueEntry, TechniqueUsageStats } from "./technique.js"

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

// ─── 两级选择（technique-selection-redesign）相关渲染 ───

export const GUIDANCE_BUDGET_TOKENS = 2000
export const GUIDANCE_MAX_CHARS = 3000

/** 技法池卡片（`read_technique_pool` 输出）：供 curator 精挑。 */
export function formatTechniquePoolCard(entry: TechniqueEntry, usage: TechniqueUsageStats): string {
  const scenes = entry.sceneTypes.length > 0 ? entry.sceneTypes.join("/") : "general"
  const when = entry.whenToUse?.trim() ? entry.whenToUse.trim() : "—"
  const tags = entry.problemTags && entry.problemTags.length > 0 ? entry.problemTags.join("、") : "—"
  const avg = usage.avgScore == null ? "—" : usage.avgScore.toFixed(2)
  const instruction = entry.instruction.length > 120 ? `${entry.instruction.slice(0, 120)}…` : entry.instruction
  return `- [${entry.id}] ${entry.name}｜场景：${scenes}｜适用：${when}｜问题标签：${tags}｜近20章：用${usage.usedCount}次·评${usage.feedbackCount}次·均分${avg}｜置信度：${entry.confidence.toFixed(2)}｜指令：${instruction}`
}

/** 已激活技法 id/名称清单（不展开原始指令卡）。 */
export function formatActivatedTechniqueList(entries: readonly TechniqueEntry[]): string[] {
  return entries.map((entry) => `- [${entry.id}] ${entry.name}`)
}

/**
 * 机械兜底 guidance：按场景分组、按相关度顺序累加要点，超过 3000 字符即截断并保留来源 id 说明。
 */
export function buildMechanicalGuidance(items: readonly RetrievedTechnique[], maxChars = GUIDANCE_MAX_CHARS): string {
  if (items.length === 0) return ""
  const groups = new Map<string, RetrievedTechnique[]>()
  for (const item of items) {
    const scene = item.matchedScenes && item.matchedScenes.length > 0 ? item.matchedScenes[0]! : "general"
    const list = groups.get(scene) ?? []
    list.push(item)
    groups.set(scene, list)
  }
  const lines: string[] = []
  const usedIds = new Set<string>()
  let total = 0
  let truncated = false
  for (const [scene, group] of groups) {
    const header = `【场景：${scene}】`
    if (total + header.length + 1 > maxChars) {
      truncated = true
      break
    }
    lines.push(header)
    total += header.length + 1
    for (const item of group) {
      const reason = item.matchReason ?? "相关度匹配"
      const line = `- ${item.entry.instruction}（来源：${item.entry.id}｜理由：${reason}）`
      if (total + line.length + 1 > maxChars) {
        truncated = true
        continue
      }
      lines.push(line)
      total += line.length + 1
      usedIds.add(item.entry.id)
    }
  }
  if (truncated) {
    const dropped = items.filter((item) => !usedIds.has(item.entry.id)).map((item) => item.entry.id)
    if (dropped.length > 0) {
      const note = `（已按相关度裁剪；未入要点来源：${dropped.join("、")}）`
      if (total + note.length + 1 <= maxChars) {
        lines.push(note)
      } else {
        lines.push(note.slice(0, Math.max(0, maxChars - total - 1)))
      }
    }
  }
  return lines.join("\n")
}

/** 确定性渲染结构化精挑要点为 guidance 文本（`- 要点（来源：id｜理由：reason）`）。 */
export function renderCurationGuidance(
  sections: ReadonlyArray<{ title: string; points: ReadonlyArray<{ text: string; ids: readonly string[]; reason: string }> }>,
): string {
  const lines: string[] = []
  for (const section of sections) {
    lines.push(`【${section.title.trim()}】`)
    for (const point of section.points) {
      lines.push(`- ${point.text.trim()}（来源：${point.ids.join("、")}｜理由：${point.reason.trim()}）`)
    }
  }
  return lines.join("\n")
}
