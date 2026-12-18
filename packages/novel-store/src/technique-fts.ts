import { sql } from "drizzle-orm"
import type { Db } from "./index.js"
import type { Tx } from "./tx.js"

/** 技法全文索引的源字段；索引只作为检索加速层，写失败不得回滚技法正文写入。 */
export interface TechniqueFtsSource {
  id: string
  novelId?: string | null
  name: string
  principle: string
  instruction: string
  commonMisuse?: string | null
  whenToUse?: string | null
  problemTags?: readonly string[] | string | null
  sceneTypes?: readonly string[]
  evidence?: ReadonlyArray<{ excerpt?: string; annotation?: string }> | string | null
}

function normalizeProblemTags(value: TechniqueFtsSource["problemTags"]): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  if (typeof value !== "string" || value.trim().length === 0) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : []
  } catch {
    return []
  }
}

function buildTechniqueFtsText(source: TechniqueFtsSource): string {
  const rawEvidence = Array.isArray(source.evidence)
    ? source.evidence
    : typeof source.evidence === "string" && source.evidence.trim().length > 0
      ? parseEvidence(source.evidence)
      : []
  const evidence = rawEvidence
    .flatMap((item) => [item.excerpt ?? "", item.annotation ?? ""])
    .filter((item) => item.trim().length > 0)
  return [
    source.name,
    source.principle,
    source.instruction,
    source.commonMisuse ?? "",
    source.whenToUse ?? "",
    ...normalizeProblemTags(source.problemTags),
    ...(source.sceneTypes ?? []),
    ...evidence,
  ]
    .filter((item) => item.length > 0)
    .join(" ")
}

function parseEvidence(raw: string): ReadonlyArray<{ excerpt?: string; annotation?: string }> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is { excerpt?: string; annotation?: string } =>
        typeof item === "object" && item !== null && !Array.isArray(item),
    )
  } catch {
    return []
  }
}

export function replaceTechniqueFtsRow(db: Db | Tx, source: TechniqueFtsSource): void {
  try {
    db.run(sql`DELETE FROM technique_fts WHERE technique_id = ${source.id}`)
    db.run(
      sql`INSERT INTO technique_fts (novel_id, technique_id, text) VALUES (
        ${source.novelId ?? ""},
        ${source.id},
        ${buildTechniqueFtsText(source)}
      )`,
    )
  } catch {
    // FTS5 不可用或索引表尚未迁移时回退到技法表字段匹配，不阻断技法写入。
  }
}

export function deleteTechniqueFtsRow(db: Db | Tx, techniqueId: string): void {
  try {
    db.run(sql`DELETE FROM technique_fts WHERE technique_id = ${techniqueId}`)
  } catch {
    // 索引不作为业务事实来源，删除失败不阻断技法行删除。
  }
}
