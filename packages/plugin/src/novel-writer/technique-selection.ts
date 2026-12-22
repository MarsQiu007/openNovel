/**
 * 技法两级选择（technique-selection-redesign）公共逻辑：
 * 章节上下文解析 / context_hash / 结构化精挑校验 / 全库算法兜底。
 */
import { createHash } from "crypto"
import { and, eq } from "drizzle-orm"
import { ChapterTable, getDb, resolveChapterOutline } from "./session-store.js"
import { compileSceneChecklist } from "./scene-constraints.js"
import { resolveBookContentNature, resolveChapterContentNature } from "./technique-nature.js"
import { inferChapterSceneTypes, hasSubstantiveSignal } from "./technique-retrieval.js"
import { ACTIVATION_LIMIT, activateTechniqueSet, type ActivateTechniqueSetResult } from "./technique-activation.js"
import { retrieveTechniques } from "./technique-store.js"
import { buildMechanicalGuidance, GUIDANCE_MAX_CHARS, renderCurationGuidance } from "./technique-inject.js"
import type { RetrievedTechnique, TechniqueActivationPurpose, TechniquePurpose } from "./technique.js"
import { recordMetrics } from "./evaluate/metrics.js"

export interface TechniqueContextInfo {
  novelId: string
  chapterNumber: number
  chapterId: string | null
  chapterTitle: string | undefined
  chapterOutline: string
  sceneChecklist: string | null
  focus: string | undefined
  contentNature: "general" | "adult"
  allowAdult: boolean
  queryText: string
  contextText: string
  sceneTypes: string[]
  contextHash: string
}

/** 上下文指纹（章纲/场景清单/标题/focus/content_nature）：供池记录复用判定。 */
export function buildTechniqueContextHash(parts: {
  title: string
  outline: string
  sceneChecklist: string
  focus: string
  contentNature: string
}): string {
  return createHash("sha1")
    .update([parts.title, parts.outline, parts.sceneChecklist, parts.focus, parts.contentNature].join("\u0000"))
    .digest("hex")
}

/** 解析当前章节的技法上下文（与 recall 的检索上下文同源；供池抽样与兜底共用）。 */
export async function resolveTechniqueContext(input: {
  novelId: string
  chapterNumber: number
  purpose: TechniquePurpose
  focus?: string
  contentNature?: string
  directory?: string | null
}): Promise<TechniqueContextInfo> {
  const db = getDb(input.directory)
  const [chapter] = db
    .select({ id: ChapterTable.id, title: ChapterTable.title, content: ChapterTable.content })
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, input.novelId), eq(ChapterTable.order, input.chapterNumber)))
    .limit(1)
    .all()
  const resolvedOutline = await resolveChapterOutline(input.novelId, input.chapterNumber, input.directory)
  const chapterOutline = resolvedOutline?.outline ?? ""
  const sceneChecklist = chapterOutline ? compileSceneChecklist(chapterOutline) : null
  const contentNature = resolveChapterContentNature(input.contentNature)
  const allowAdult =
    (await resolveBookContentNature(input.directory, input.novelId)) === "adult" && contentNature === "adult"
  const currentContent = chapter?.content ?? ""
  const focus = input.focus?.trim()
  const queryText =
    input.purpose === "revise"
      ? [focus, currentContent.slice(-2000)].filter(Boolean).join("\n") || chapterOutline.trim() || ""
      : focus || chapterOutline.trim() || ""
  const contextText =
    input.purpose === "revise"
      ? [focus ?? "", chapterOutline, currentContent.slice(-4000)].filter(Boolean).join("\n")
      : chapterOutline
  const sceneOutline =
    input.purpose === "revise"
      ? [chapterOutline, currentContent.slice(-4000), focus ?? ""].filter(Boolean).join("\n")
      : chapterOutline
  const sceneTypes = inferChapterSceneTypes(chapter?.title, sceneOutline, sceneChecklist)
  const contextHash = buildTechniqueContextHash({
    title: chapter?.title ?? "",
    outline: chapterOutline,
    sceneChecklist: sceneChecklist ?? "",
    focus: focus ?? "",
    contentNature,
  })
  return {
    novelId: input.novelId,
    chapterNumber: input.chapterNumber,
    chapterId: chapter?.id ?? null,
    chapterTitle: chapter?.title,
    chapterOutline,
    sceneChecklist,
    focus,
    contentNature,
    allowAdult,
    queryText,
    contextText,
    sceneTypes,
    contextHash,
  }
}

export interface TechniqueCurationPoint {
  text: string
  ids: string[]
  reason: string
}

export interface TechniqueCurationSection {
  title: string
  points: TechniqueCurationPoint[]
}

export type TechniqueCurationValidation =
  | { ok: true; ids: string[]; guidance: string }
  | { ok: false; reason: string }

