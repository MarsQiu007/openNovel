/**
 * 角色同指候选分析（character-identity-analysis）：
 * 在「不自动合并」的前提下，对准备新增的角色与既有角色做确定性同人线索比对，
 * 供建档前守卫（save_novel_settings / manage_characters / 候选收件箱 / observer 状态提交）、
 * 去重工具候选报告（deduplicate_characters）与导入收尾对账共用。
 */
import {
  normalizeCharacterName,
  parseCharacterAliases,
  parseCharacterProfile,
} from "./session-store.js"

export type CharacterIdentityCandidateKind =
  | "shared_alias"
  | "same_ref_clue"
  | "description_mention"
  | "name_containment"
  | "relationship_overlap"
  | "qualified_address"

export type CharacterIdentityCandidate = {
  characterId: string
  characterName: string
  kind: CharacterIdentityCandidateKind
  strength: "strong" | "weak"
  reason: string
}

export type CharacterIdentityRow = {
  id: string
  name: string
  description: string
  profile?: string | null
  role?: string
}

export type RelationshipEdge = { charAId: string; charBId: string; type: string }

export type CharacterIdentityInput = {
  candidate: { name: string; description?: string; aliases?: string[] }
  existing: ReadonlyArray<CharacterIdentityRow>
  existingRelationships?: ReadonlyArray<RelationshipEdge>
  /** 候选作为端点的批内/已知关系（otherCharacterId 已解析到既有角色 ID） */
  candidateRelationships?: ReadonlyArray<{ otherCharacterId: string; type: string }>
}

const SAME_REF_CLUE_PATTERN = /(本名|原名|即|也就是)/

/** 只对通常具有排他性的亲属/婚恋关系做关系重叠推断，避免「多徒弟」「多朋友」误报泛滥。 */
const EXCLUSIVE_RELATION_TYPE_PATTERN = /(母|父|妻|夫|情侣|恋人|配偶|未婚|兄|姐|弟|妹)/

const QUALIFIED_ADDRESS_SUFFIXES = [
  "母亲", "父亲", "妈妈", "爸爸", "老师", "教师", "医生", "大夫", "掌柜", "老板", "店主",
  "师傅", "师父", "先生", "小姐", "少爷", "夫人", "太太", "阿姨", "叔叔", "伯伯", "婶婶",
  "哥哥", "姐姐", "弟弟", "妹妹", "儿子", "女儿", "妻子", "丈夫",
]

const ROLE_SYNONYMS: Record<string, string[]> = {
  老师: ["老师", "教师", "教书", "授课", "班主任"],
  教师: ["教师", "老师", "教书", "授课"],
  医生: ["医生", "大夫", "医师"],
  大夫: ["大夫", "医生", "医师"],
  掌柜: ["掌柜", "老板", "店主"],
  老板: ["老板", "掌柜", "店主"],
  店主: ["店主", "掌柜", "老板"],
  师傅: ["师傅", "师父"],
  师父: ["师父", "师傅"],
}

function normalizedAliases(row: CharacterIdentityRow): string[] {
  return parseCharacterAliases(parseCharacterProfile(row.profile), row.name)
    .map(normalizeCharacterName)
    .filter(Boolean)
}

function buildRelationshipIndex(relationships: ReadonlyArray<RelationshipEdge>): Map<string, Map<string, string>> {
  const index = new Map<string, Map<string, string>>()
  const link = (self: string, other: string, type: string) => {
    const byOther = index.get(self) ?? new Map<string, string>()
    byOther.set(other, type)
    index.set(self, byOther)
  }
  for (const rel of relationships) {
    if (!rel.type || rel.charAId === rel.charBId) continue
    link(rel.charAId, rel.charBId, rel.type)
    link(rel.charBId, rel.charAId, rel.type)
  }
  return index
}

/**
 * 对「准备新建的角色」与既有角色做确定性同指候选分析。
 * - strong（阻止直接建档）：描述含「本名/原名/即/也就是」同指线索并提及对方；
 * - weak（警告但不阻断）：共享别名、描述提及对方、名称包含+描述互证、排他关系重叠、限定称谓匹配。
 */
