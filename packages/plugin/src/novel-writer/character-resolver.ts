/**
 * 角色统一身份解析（import-continuation-consistency D7）：
 * 按「UUID → 归一化正式名 → 称谓别名唯一命中」解析同一人物，
 * 别名被多个角色共享时返回歧义，绝不静默任选或重复新建。
 */
import { eq } from "drizzle-orm"
import {
  CharacterTable,
  normalizeCharacterName,
  parseCharacterAliases,
  parseCharacterProfile,
  type Db,
} from "./session-store.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export type CharacterIdentityRow = {
  id: string
  name: string
  profile?: string | null
}

export type CharacterResolution<T extends CharacterIdentityRow> =
  | { status: "resolved"; character: T }
  | { status: "ambiguous"; candidates: T[] }
  | { status: "not_found" }

/** 从设定/工具入参中提取显式别名（支持字符串或字符串数组，以及 profile.extensions 内的别名）。 */
export function collectIncomingAliases(data: Record<string, unknown>): string[] {
  const out: string[] = []
  const push = (value: unknown) => {
    if (typeof value === "string") out.push(value)
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string") out.push(item)
    }
  }
  push(data.aliases)
  if (isRecord(data.profile) && isRecord(data.profile.extensions)) {
    push(data.profile.extensions.aliases)
    push(data.profile.extensions["称谓"])
  }
  return out
}

/** 在候选角色集合中按正式名/称谓别名解析唯一角色。 */
export function resolveCharacterByNameOrAlias<T extends CharacterIdentityRow>(
  characters: readonly T[],
  rawName: string,
): CharacterResolution<T> {
  const raw = rawName.trim()
  if (!raw) return { status: "not_found" }
  const byId = characters.find((c) => c.id === raw)
  if (byId) return { status: "resolved", character: byId }

  const norm = normalizeCharacterName(raw)
  if (!norm) return { status: "not_found" }
  const byFormalName = characters.filter((c) => normalizeCharacterName(c.name) === norm)
  if (byFormalName.length === 1) return { status: "resolved", character: byFormalName[0] }
  if (byFormalName.length > 1) return { status: "ambiguous", candidates: byFormalName }

  const byAlias = characters.filter((c) =>
    parseCharacterAliases(parseCharacterProfile(c.profile), c.name).some((alias) => normalizeCharacterName(alias) === norm),
  )
  if (byAlias.length === 1) return { status: "resolved", character: byAlias[0] }
  if (byAlias.length > 1) return { status: "ambiguous", candidates: byAlias }
  return { status: "not_found" }
}

/** 从数据库加载本书角色并按正式名/别名解析。 */
export function resolveNovelCharacterByNameOrAlias(
  db: Db,
  novelId: string,
  rawName: string,
): CharacterResolution<typeof CharacterTable.$inferSelect> {
  const characters = db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelId)).all()
  return resolveCharacterByNameOrAlias(characters, rawName)
}

/**
 * 构建「归一化正式名 + 归一化别名 → 角色 ID 列表」索引（供批量关系引用解析）。
 * 同一角色同时以正式名和别名命中同一键时去重。
 */
export function buildCharacterNameAliasIndex(
  characters: ReadonlyArray<CharacterIdentityRow>,
): Map<string, string[]> {
  const index = new Map<string, string[]>()
  const add = (key: string, id: string) => {
    if (!key) return
    const list = index.get(key) ?? []
    if (!list.includes(id)) list.push(id)
    index.set(key, list)
  }
  for (const c of characters) {
    const profile = parseCharacterProfile(c.profile)
    add(normalizeCharacterName(c.name), c.id)
    for (const alias of parseCharacterAliases(profile, c.name)) {
      add(normalizeCharacterName(alias), c.id)
    }
  }
  return index
}
