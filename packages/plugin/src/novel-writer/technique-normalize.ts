import type { TechniqueEntry, TechniqueStatus } from "./technique.js"
import { isTechniqueLevel, toCanonicalSceneTypes } from "./technique.js"

export interface NormalizeOptions {
  seed?: boolean
}

export function normalizeTechnique(
  partial: Partial<TechniqueEntry>,
  options?: NormalizeOptions,
): TechniqueEntry {
  const now = Date.now()
  const whenToUse = typeof partial.whenToUse === "string" ? partial.whenToUse.trim() : ""
  const problemTags = Array.isArray(partial.problemTags)
    ? [...new Set(partial.problemTags.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.trim()).filter((tag) => tag.length > 0))]
    : []
  return {
    id: partial.id ?? `tech_${now}_${Math.random().toString(36).slice(2, 8)}`,
    name: partial.name ?? "未命名技法",
    principle: partial.principle ?? "",
    instruction: partial.instruction ?? "",
    sceneTypes: toCanonicalSceneTypes(partial.sceneTypes),
    level: partial.level !== undefined && isTechniqueLevel(partial.level) ? partial.level : "paragraph",
    evidence: partial.evidence ?? [],
    commonMisuse: partial.commonMisuse ?? "",
    whenToUse,
    problemTags,
    confidence: partial.confidence ?? (options?.seed ? 0.8 : 0.5),
    status: (partial.status ?? (options?.seed ? "verified" : "unverified")) as TechniqueStatus,
    scope: partial.scope === "adult" ? "adult" : "general",
    embedding: partial.embedding ?? null,
    usageCount: partial.usageCount ?? 0,
    lastUsedAt: partial.lastUsedAt ?? null,
    createdAt: partial.createdAt ?? now,
    updatedAt: partial.updatedAt ?? now,
    novelId: partial.novelId ?? null,
  }
}