/** 结构化精挑校验（工具代码执行）：池内 id、数量、要点结构、覆盖与 3000 字符上限。 */
export function validateTechniqueCuration(input: {
  ids: readonly string[]
  sections: readonly TechniqueCurationSection[]
  poolIds: readonly string[]
  relevantIds: readonly string[]
}): TechniqueCurationValidation {
  const ids = [...new Set(input.ids.map((id) => id.trim()).filter((id) => id.length > 0))]
  if (ids.length > ACTIVATION_LIMIT) return { ok: false, reason: `selected_ids 数量 ${ids.length} 超过上限 ${ACTIVATION_LIMIT}` }
  const pool = new Set(input.poolIds)
  const outside = ids.find((id) => !pool.has(id))
  if (outside) return { ok: false, reason: `selected_ids 含池外技法：${outside.slice(0, 8)}` }
  if (ids.length < 8 && input.relevantIds.length >= 8) {
    return {
      ok: false,
      reason: `池内达到实质相关信号的候选有 ${input.relevantIds.length} 条，selected_ids 至少应选 8 条`,
    }
  }
  if (ids.length === 0) {
    if (input.sections.length > 0) return { ok: false, reason: "selected_ids 为空时 sections 必须为空" }
    return { ok: true, ids: [], guidance: "" }
  }
  if (input.sections.length === 0) return { ok: false, reason: "sections 不能为空" }
  const allowed = new Set(ids)
  const covered = new Set<string>()
  for (const [sectionIndex, section] of input.sections.entries()) {
    if (!section.title?.trim()) return { ok: false, reason: `sections[${sectionIndex}].title 不能为空` }
    for (const [pointIndex, point] of section.points.entries()) {
      if (!point.text?.trim()) {
        return { ok: false, reason: `sections[${sectionIndex}].points[${pointIndex}].text 不能为空` }
      }
      if (!point.reason?.trim()) {
        return { ok: false, reason: `sections[${sectionIndex}].points[${pointIndex}].reason 不能为空` }
      }
      if (!Array.isArray(point.ids) || point.ids.length === 0) {
        return { ok: false, reason: `sections[${sectionIndex}].points[${pointIndex}].ids 不能为空` }
      }
      for (const rawId of point.ids) {
        const id = rawId.trim()
        if (!allowed.has(id)) {
          return { ok: false, reason: `要点引用了不在 selected_ids 内的 id：${id.slice(0, 8)}` }
        }
        covered.add(id)
      }
    }
  }
  const missing = ids.filter((id) => !covered.has(id))
  if (missing.length > 0) {
    return { ok: false, reason: `以下入选技法未被任何要点引用：${missing.map((id) => id.slice(0, 8)).join("、")}` }
  }
  const guidance = renderCurationGuidance(input.sections)
  if (guidance.length > GUIDANCE_MAX_CHARS) {
    return { ok: false, reason: `渲染后的 guidance 超过 ${GUIDANCE_MAX_CHARS} 字符上限（${guidance.length}）` }
  }
  return { ok: true, ids, guidance }
}

/** 全库算法兜底：统一检索取达到实质相关信号的前 20 条（不足 8 如实少给）。 */
export async function selectFallbackTechniques(input: {
  novelId: string
  chapterNumber: number
  purpose: TechniqueActivationPurpose
  context: TechniqueContextInfo
  directory?: string | null
}): Promise<RetrievedTechnique[]> {
  const ranked = await retrieveTechniques(
    {
      novelId: input.novelId,
      query: input.context.queryText,
      contextText: input.context.contextText,
      sceneTypes: input.context.sceneTypes,
      purpose: input.purpose,
      allowAdult: input.context.allowAdult,
      limit: 200,
    },
    input.directory,
    input.chapterNumber,
  )
  return ranked.filter(hasSubstantiveSignal).slice(0, ACTIVATION_LIMIT)
}

/** 兜底激活：全库检索 → 机械分组 guidance → activateTechniqueSet(auto_fallback)。 */
export async function applyTechniqueFallbackActivation(input: {
  novelId: string
  chapterId: string
  chapterNumber: number
  purpose: TechniqueActivationPurpose
  context: TechniqueContextInfo
  directory?: string | null
}): Promise<ActivateTechniqueSetResult & { guidance: string }> {
  const candidates = await selectFallbackTechniques({
    novelId: input.novelId,
    chapterNumber: input.chapterNumber,
    purpose: input.purpose,
    context: input.context,
    directory: input.directory,
  })
  const guidance = buildMechanicalGuidance(candidates)
  const result = await activateTechniqueSet(
    {
      novelId: input.novelId,
      chapterId: input.chapterId,
      purpose: input.purpose,
      ids: candidates.map((item) => item.entry.id),
      mode: "replace",
      channel: "auto_fallback",
      allowAdult: input.context.allowAdult,
      guidance,
    },
    input.directory ?? null,
  )
  if (result.ok && input.directory) {
    recordMetrics(input.directory, {
      domain: "c6-technique",
      key: "technique.fallback",
      delta: 1,
      chapter: input.chapterNumber,
    })
    if (candidates.length > 0) {
      recordMetrics(input.directory, {
        domain: "c6-technique",
        key: "technique.retrieved",
        delta: candidates.length,
        chapter: input.chapterNumber,
      })
    }
  }
  return { ...result, guidance }
}