export function findCharacterIdentityCandidates(input: CharacterIdentityInput): CharacterIdentityCandidate[] {
  const candName = normalizeCharacterName(input.candidate.name)
  const candDesc = (input.candidate.description ?? "").trim()
  const candAliases = (input.candidate.aliases ?? []).map(normalizeCharacterName).filter(Boolean)
  if (!candName) return []

  const relByChar = buildRelationshipIndex(input.existingRelationships ?? [])
  const byId = new Map<string, CharacterIdentityCandidate>()
  const add = (
    row: CharacterIdentityRow,
    kind: CharacterIdentityCandidateKind,
    strength: "strong" | "weak",
    reason: string,
  ) => {
    const existing = byId.get(row.id)
    if (!existing) {
      byId.set(row.id, { characterId: row.id, characterName: row.name, kind, strength, reason })
      return
    }
    if (strength === "strong") existing.strength = "strong"
    if (!existing.reason.includes(reason)) existing.reason = `${existing.reason}；${reason}`
  }

  const suffix = QUALIFIED_ADDRESS_SUFFIXES.find((s) => candName.endsWith(s) && candName.length > s.length)
  const qualifiedPrefix = suffix ? candName.slice(0, -suffix.length).trim() : ""
  const qualifiedLimit = qualifiedPrefix.length >= 2
    ? input.existing.find((c) => normalizeCharacterName(c.name) === qualifiedPrefix || normalizedAliases(c).includes(qualifiedPrefix))
    : undefined

  for (const row of input.existing) {
    const exName = normalizeCharacterName(row.name)
    const exDesc = (row.description ?? "").trim()
    if (!exName || exName === candName) continue
    const exAliases = normalizedAliases(row)
    const exKeys = [exName, ...exAliases].filter(Boolean)

    // 1) 共享别名（strong）：新角色登记的称谓已是既有角色名称/别名
    const sharedAlias = candAliases.find((alias) => exKeys.includes(alias))
    if (sharedAlias) {
      add(row, "shared_alias", "weak", `新角色登记的称谓「${sharedAlias}」已是既有角色「${row.name}」的名称或别名`)
    }

    // 2) 描述互提：同指线索 / 普通提及
    const exMentionedInCand =
      candDesc.length > 0 &&
      (candDesc.includes(row.name) || exAliases.some((alias) => alias.length >= 2 && candDesc.includes(alias)))
    const candMentionedInEx =
      exDesc.length > 0 &&
      (exDesc.includes(input.candidate.name.trim()) || candAliases.some((alias) => alias.length >= 2 && exDesc.includes(alias)))
    if (exMentionedInCand || candMentionedInEx) {
      const clueWord = candDesc.match(SAME_REF_CLUE_PATTERN)?.[0] ?? exDesc.match(SAME_REF_CLUE_PATTERN)?.[0]
      if (clueWord) {
        add(row, "same_ref_clue", "strong", `描述含同指线索「${clueWord}」并提及对方（候选「${input.candidate.name}」/既有「${row.name}」）`)
      } else {
        add(row, "description_mention", "weak", `描述提及对方（候选「${input.candidate.name}」/既有「${row.name}」）`)
      }
    }

    // 3) 名称包含 + 描述互证
    if (
      candName.length >= 2 &&
      exName.length >= 2 &&
      (candName.includes(exName) || exName.includes(candName)) &&
      (exMentionedInCand || candMentionedInEx)
    ) {
      add(
        row,
        "name_containment",
        "weak",
        `名称互相包含且描述互证（${candName.includes(exName) ? `${exName} ⊂ ${candName}` : `${candName} ⊂ ${exName}`}）`,
      )
    }

    // 4) 限定称谓匹配（如「大国母亲」「安老师」）
    if (suffix) {
      if (qualifiedLimit && qualifiedLimit.id !== row.id) {
        const relType = relByChar.get(row.id)?.get(qualifiedLimit.id)
        if (relType) {
          add(
            row,
            "qualified_address",
            "weak",
            `称谓「${input.candidate.name}」以既有角色「${qualifiedLimit.name}」为限定，且「${row.name}」与「${qualifiedLimit.name}」有「${relType}」关系`,
          )
        }
      } else if (qualifiedPrefix.length === 1 && exName.startsWith(qualifiedPrefix)) {
        const synonyms = ROLE_SYNONYMS[suffix] ?? [suffix]
        if (synonyms.some((word) => exDesc.includes(word))) {
          add(row, "qualified_address", "weak", `称谓「${input.candidate.name}」与既有角色「${row.name}」同姓且描述涉及「${suffix}」`)
        }
      }
    }
  }

  for (const rel of input.candidateRelationships ?? []) {
    if (!rel.type || !EXCLUSIVE_RELATION_TYPE_PATTERN.test(rel.type)) continue
    for (const row of input.existing) {
      if (relByChar.get(row.id)?.get(rel.otherCharacterId) === rel.type) {
        const otherName = input.existing.find((c) => c.id === rel.otherCharacterId)?.name ?? rel.otherCharacterId
        add(row, "relationship_overlap", "weak", `与既有角色「${otherName}」均有「${rel.type}」关系`)
      }
    }
  }

  return [...byId.values()].sort((a, b) =>
    a.strength === b.strength ? a.characterName.localeCompare(b.characterName) : a.strength === "strong" ? -1 : 1,
  )
}

