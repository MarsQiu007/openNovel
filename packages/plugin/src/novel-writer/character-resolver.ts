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

/**
 * 裸泛称/泛性称谓词典（角色命名契约）：不得作为角色正式名，只能作为称谓别名或身份未明候选。
 * 仅匹配归一化后完全相等的裸词；带限定词的特定化称谓（大国母亲、安老师、王掌柜）不在词典内。
 */
const GENERIC_ADDRESS_TERMS = new Set([
  // 亲属称谓
  "母亲", "父亲", "妈妈", "爸爸", "老妈", "老爸", "妈", "爸", "儿子", "女儿", "孩子",
  "哥哥", "姐姐", "弟弟", "妹妹", "哥", "姐", "弟", "妹", "爷爷", "奶奶", "外公", "外婆",
  "姥爷", "姥姥", "叔叔", "阿姨", "舅舅", "姑姑", "婶婶", "伯伯", "嫂子", "姐夫", "妹夫",
  "妻子", "丈夫", "老婆", "老公", "媳妇", "师父", "师傅", "师娘", "师母", "师兄", "师姐",
  "师弟", "师妹", "徒弟", "孙子", "孙女", "外孙", "外孙女", "侄子", "侄女", "岳父", "岳母",
  // 职业/身份称谓
  "老师", "教师", "先生", "医生", "大夫", "护士", "掌柜", "老板", "店主", "小二", "店小二",
  "伙计", "司机", "警察", "捕快", "官员", "皇帝", "皇后", "太子", "公主", "将军", "士兵",
  "丫鬟", "管家", "仆人", "学生", "同学", "校长", "村长", "镇长", "县长", "知府", "县令",
  "少爷", "小姐", "夫人", "老爷", "太太", "老太爷", "老太太",
  // 泛称/泛指人物
  "那人", "那个人", "这人", "这个人", "此人", "男人", "女人", "老人", "老者", "少年",
  "少女", "男子", "女子", "年轻人", "中年人", "陌生人", "黑衣人", "白衣人", "路人",
])

const GENERIC_ADDRESS_PATTERN = /^(?:那|这|该|此)(?:个|名|位)?(?:人|男人|女人|男子|女子|老人|老者|少年|少女|孩子|姑娘|小伙)$/

/** 是否为不得作为角色正式名的裸泛称（如「母亲」「老师」「那人」；「大国母亲」「安老师」不算）。 */
export function isGenericAddressTerm(name: string): boolean {
  const normalized = normalizeCharacterName(name)
  if (!normalized) return false
  return GENERIC_ADDRESS_TERMS.has(normalized) || GENERIC_ADDRESS_PATTERN.test(normalized)
}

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
