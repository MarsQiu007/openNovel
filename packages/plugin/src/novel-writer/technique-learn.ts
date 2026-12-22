import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs"
import { join } from "path"
import { filterTechniques } from "./technique-extract.js"
import { getDb, normalizeTechniqueEvidence, withTransaction, type Tx } from "./session-store.js"
import { normalizeTechnique } from "./technique-normalize.js"
import {
  upsertTechniqueTx,
  findTechniquesByNameTx,
  findTechniqueByIdTx,
  mergeTechniqueEvidenceTx,
  listTechniques,
  retrieveTechniques,
  retireTechniqueAsPromoted,
  listTechniqueEntriesForNovelTx,
} from "./technique-store.js"
import { applyP7Budget, formatTechniqueCandidate, formatTechniquesForPrompt } from "./technique-inject.js"
import { bigramSet, inferChapterSceneTypes, setSimilarity } from "./technique-retrieval.js"
import { CANONICAL_SCENE_TYPES, canonicalSceneIntersection } from "./technique.js"
import { recordMetricsBatch } from "./evaluate/metrics.js"
import type {
  TechniqueEntry,
  TechniqueLevel,
  TechniquePurpose,
  TechniqueScope,
  TechniqueStatus,
} from "./technique.js"

export interface SaveTechniqueInput {
  name: string
  principle: string
  instruction: string
  sceneTypes: string[]
  level: TechniqueLevel
  evidence: { sourceTitle: string; sourceLocation: string; excerpt: string; annotation: string }[]
  commonMisuse: string
  /** 内容性质（必填，无缺省）：general=通用写法；adult=成人内容。只影响召回闸门，不决定存储位置。 */
  scope: TechniqueScope
  whenToUse?: string
  problemTags?: string[]
  novelId?: string | null
}

export interface SaveTechniqueSimilarCandidate {
  technique_id: string
  name: string
  similarity: number
}

export type SaveTechniqueResult =
  | { action: "created"; technique_id: string; similar_candidates?: SaveTechniqueSimilarCandidate[] }
  | { action: "merged"; technique_id: string; matched_by: "explicit" | "name" | "similarity"; similarity?: number }
  | { action: "rejected"; reason: string }

/** 自动相似合并阈值（与检索去重口径一致）。 */
export const SIMILAR_MERGE_INSTRUCTION_THRESHOLD = 0.92
export const SIMILAR_MERGE_NAME_THRESHOLD = 0.5
/** 相似提示阈值（未达合并阈值但进入提示区的候选）。 */
export const SIMILAR_HINT_INSTRUCTION_THRESHOLD = 0.7
export const SIMILAR_HINT_NAME_THRESHOLD = 0.4
export const SIMILAR_CANDIDATE_LIMIT = 3

/**
 * save_technique 工具的核心逻辑：过滤 → 规范化 → 同名/显式合并 → 写入当前书籍库。
 * scope 只保留内容性质语义，不决定存储位置。
 */
export function preflightTechnique(
  input: SaveTechniqueInput,
): { readonly ok: true; readonly ready: TechniqueEntry } | { readonly ok: false; readonly reason: string } {
  // 性质判断是入库前的唯一人工/agent 判断点：工具层必填的刚性化兜底（防 JS 调用方绕过 schema）
  if (input.scope !== "general" && input.scope !== "adult") {
    return { ok: false, reason: "缺少必填的性质(scope)判断" }
  }
  // 复用提取管线的过滤规则：模糊指令黑名单、指令长度、必须有证据
  const filtered = filterTechniques([{ ...input }])
  if (filtered.length === 0) {
    return { ok: false, reason: "模糊指令或无证据" }
  }
  const entry = normalizeTechnique({
    ...filtered[0],
    whenToUse: input.whenToUse,
    problemTags: input.problemTags,
    novelId: input.novelId,
  })
  // 入库前证据规范化：缺 sourceTitle 按 sourceLocation 回填、其余补空串；不可修复的候选拒绝入库
  const normalized = normalizeTechniqueEvidence(entry.evidence)
  if (!normalized.ok) return { ok: false, reason: normalized.reason }
  return { ok: true, ready: { ...entry, evidence: normalized.evidence } }
}