export type CharacterPairCandidate = {
  id: string
  name: string
  other_id: string
  other_name: string
  reason: string
  role: string
  description: string
  other_role: string
  other_description: string
}

/**
 * 全书角色两两同指候选扫描（deduplicate_characters 报告与导入收尾对账共用）。
 * 仅报告不合并；limit 默认 30，避免大角色表产生过长候选列表。
 */
export function findCharacterPairCandidates(
  characters: ReadonlyArray<CharacterIdentityRow>,
  relationships: ReadonlyArray<RelationshipEdge>,
  limit = 30,
): CharacterPairCandidate[] {
  const out: CharacterPairCandidate[] = []
  if (characters.length < 2) return out
  const relByChar = buildRelationshipIndex(relationships)
  const relationsOf = (id: string) =>
    [...(relByChar.get(id)?.entries() ?? [])].map(([otherCharacterId, type]) => ({ otherCharacterId, type }))
  const aliasList = (row: CharacterIdentityRow) => parseCharacterAliases(parseCharacterProfile(row.profile), row.name)
  // 每个角色对全书做一次同指分析（限定称谓需要完整的既有角色列表才能定位限定词角色）
  const byCandidate = new Map<string, CharacterIdentityCandidate[]>()
  for (const character of characters) {
    byCandidate.set(
      character.id,
      findCharacterIdentityCandidates({
        candidate: { name: character.name, description: character.description, aliases: aliasList(character) },
        existing: characters,
        existingRelationships: relationships,
        candidateRelationships: relationsOf(character.id),
      }),
    )
  }
  for (let i = 0; i < characters.length && out.length < limit; i++) {
    for (let j = i + 1; j < characters.length && out.length < limit; j++) {
      const a = characters[i]
      const b = characters[j]
      if (normalizeCharacterName(a.name) === normalizeCharacterName(b.name)) continue
      const fromA = (byCandidate.get(a.id) ?? []).filter((candidate) => candidate.characterId === b.id)
      const fromB = (byCandidate.get(b.id) ?? []).filter((candidate) => candidate.characterId === a.id)
      const reasons = [...new Set([...fromA, ...fromB].map((candidate) => candidate.reason))]
      if (reasons.length === 0) continue
      out.push({
        id: a.id,
        name: a.name,
        other_id: b.id,
        other_name: b.name,
        reason: reasons.join("；"),
        role: a.role ?? "",
        description: a.description,
        other_role: b.role ?? "",
        other_description: b.description,
      })
    }
  }
  return out
}