/** 同步事务内技法写入核心：同名查找、证据合并与新建共用调用方事务。 */
export function saveTechniqueTx(
  tx: Tx,
  input: SaveTechniqueInput,
  mergeTargetId?: string,
  options?: { forceNew?: boolean; seed?: boolean },
): SaveTechniqueResult {
  const preflight = preflightTechnique(input)
  if (!preflight.ok) return { action: "rejected", reason: preflight.reason }
  const base = preflight.ready
  const ready =
    options?.seed === true
      ? { ...base, status: base.status === "verified" ? base.status : ("verified" as const), confidence: Math.max(base.confidence, 0.8) }
      : base

  if (mergeTargetId && options?.forceNew === true) {
    return { action: "rejected", reason: "merge_target_id 与 force_new 不能同时传入" }
  }

  const isInactive = (status: string): boolean => status === "archived" || status === "retired"
  const mergeMetadata = {
    whenToUse: ready.whenToUse,
    problemTags: ready.problemTags,
    sceneTypes: ready.sceneTypes,
    instruction: ready.instruction,
    principle: ready.principle,
    status: ready.status,
    confidence: ready.confidence,
  }

  if (mergeTargetId) {
    const target = findTechniqueByIdTx(tx, mergeTargetId, input.novelId)
    if (!target) return { action: "rejected", reason: "合并目标不存在或不属于当前书籍" }
    if (isInactive(target.status)) return { action: "rejected", reason: "合并目标已停用或归档，不能作为显式合并目标" }
    const ok = mergeTechniqueEvidenceTx(tx, mergeTargetId, ready.evidence, mergeMetadata)
    if (!ok) return { action: "rejected", reason: "合并目标不存在" }
    return { action: "merged", technique_id: mergeTargetId, matched_by: "explicit" }
  }

  const sameName = findTechniquesByNameTx(tx, ready.name, input.novelId).filter((entry) => !isInactive(entry.status))
  if (sameName.length > 0) {
    const target = sameName[0]!
    mergeTechniqueEvidenceTx(tx, target.id, ready.evidence, mergeMetadata)
    return { action: "merged", technique_id: target.id, matched_by: "name" }
  }

  if (options?.forceNew !== true) {
    const instructionBigrams = bigramSet(ready.instruction)
    const nameBigrams = bigramSet(ready.name)
    const candidates = listTechniqueEntriesForNovelTx(tx, input.novelId)
      .filter((entry) => !isInactive(entry.status))
      .map((entry) => ({
        entry,
        similarity: setSimilarity(instructionBigrams, bigramSet(entry.instruction)),
        nameSimilarity: setSimilarity(nameBigrams, bigramSet(entry.name)),
      }))
    const autoMerge = candidates
      .filter(
        (candidate) =>
          candidate.similarity >= SIMILAR_MERGE_INSTRUCTION_THRESHOLD &&
          candidate.nameSimilarity >= SIMILAR_MERGE_NAME_THRESHOLD,
      )
      .sort(
        (left, right) =>
          right.similarity - left.similarity ||
          right.nameSimilarity - left.nameSimilarity ||
          left.entry.id.localeCompare(right.entry.id),
      )[0]
    if (autoMerge) {
      mergeTechniqueEvidenceTx(tx, autoMerge.entry.id, ready.evidence, mergeMetadata)
      return {
        action: "merged",
        technique_id: autoMerge.entry.id,
        matched_by: "similarity",
        similarity: autoMerge.similarity,
      }
    }
    const similarCandidates = candidates
      .filter(
        (candidate) =>
          candidate.similarity >= SIMILAR_HINT_INSTRUCTION_THRESHOLD &&
          candidate.nameSimilarity >= SIMILAR_HINT_NAME_THRESHOLD,
      )
      .sort(
        (left, right) =>
          right.similarity - left.similarity ||
          right.nameSimilarity - left.nameSimilarity ||
          left.entry.id.localeCompare(right.entry.id),
      )
      .slice(0, SIMILAR_CANDIDATE_LIMIT)
      .map((candidate) => ({
        technique_id: candidate.entry.id,
        name: candidate.entry.name,
        similarity: Number(candidate.similarity.toFixed(4)),
      }))
    upsertTechniqueTx(tx, ready)
    return {
      action: "created",
      technique_id: ready.id,
      ...(similarCandidates.length > 0 ? { similar_candidates: similarCandidates } : {}),
    }
  }

  upsertTechniqueTx(tx, ready)
  return { action: "created", technique_id: ready.id }
}

export async function saveTechnique(
  input: SaveTechniqueInput,
  mergeTargetId: string | undefined,
  directory: string | null,
  options?: { forceNew?: boolean; seed?: boolean },
): Promise<SaveTechniqueResult> {
  const db = getDb(directory)
  return withTransaction(db, (tx) => saveTechniqueTx(tx, input, mergeTargetId, options))
}

export interface SearchTechniquesFilter {
  keyword?: string
  query?: string
  novelId?: string | null
  purpose?: TechniquePurpose
  sceneType?: string
  sceneTypes?: string[]
  contextText?: string
  level?: TechniqueLevel
  status?: TechniqueStatus
  limit?: number
  cursor?: string
  allowAdult?: boolean
  chapterOrder?: number
}

export type TechniqueSearchEmptyReason = "library_empty" | "filtered_out" | "no_relevant"

export interface TechniqueSearchResult {
  lines: string[]
  count: number
  matched: number
  total: number
  unverified: number
  nextCursor?: string
  emptyReason?: TechniqueSearchEmptyReason
  sceneCounts: Record<string, number>
  problemTagCounts: Array<{ tag: string; count: number }>
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url")
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    if (typeof parsed !== "object" || parsed === null || !("offset" in parsed)) return 0
    const offset = (parsed as { offset?: unknown }).offset
    return typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0
  } catch {
    return 0
  }
}

/** search_techniques 工具的核心逻辑（当前书籍库单源，自然语言问题检索 + 分页）。 */
export async function searchTechniques(
  filter: SearchTechniquesFilter,
  directory: string | null,
): Promise<TechniqueSearchResult> {
  const all = await listTechniques(directory, filter.novelId)
  // 停用/归档条目不参与默认检索（仅显式 status 过滤时可见），总数与空库判定只统计可检索条目
  const searchable = all.filter((entry) => entry.status !== "archived" && entry.status !== "retired")
  const offset = decodeCursor(filter.cursor)
  const limit = Math.max(1, Math.min(filter.limit ?? 10, 50))
  const queryText = (filter.query ?? filter.keyword ?? "").trim()
  const contextText = filter.contextText ?? (filter.query && filter.keyword ? filter.keyword : "")
  const sceneTypes =
    filter.sceneTypes ??
    (filter.sceneType !== undefined
      ? [filter.sceneType]
      : queryText.length > 0 || contextText.length > 0
        ? inferChapterSceneTypes(undefined, [queryText, contextText].filter(Boolean).join("\n"), undefined)
        : undefined)
  const retrievalBase = {
    novelId: filter.novelId,
    contextText,
    sceneType: filter.sceneType,
    sceneTypes,
    level: filter.level,
    purpose: filter.purpose,
    status: filter.status,
    allowAdult: filter.allowAdult,
  }
  const rankedAll = await retrieveTechniques(
    {
      ...retrievalBase,
      query: queryText || undefined,
      requireRelevance: queryText.length > 0,
      limit: Number.MAX_SAFE_INTEGER,
    },
    directory,
    filter.chapterOrder,
  )
  const page = rankedAll.slice(offset, offset + limit)
  const lines = page.map((item) => formatTechniqueCandidate(item))
  const nextOffset = offset + page.length
  const hasMore = page.length === limit && rankedAll.length > nextOffset
  let emptyReason: TechniqueSearchEmptyReason | undefined
  if (rankedAll.length === 0) {
    if (searchable.length === 0) {
      emptyReason = "library_empty"
    } else if (queryText.length === 0) {
      emptyReason = "filtered_out"
    } else {
      const pool = await retrieveTechniques(
        { ...retrievalBase, limit: 1, requireRelevance: false },
        directory,
        filter.chapterOrder,
      )
      emptyReason = pool.length > 0 ? "no_relevant" : "filtered_out"
    }
  }
  const sceneCounts: Record<string, number> = {}
  const problemTagMap = new Map<string, number>()
  for (const entry of all) {
    if (entry.status === "archived" || entry.status === "retired") continue
    if (filter.allowAdult !== true && entry.scope === "adult") continue
    const scenes = canonicalSceneIntersection(entry.sceneTypes)
    for (const scene of scenes.length > 0 ? scenes : ["general"]) {
      if (CANONICAL_SCENE_TYPES.includes(scene)) sceneCounts[scene] = (sceneCounts[scene] ?? 0) + 1
    }
    for (const tag of new Set((entry.problemTags ?? []).map((value) => value.trim()).filter(Boolean))) {
      problemTagMap.set(tag, (problemTagMap.get(tag) ?? 0) + 1)
    }
  }
  return {
    lines,
    count: page.length,
    matched: rankedAll.length,
    total: searchable.length,
    unverified: searchable.filter((entry) => entry.status === "unverified").length,
    sceneCounts,
    problemTagCounts: [...problemTagMap.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag))
      .slice(0, 20),
    ...(hasMore ? { nextCursor: encodeCursor(nextOffset) } : {}),
    ...(emptyReason ? { emptyReason } : {}),
  }
}

/**
 * confirm_techniques 兼容入口的纯格式化核心：只校验 id/预算并返回指导段。
 * 真正的激活集合写入与幂等计数由 activate_techniques/激活服务完成。
 */
export async function confirmTechniques(
  ids: string[],
  directory: string | null,
  options?: { novelId?: string | null; allowAdult?: boolean },
): Promise<{ section: string; injected: number; injected_ids: string[]; trimmed_ids: string[] }> {
  const all = await listTechniques(directory, options?.novelId)
  const wanted = new Set(ids)
  const picked = all
    .filter(
      (entry) =>
        wanted.has(entry.id) &&
        entry.status !== "archived" &&
        entry.status !== "retired" &&
        (options?.allowAdult === true || entry.scope !== "adult"),
    )
    .map((entry) => ({ entry, matchScore: entry.confidence }))
  if (picked.length === 0) return { section: "", injected: 0, injected_ids: [], trimmed_ids: [] }

  const budgeted = applyP7Budget(picked)
  const keptIds = new Set(budgeted.map((item) => item.entry.id))
  const trimmedIds = picked.map((item) => item.entry.id).filter((id) => !keptIds.has(id))
  // 自评价埋点：仅在格式化入口记录 P7 截断量；激活计数由 activate_techniques 负责。
  if (directory && trimmedIds.length > 0) {
    recordMetricsBatch(directory, [
      { domain: "c6-technique", key: "technique.p7.trimmed", delta: trimmedIds.length },
    ])
  }
  return {
    section: formatTechniquesForPrompt(budgeted),
    injected: budgeted.length,
    injected_ids: budgeted.map((t) => t.entry.id),
    trimmed_ids: trimmedIds,
  }
}

export type PromoteTechniqueResult =
  | { ok: true; technique_id: string; spec_path: string }
  | { ok: false; error: string }

/**
 * 晋升/固化通道（agent-memory-system §6 通道 3）：verified 技法固化进分层规范文件
 * （agent-instruction-layering 领地：`<project>/.novel/instructions/<layer>.md`），
 * 随后技法行 retired + promoted_from 留痕（不删行）。
 * 重复调用安全：规范文件已含该技法段落时跳过追加；状态门槛（仅 verified 可固化）
 * 使已 retired 的技法重复固化时报错，不会产生重复段落或状态回退。
 */
export async function promoteTechniqueToSpec(
  id: string,
  directory: string,
  layer = "book",
  novelId?: string | null,
): Promise<PromoteTechniqueResult> {
  const all = await listTechniques(directory, novelId)
  const entry = all.find((item) => item.id === id)
  if (!entry) return { ok: false, error: `技法不存在：${id.slice(0, 8)}` }

  const instructionsDir = join(directory, ".novel", "instructions")
  const specPath = join(instructionsDir, `${layer}.md`)
  const block = [
    `## 技法：${entry.name}`,
    "",
    `- 原则：${entry.principle}`,
    `- 指令：${entry.instruction}`,
    ...(entry.commonMisuse ? [`- 常见误用：${entry.commonMisuse}`] : []),
    "",
    `（自技法库固化，源技法 id=${entry.id}，confidence=${entry.confidence.toFixed(2)}）`,
    "",
  ].join("\n")

  // 先落规范文件，再流转状态机：文件写失败时技法保持 verified，不留半固化状态
  mkdirSync(instructionsDir, { recursive: true })
  const already = existsSync(specPath) && readFileSync(specPath, "utf-8").includes(`源技法 id=${entry.id}`)
  if (!already) appendFileSync(specPath, (existsSync(specPath) ? "\n" : "") + block, "utf-8")

  const retired = await retireTechniqueAsPromoted(entry.id, `.novel/instructions/${layer}.md`, directory)
  if (!retired.ok) return { ok: false, error: retired.error }
  return { ok: true, technique_id: entry.id, spec_path: `.novel/instructions/${layer}.md` }
}
