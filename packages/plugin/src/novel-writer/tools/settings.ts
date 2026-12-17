/**
 * settings 域写作工具（V2 版，查询半域）。从 novel-writer.ts 机械转换，
 * 窗口期 V1 入口保留同名 zod 版；execute 函数体与 V1 逐字一致。
 */
import { and, asc, eq, like, or } from "drizzle-orm"
import { Schema } from "effect"
import { parseStyleRules, parseStyleAnchors, STYLE_ANCHOR_HEADER, styleAnchorLine } from "../context.js"
import {
  getDb,
  CHARACTER_PROFILE_DIMENSIONS,
  CharacterTable,
  ForeshadowingTable,
  normalizeStyleRules,
  mergeCharacterAliases,
  normalizeCharacterName,
  parseCharacterAliases,
  parseCharacterProfile,
  PlotThreadTable,
  RelationshipTable,
  serializeCharacterProfile,
  STYLE_RULES_FORMAT_HINT,
  StyleGuideTable,
  VolumeTable,
  WorldEntryTable,
} from "../session-store.js"
import { archiveDescription, normalizeStyleGuideData, scanReferences } from "../state-commit.js"
import { CHARACTER_PROFILE_DIMENSION_LABELS, profileShapeError } from "../profile-ops.js"
import { applyImpact, buildImpactReport, planImpact, type ImpactReport } from "../setting-impact.js"
import { SETTING_TEXT_FIELDS } from "../setting-review-candidates.js"
import { normalizeSettingText, SETTING_TEXT_FORMAT_RULE, settingTextFormatError } from "../setting-text.js"
import { validateWorldCategory, WORLD_ENTRY_CATEGORY_HINT } from "../world-category.js"
import { defineTool } from "../../v2/effect/tool.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { SETTING_ENTITY_TYPES, resolveCharRef, resolveNovelId, searchSnippet } from "./shared.js"
import {
  buildCharacterNameAliasIndex,
  collectIncomingAliases,
  isGenericAddressTerm,
  resolveCharacterByNameOrAlias,
} from "../character-resolver.js"
import { findCharacterIdentityCandidates } from "../character-identity.js"

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** 写入前整批结构预检：只拦截字段类型/结构错误并给出精确路径，业务规则仍由原执行流程处理。 */
function validateSettingStructures(settings: ReadonlyArray<{ type: string; data: Record<string, unknown> }>): string[] {
  const errors: string[] = []
  const checkString = (index: number, type: string, data: Record<string, unknown>, field: string, required: boolean) => {
    const value = data[field]
    if (value === undefined && !required) return
    if (typeof value !== "string" || (required && value.trim().length === 0))
      errors.push(`settings[${index}]（${type}）.${field} 必须是${required ? "非空" : ""}字符串`)
  }
  for (const [index, setting] of settings.entries()) {
    const { type, data } = setting
    if (!isPlainRecord(data)) {
      errors.push(`settings[${index}]（${type}）.data 必须是对象`)
      continue
    }
    switch (type) {
      case "character":
        checkString(index, type, data, "name", true)
        checkString(index, type, data, "ref", false)
        checkString(index, type, data, "role", false)
        checkString(index, type, data, "description", false)
        if (data.profile !== undefined && !isPlainRecord(data.profile))
          errors.push(`settings[${index}]（character）.profile 必须是对象`)
        break
      case "world_entry":
        checkString(index, type, data, "category", true)
        checkString(index, type, data, "title", true)
        checkString(index, type, data, "content", true)
        break
      case "plot_thread":
        checkString(index, type, data, "title", true)
        checkString(index, type, data, "description", false)
        checkString(index, type, data, "status", false)
        checkString(index, type, data, "priority", false)
        break
      case "foreshadowing":
        checkString(index, type, data, "content", true)
        checkString(index, type, data, "state", false)
        if (data.planted_chapter_id !== undefined && data.planted_chapter_id !== null && typeof data.planted_chapter_id !== "string")
          errors.push(`settings[${index}]（foreshadowing）.planted_chapter_id 必须是字符串或 null`)
        break
      case "style_guide":
        for (const field of ["tone", "pov", "tense", "基调", "视角", "时态"]) checkString(index, type, data, field, false)
        for (const field of ["rules", "规则"]) {
          const value = data[field]
          if (value !== undefined && typeof value !== "string" && !Array.isArray(value) && !isPlainRecord(value))
            errors.push(`settings[${index}]（style_guide）.${field} 必须是字符串、数组或对象`)
        }
        break
      case "volume":
        checkString(index, type, data, "title", true)
        checkString(index, type, data, "summary", false)
        if (data.order !== undefined && (typeof data.order !== "number" && typeof data.order !== "string" || !Number.isFinite(Number(data.order))))
          errors.push(`settings[${index}]（volume）.order 必须是有限数值`)
        break
      case "relationship":
        checkString(index, type, data, "type", true)
        checkString(index, type, data, "description", false)
        for (const field of ["char_a_ref", "char_a_id", "char_a_name", "char_b_ref", "char_b_id", "char_b_name"]) checkString(index, type, data, field, false)
        if (!data.char_a_ref && !data.char_a_id && !data.char_a_name) errors.push(`settings[${index}]（relationship）.char_a_ref、char_a_id 或 char_a_name 至少提供一个`)
        if (!data.char_b_ref && !data.char_b_id && !data.char_b_name) errors.push(`settings[${index}]（relationship）.char_b_ref、char_b_id 或 char_b_name 至少提供一个`)
        break
    }
  }
  return errors
}

const CharacterProfileInputSchema = Schema.StructWithRest(
  Schema.Struct({
    appearance: Schema.optional(Schema.String).annotate({ description: "身体特征" }),
    speech: Schema.optional(Schema.String).annotate({ description: "说话习惯" }),
    tone: Schema.optional(Schema.String).annotate({ description: "语气" }),
    personality: Schema.optional(Schema.String).annotate({ description: "个性" }),
    mannerism: Schema.optional(Schema.String).annotate({ description: "习惯动作" }),
    extensions: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
      description: "自定义 KV；aliases/称谓等别名也可在此登记",
    }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const CharacterSettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String.annotate({ description: "角色正式名（必填）" }),
    ref: Schema.optional(Schema.String).annotate({ description: "本批次关系引用用的本地键" }),
    role: Schema.optional(Schema.String).annotate({ description: "角色定位，如主角/配角/反派" }),
    description: Schema.optional(Schema.String).annotate({ description: "角色描述" }),
    aliases: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])).annotate({
      description: "同一人物的其他称谓，字符串或字符串数组",
    }),
    profile: Schema.optional(CharacterProfileInputSchema).annotate({ description: "角色档案对象" }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const WorldEntrySettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    category: Schema.String.annotate({ description: "世界观分类（必填，使用标准分类）" }),
    title: Schema.String.annotate({ description: "条目标题（必填）" }),
    content: Schema.String.annotate({ description: "条目正文（必填，纯文本，段落间用空行分隔）" }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const PlotThreadSettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    title: Schema.String.annotate({ description: "剧情线标题（必填）" }),
    description: Schema.optional(Schema.String).annotate({ description: "剧情线描述" }),
    status: Schema.optional(Schema.String).annotate({ description: "状态，如 active/open/closed" }),
    priority: Schema.optional(Schema.String).annotate({ description: "优先级字符串：high/medium/low" }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const ForeshadowingSettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    content: Schema.String.annotate({ description: "伏笔内容（必填，必须放在 data.content 内）" }),
    state: Schema.optional(Schema.String).annotate({ description: "状态，如 planted/hinted/resolved/abandoned" }),
    planted_chapter_id: Schema.optional(Schema.Union([Schema.String, Schema.Null])).annotate({ description: "埋设章节 ID" }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const OptionalResourceValueSchema = Schema.Union([
  Schema.String,
  Schema.Array(Schema.Unknown),
  Schema.Record(Schema.String, Schema.Unknown),
])

const StyleGuideSettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    tone: Schema.optional(Schema.String).annotate({ description: "基调" }),
    pov: Schema.optional(Schema.String).annotate({ description: "视角" }),
    tense: Schema.optional(Schema.String).annotate({ description: "时态" }),
    基调: Schema.optional(Schema.String),
    视角: Schema.optional(Schema.String),
    时态: Schema.optional(Schema.String),
    rules: Schema.optional(OptionalResourceValueSchema).annotate({ description: "风格规则，字符串/数组/对象" }),
    规则: Schema.optional(OptionalResourceValueSchema),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const VolumeSettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    title: Schema.String.annotate({ description: "卷标题（必填）" }),
    summary: Schema.optional(Schema.String).annotate({ description: "卷摘要" }),
    order: Schema.optional(Schema.Union([Schema.Number, Schema.String])).annotate({ description: "卷序号" }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const RelationshipSettingDataSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String.annotate({ description: "关系类型（必填）" }),
    description: Schema.optional(Schema.String).annotate({ description: "关系描述" }),
    char_a_ref: Schema.optional(Schema.String).annotate({ description: "角色 A 本地引用键" }),
    char_a_id: Schema.optional(Schema.String).annotate({ description: "角色 A 的 UUID 或正式名/唯一别名" }),
    char_a_name: Schema.optional(Schema.String).annotate({ description: "角色 A 姓名/称谓" }),
    char_b_ref: Schema.optional(Schema.String).annotate({ description: "角色 B 本地引用键" }),
    char_b_id: Schema.optional(Schema.String).annotate({ description: "角色 B 的 UUID 或正式名/唯一别名" }),
    char_b_name: Schema.optional(Schema.String).annotate({ description: "角色 B 姓名/称谓" }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

const SettingInputSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literals(["character"]), data: CharacterSettingDataSchema }),
  Schema.Struct({ type: Schema.Literals(["world_entry"]), data: WorldEntrySettingDataSchema }),
  Schema.Struct({ type: Schema.Literals(["plot_thread"]), data: PlotThreadSettingDataSchema }),
  Schema.Struct({ type: Schema.Literals(["foreshadowing"]), data: ForeshadowingSettingDataSchema }),
  Schema.Struct({ type: Schema.Literals(["style_guide"]), data: StyleGuideSettingDataSchema }),
  Schema.Struct({ type: Schema.Literals(["volume"]), data: VolumeSettingDataSchema }),
  Schema.Struct({ type: Schema.Literals(["relationship"]), data: RelationshipSettingDataSchema }),
])

export const settingsTools = {
  save_novel_settings: defineTool({
    description:
      '批量保存小说设定到数据库。architect agent 专用：将世界观/伏笔/剧情线索/风格指南/角色/卷/关系等设定持久化。settings 为结构化数组，每项形如 {"type":"world_entry","data":{"title":"...","content":"..."}}。支持类型：character/world_entry/plot_thread/foreshadowing/style_guide/volume/relationship。style_guide 为单条覆盖写入（已存在则更新，否则插入）。character 先于 relationship 处理：character 可带 ref 字段（本地引用键），relationship 通过 char_a_ref/char_b_ref 引用已插入角色；也兼容 char_a_id/char_b_id 传 UUID 或姓名（同名歧义时需用 ref）。各类型 data 字段：style_guide={tone 基调,pov 视角,tense 时态,rules 写作规则（扁平字符串映射：值需为标量，嵌套对象按 父.子 展平、数组按索引展平）}；character={name,role,description,aliases 可选称谓别名（字符串或数组，登记同一人物的其他称呼，如 ["大国母亲","安老师"]）,profile 可选档案对象（{appearance 身体特征,speech 说话习惯,tone 语气,personality 个性,mannerism 习惯动作,extensions 自定义KV}，值限字符串，整包替换语义）}；world_entry={category,title,content}；content 必须用 \\n\\n 按主题分段，每段约 80–220 字，任一段超过 600 字必须继续分段；plot_thread={title,description,status,priority}；foreshadowing={content,state,planted_chapter_id}；volume={title,summary,order}；relationship={char_a_ref/char_a_id/char_a_name,char_b_ref/char_b_id/char_b_name,type,description}（姓名支持正式名或唯一称谓别名）。\n\n' + SETTING_TEXT_FORMAT_RULE,
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      settings: Schema.Array(SettingInputSchema).annotate({
        description:
          '结构化设定数组，如 [{"type":"character","data":{"ref":"protagonist","name":"陆沉","role":"主角"}},{"type":"relationship","data":{"char_a_ref":"protagonist","char_b_ref":"antagonist","type":"宿敌","description":"..."}}]',
      }),
      allow_new_category: Schema.optional(
        Schema.Boolean.annotate({
          description: `world_entry 专用：允许使用标准列表之外的分类。${WORLD_ENTRY_CATEGORY_HINT}`,
        }),
      ),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      if (Object.prototype.hasOwnProperty.call(args, "settings_json"))
        throw toolFailure("param_error", "旧参数 settings_json 已废弃，请直接传入结构化 settings 数组。")
      const structureErrors = validateSettingStructures(args.settings)
      if (structureErrors.length > 0)
        throw toolFailure("param_error", `设定结构校验失败，未修改数据：\n${structureErrors.join("\n")}`)
      const settings = args.settings.map((setting) => ({
        ...setting,
        data: Object.fromEntries(
          Object.entries(setting.data).map(([field, value]) => [
            field,
            typeof value === "string" && (SETTING_TEXT_FIELDS[setting.type] ?? []).includes(field)
              ? normalizeSettingText(value)
              : value,
          ]),
        ),
      }))
      const textErrors = settings.flatMap((setting, index) =>
        (SETTING_TEXT_FIELDS[setting.type] ?? []).flatMap((field) => {
          const error = settingTextFormatError(setting.data?.[field], setting.type, field)
          return error ? [`第${index}条（${setting.type}.${field}）：${error}`] : []
        }),
      )
      if (textErrors.length > 0) {
        throw toolFailure("param_error", `设定文本格式校验失败：\n${textErrors.join("\n")}`)
      }
      // Phase 1: 先插入所有 character，构建 ref->id 和 name->id[] 映射。
      // 预加载本书全部既有角色（含称谓别名），使仅提交 relationship 的跨批次调用也能解析到既有角色。
      const allCharacters: Array<{ id: string; name: string; role: string; description: string; profile: string | null }> = await db
        .select({ id: CharacterTable.id, name: CharacterTable.name, role: CharacterTable.role, description: CharacterTable.description, profile: CharacterTable.profile })
        .from(CharacterTable)
        .where(eq(CharacterTable.novel_id, novelId))
        .all()
      const existingRelationships = db
        .select({ charAId: RelationshipTable.char_a_id, charBId: RelationshipTable.char_b_id, type: RelationshipTable.type })
        .from(RelationshipTable)
        .where(eq(RelationshipTable.novel_id, novelId))
        .all()
      // 批内关系线索：本批 relationship 若以候选角色为端点，解析其另一端点用于同指关系重叠分析
      const batchPartnerRelationships = (charName: string): Array<{ otherCharacterId: string; type: string }> => {
        const normalizedName = normalizeCharacterName(charName)
        const partners: Array<{ otherCharacterId: string; type: string }> = []
        for (const setting of settings) {
          if (setting.type !== "relationship") continue
          const rawA = setting.data.char_a_name ?? setting.data.char_a_id
          const rawB = setting.data.char_b_name ?? setting.data.char_b_id
          const a = typeof rawA === "string" ? rawA : ""
          const b = typeof rawB === "string" ? rawB : ""
          const type = typeof setting.data.type === "string" ? setting.data.type : ""
          if (!type || !a || !b) continue
          const otherRaw =
            normalizeCharacterName(a) === normalizedName ? b : normalizeCharacterName(b) === normalizedName ? a : ""
          if (!otherRaw) continue
          const other = resolveCharacterByNameOrAlias(allCharacters, otherRaw)
          if (other.status === "resolved") partners.push({ otherCharacterId: other.character.id, type })
        }
        return partners
      }
      const refToId = new Map<string, string>()
      const nameToIds = buildCharacterNameAliasIndex(allCharacters)
      let count = 0
      const errors: string[] = []
      const warnings: string[] = []
      const impactIntents: { entityType: string; entityId: string; field: string; oldValue: string; newValue: string; reason: string }[] = []

      for (const [i, s] of settings.entries()) {
        if (s.type !== "character") continue
        try {
          const d = s.data
          const name = normalizeCharacterName(String(d.name ?? ""))
          if (!name) {
            errors.push(`第${i}条（character）：角色名不能为空`)
            continue
          }
          // 档案（character-profile）：data.profile 结构化对象，写入边界序列化一次；
          // 校验失败报错该条但不带档案落库，不阻断同批其余设定
          let profileError: string | undefined
          if (d.profile !== undefined) {
            profileError = profileShapeError(d.profile, "profile")
            if (profileError) {
              errors.push(`第${i}条（character「${name}」）：${profileError}`)
            }
          }
          // 同人异称统一解析：归一化正式名或唯一别名命中即复用既有角色，共享别名报歧义不新建
          const resolution = resolveCharacterByNameOrAlias(allCharacters, name)
          if (resolution.status === "ambiguous") {
            errors.push(`第${i}条（character「${name}」）：该名称/称谓同时匹配 ${resolution.candidates.length} 个既有角色（${resolution.candidates.map((c) => c.name).join("、")}），存在歧义，请先合并重复角色`)
            continue
          }
          const existing = resolution.status === "resolved" ? resolution.character : undefined
          if (!existing && isGenericAddressTerm(name)) {
            errors.push(
              `第${i}条（character「${name}」）：泛称不能作为角色正式名；请改用本名、代号或特定化称谓（如「大国母亲」「安老师」），或将其登记为既有角色的 aliases`,
            )
            continue
          }

          // 别名属于人物身份键：无论整包替换还是增量更新，均保留既有别名并合并新称谓
          let nextProfile = existing ? parseCharacterProfile(existing.profile) : {}
          if (d.profile !== undefined && !profileError) {
            nextProfile = mergeCharacterAliases(
              parseCharacterProfile(JSON.stringify(d.profile)),
              existing?.name ?? name,
              existing ? parseCharacterAliases(nextProfile, existing.name) : [],
            )
          }
          const incomingAliases = collectIncomingAliases(d)
          if (incomingAliases.length > 0) {
            nextProfile = mergeCharacterAliases(nextProfile, existing?.name ?? name, incomingAliases)
          }
          const profileChanged = serializeCharacterProfile(nextProfile) !== (existing?.profile ?? "")
          const profileJson = profileChanged ? serializeCharacterProfile(nextProfile) : undefined

          let id: string
          const requestedDesc = String(d.description ?? "")
          // 落库生效的描述：更新分支 description 缺省时保留原描述，
          // 批量建档可能只补档案，不该把描述抹空并误触压缩拦截
          const effectiveDesc = existing && d.description === undefined ? existing.description : requestedDesc
          if (!existing) {
            const identityCandidates = findCharacterIdentityCandidates({
              candidate: { name, description: requestedDesc, aliases: incomingAliases },
              existing: allCharacters,
              existingRelationships,
              candidateRelationships: batchPartnerRelationships(name),
            })
            const strong = identityCandidates.filter((candidate) => candidate.strength === "strong")
            if (strong.length > 0) {
              errors.push(
                `第${i}条（character「${name}」）：疑似与既有角色「${strong[0].characterName}」同指（${strong[0].reason}）；如为同一人请复用既有正式名并把「${name}」写入 aliases，如确为不同角色请改用本名或代号区分`,
              )
              continue
            }
            for (const candidate of identityCandidates) {
              warnings.push(`第${i}条（character「${name}」）疑似与既有角色「${candidate.characterName}」同指：${candidate.reason}`)
            }
          }
          if (existing) {
            id = existing.id
            const oldDesc = existing.description
            if (oldDesc !== effectiveDesc) impactIntents.push({ entityType: "character", entityId: id, field: "description", oldValue: oldDesc, newValue: effectiveDesc, reason: `角色「${existing.name}」描述批量更新` })
            if (oldDesc.length > 0 && effectiveDesc.length < oldDesc.length * 0.5) {
              errors.push(
                `角色「${existing.name}」新描述(${effectiveDesc.length}字)比旧描述(${oldDesc.length}字)短超过一半，已跳过更新保留原文`,
              )
              count++
              const ref = d.ref ? String(d.ref) : ""
              if (ref) refToId.set(ref, id)
              continue
            }
            if (oldDesc.length > 0 && effectiveDesc.length < oldDesc.length) {
              await archiveDescription(ctx.directory, novelId, "character", id, oldDesc, effectiveDesc)
            }
            await db
              .update(CharacterTable)
              .set({
                role: typeof d.role === "string" && d.role.trim() ? d.role : existing.role,
                description: effectiveDesc,
                ...(profileJson !== undefined ? { profile: profileJson } : {}),
              })
              .where(eq(CharacterTable.id, id))
              .run()
            if (profileJson !== undefined) existing.profile = profileJson
            if (effectiveDesc !== oldDesc) existing.description = effectiveDesc
          } else {
            id = crypto.randomUUID()
            const role = String(d.role ?? "")
            await db
              .insert(CharacterTable)
              .values({
                id,
                novel_id: novelId,
                name,
                role,
                description: effectiveDesc,
                ...(profileJson !== undefined ? { profile: profileJson } : {}),
              })
              .run()
            allCharacters.push({ id, name, role, description: effectiveDesc, profile: profileJson ?? "" })
          }
          for (const key of buildCharacterNameAliasIndex([{ id, name, profile: profileJson ?? existing?.profile ?? "" }]).keys()) {
            const list = nameToIds.get(key) ?? []
            if (!list.includes(id)) list.push(id)
            nameToIds.set(key, list)
          }
          count++
          const ref = d.ref ? String(d.ref) : ""
          if (ref) refToId.set(ref, id)
          await scanReferences(db, novelId, "character", id, "description", effectiveDesc)
        } catch (err) {
          errors.push(`第${i}条：${err instanceof Error ? err.message : String(err)}`)
        }
      }

      // Phase 2: 插入其余类型；relationship 通过 resolveCharRef 解析角色引用
      for (const [i, s] of settings.entries()) {
        if (s.type === "character") continue
        try {
          const d = s.data
          switch (s.type) {
            case "world_entry": {
              const category = String(d.category ?? "")
              const categoryError = validateWorldCategory(category)
              if (categoryError && !args.allow_new_category) {
                errors.push(`第${i}条（world_entry「${String(d.title ?? "")}」）：${categoryError}`)
                break
              }
              await db
                .insert(WorldEntryTable)
                .values({
                  id: crypto.randomUUID(),
                  novel_id: novelId,
                  category,
                  title: String(d.title ?? ""),
                  content: String(d.content ?? ""),
                })
                .run()
              count++
              break
            }
            case "plot_thread":
              await db
                .insert(PlotThreadTable)
                .values({
                  id: crypto.randomUUID(),
                  novel_id: novelId,
                  title: String(d.title ?? ""),
                  status: String(d.status ?? "open"),
                  priority: String(d.priority ?? "medium"),
                  description: String(d.description ?? ""),
                })
                .run()
              count++
              break
            case "foreshadowing":
              await db
                .insert(ForeshadowingTable)
                .values({
                  id: crypto.randomUUID(),
                  novel_id: novelId,
                  content: String(d.content ?? ""),
                  state: String(d.state ?? "planted"),
                  planted_chapter_id: d.planted_chapter_id ? String(d.planted_chapter_id) : null,
                })
                .run()
              count++
              break
            case "style_guide": {
              // 兼容中英文键名：agent 可能从 check 输出的中文展示反推格式
              const normalized = normalizeStyleGuideData(d)
              if (!normalized) {
                errors.push(`第${i}条：style_guide 数据中未找到任何有效字段（支持 tone/基调, pov/视角, tense/时态, rules/规则）`)
                break
              }
              // 非空规则无法归一化时整体拒绝该条（tone/pov/tense 也不写入，不产生部分成功）
              let rules: Record<string, string> = {}
              if (normalized.rules !== undefined) {
                const result = normalizeStyleRules(normalized.rules)
                if (result.unnormalizable) {
                  errors.push(`第${i}条：规则无法归一化（${STYLE_RULES_FORMAT_HINT}）`)
                  break
                }
                rules = result.rules
              }
              // 单条覆盖语义用 update-if-exists / insert-if-not 实现：单条 SQL 原子，
              // 失败时旧数据仍在；不允许先删后插（insert 失败会丢失原有风格指南）
              const [existingSg] = await db
                .select({ id: StyleGuideTable.id })
                .from(StyleGuideTable)
                .where(eq(StyleGuideTable.novel_id, novelId))
                .limit(1)
                .all()
              if (existingSg) {
                impactIntents.push({ entityType: "style", entityId: novelId, field: "style_guide", oldValue: "", newValue: JSON.stringify(normalized), reason: "文风指南更新" })
                await db
                  .update(StyleGuideTable)
                  .set({
                    rules,
                    tone: normalized.tone,
                    pov: normalized.pov,
                    tense: normalized.tense,
                  })
                  .where(eq(StyleGuideTable.id, existingSg.id))
                  .run()
              } else {
                await db
                  .insert(StyleGuideTable)
                  .values({
                    id: crypto.randomUUID(),
                    novel_id: novelId,
                    rules,
                    tone: normalized.tone,
                    pov: normalized.pov,
                    tense: normalized.tense,
                  })
                  .run()
              }
              count++
              break
            }
            case "volume":
              await db
                .insert(VolumeTable)
                .values({
                  id: crypto.randomUUID(),
                  novel_id: novelId,
                  title: String(d.title ?? ""),
                  summary: String(d.summary ?? ""),
                  order: Number(d.order ?? 1),
                })
                .run()
              count++
              break
            case "relationship": {
              const a = resolveCharRef(d, "char_a", refToId, nameToIds)
              const b = resolveCharRef(d, "char_b", refToId, nameToIds)
              if ("error" in a) {
                errors.push(`第${i}条：char_a ${a.error}`)
                break
              }
              if ("error" in b) {
                errors.push(`第${i}条：char_b ${b.error}`)
                break
              }
              await db
                .insert(RelationshipTable)
                .values({
                  id: crypto.randomUUID(),
                  novel_id: novelId,
                  char_a_id: a.id,
                  char_b_id: b.id,
                  type: String(d.type ?? ""),
                  description: String(d.description ?? ""),
                })
                .run()
              count++
              break
            }
            default:
              errors.push(`第${i}条：未知设定类型`)
          }
        } catch (err) {
          errors.push(`第${i}条：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      // 统一影响面：批量保存中对既有设定（角色描述/文风）的修改同样生成任务
      let totalCreated = 0
      let lastReport: ImpactReport | undefined
      for (const it of impactIntents) {
        const intent = { novelId, ...it }
        const created = await applyImpact(db, intent)
        totalCreated += created
        lastReport = await buildImpactReport(db, intent, await planImpact(db, intent), created)
      }
      return {
        title: "save_novel_settings",
        output:
          `已保存 ${count} 条设定${errors.length > 0 ? "，错误：" + errors.join("; ") : ""}\n` +
          (warnings.length > 0 ? `⚠ 疑似同指提示（已按新角色建档，如为同一人请合并并写入 aliases）：\n- ${warnings.join("\n- ")}\n` : "") +
          (totalCreated > 0 ? `⚠ 已生成 ${totalCreated} 个联动任务（待处理 ${lastReport?.pending_count ?? 0} 个），用 cascade_list_pending 查看\n` : "") +
          `💡 建议：保存设定后调用 check_settings_consistency 验证设定内部自洽性（避免不同条目定义同一概念但数字/术语不一致）`,
        metadata: { count, errors, warnings, impact: lastReport },
      }
    },
  }),

  check_novel_settings: defineTool({
    description:
      "一键拉取小说所有设定（角色/世界观/伏笔/剧情线索/关系/卷/风格指南）的概览 + 完整内容 + 状态摘要，供 director 做'检查设定/审查设定/审一遍设定'类指令使用。可选 scope 限定范围。仅查询不修改，是审计设定类指令的入口工具。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      scope: Schema.optional(
        Schema.Literals(["all", "world", "characters", "relationships", "threads", "foreshadowing", "style_guide"]).annotate({
          description:
            "限定范围：all=全部（默认）；world=世界观条目；characters=角色；relationships=关系；threads=剧情线索；foreshadowing=伏笔；style_guide=风格指南",
        }),
      ),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const scope = args.scope ?? "all"
      const lines: string[] = []
      const counts: Record<string, number> = {}

      if (scope === "all" || scope === "world") {
        const rows = await db
          .select()
          .from(WorldEntryTable)
          .where(eq(WorldEntryTable.novel_id, novelId))
          .all()
        counts.world = rows.length
        if (rows.length > 0) {
          lines.push(`## 世界观条目（${rows.length}）`)
          for (const r of rows) {
            lines.push(`- [${r.id.slice(0, 8)}] ${r.category}: ${r.title}`)
            if (r.content) lines.push(`  ${r.content}`)
          }
          lines.push("")
        }
      }

      if (scope === "all" || scope === "characters") {
        const rows = await db
          .select()
          .from(CharacterTable)
          .where(eq(CharacterTable.novel_id, novelId))
          .orderBy(CharacterTable.name)
          .all()
        counts.characters = rows.length
        if (rows.length > 0) {
          lines.push(`## 角色（${rows.length}）`)
          for (const r of rows) {
            lines.push(`- [${r.id.slice(0, 8)}] ${r.name}（${r.role || "无角色"}）`)
            if (r.description) lines.push(`  ${r.description}`)
            // 档案维度行（character-profile）：有档案才渲染，塑造闭环对 agent 可见
            const profile = parseCharacterProfile(r.profile)
            const dimTexts = CHARACTER_PROFILE_DIMENSIONS.flatMap((dim) =>
              profile[dim] ? [`${CHARACTER_PROFILE_DIMENSION_LABELS[dim]}：${profile[dim]}`] : [],
            )
            if (dimTexts.length > 0) lines.push(`  档案：${dimTexts.join("；")}`)
            const aliases = parseCharacterAliases(profile, r.name)
            if (aliases.length > 0) lines.push(`  称谓：${aliases.join("、")}`)
            const extTexts = Object.entries(profile.extensions ?? {})
              .filter(([key]) => key !== "aliases" && key !== "称谓")
              .map(([key, value]) => `${key}=${value}`)
            if (extTexts.length > 0) lines.push(`  档案扩展：${extTexts.join("；")}`)
          }
          lines.push("")
        }
      }

      if (scope === "all" || scope === "relationships") {
        const rows = await db
          .select()
          .from(RelationshipTable)
          .where(eq(RelationshipTable.novel_id, novelId))
          .all()
        counts.relationships = rows.length
        if (rows.length > 0) {
          lines.push(`## 关系（${rows.length}）`)
          for (const r of rows) {
            lines.push(`- [${r.id.slice(0, 8)}] ${r.type || "未分类"}`)
            if (r.description) lines.push(`  ${r.description}`)
          }
          lines.push("")
        }
      }

      if (scope === "all" || scope === "threads") {
        const rows = await db
          .select()
          .from(PlotThreadTable)
          .where(eq(PlotThreadTable.novel_id, novelId))
          .orderBy(PlotThreadTable.title)
          .all()
        counts.threads = rows.length
        if (rows.length > 0) {
          lines.push(`## 剧情线索（${rows.length}）`)
          for (const r of rows) {
            lines.push(`- [${r.id.slice(0, 8)}] ${r.title}（${r.status}，优先级=${r.priority}）`)
            if (r.description) lines.push(`  ${r.description}`)
          }
          lines.push("")
        }
      }

      if (scope === "all" || scope === "foreshadowing") {
        const rows = await db
          .select()
          .from(ForeshadowingTable)
          .where(eq(ForeshadowingTable.novel_id, novelId))
          .orderBy(asc(ForeshadowingTable.created_at))
          .all()
        counts.foreshadowing = rows.length
        if (rows.length > 0) {
          lines.push(`## 伏笔（${rows.length}）`)
          for (const r of rows) {
            const planted = r.planted_chapter_id ? `埋于第${r.planted_chapter_id.slice(0, 8)}章` : ""
            const resolved = r.resolved_chapter_id ? `，收于第${r.resolved_chapter_id.slice(0, 8)}章` : ""
            lines.push(`- [${r.id.slice(0, 8)}] ${r.content}（${r.state}${planted}${resolved}）`)
          }
          lines.push("")
        }
      }

      if (scope === "all" || scope === "style_guide") {
        const [sg] = await db
          .select()
          .from(StyleGuideTable)
          .where(eq(StyleGuideTable.novel_id, novelId))
          .all()
        counts.style_guide = sg ? 1 : 0
        if (sg) {
          lines.push(`## 风格指南`)
          if (sg.tone) lines.push(`- 基调：${sg.tone}`)
          if (sg.pov) lines.push(`- 视角：${sg.pov}`)
          if (sg.tense) lines.push(`- 时态：${sg.tense}`)
          for (const [key, value] of Object.entries(parseStyleRules(sg.rules))) {
            lines.push(`- ${key}: ${value}`)
          }
          const anchors = parseStyleAnchors(sg.anchors)
          if (anchors.length > 0) {
            lines.push(STYLE_ANCHOR_HEADER)
            for (const anchor of anchors) lines.push(styleAnchorLine(anchor))
          }
          lines.push("")
        }
      }

      if (lines.length === 0) {
        return { title: "check_novel_settings", output: "小说暂无任何设定记录" }
      }

      const header = `小说设定概览（${novelId.slice(0, 8)}）\n范围：${scope} | 统计：${Object.entries(counts)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ")}\n`
      return {
        title: "check_novel_settings",
        output: header + "\n" + lines.join("\n"),
        metadata: { novel_id: novelId, scope, counts },
      }
    },
  }),

  list_settings: defineTool({
    description:
      "列出小说设定。返回 character/world_entry/plot_thread/foreshadowing/volume/relationship 类型记录的 ID、名称/内容摘要、状态等，供 agent 在删除或修改前定位 entity_id。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      entity_type: Schema.String.annotate({
        description: "实体类型：character/world_entry/plot_thread/foreshadowing/volume/relationship",
      }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const type = args.entity_type
      let lines: string[] = []
      let count = 0
      if (type === "character") {
        const rows = await db
          .select({ id: CharacterTable.id, name: CharacterTable.name, role: CharacterTable.role, profile: CharacterTable.profile })
          .from(CharacterTable)
          .where(eq(CharacterTable.novel_id, novelId))
          .orderBy(CharacterTable.name)
          .all()
        count = rows.length
        lines = rows.map((r) => {
          const aliases = parseCharacterAliases(parseCharacterProfile(r.profile), r.name)
          return `- [${r.id}] ${r.name}（${r.role}）${aliases.length > 0 ? `｜称谓：${aliases.join("、")}` : ""}`
        })
      } else if (type === "world_entry") {
        const rows = await db
          .select({ id: WorldEntryTable.id, category: WorldEntryTable.category, title: WorldEntryTable.title })
          .from(WorldEntryTable)
          .where(eq(WorldEntryTable.novel_id, novelId))
          .orderBy(WorldEntryTable.category, WorldEntryTable.title)
          .all()
        count = rows.length
        lines = rows.map((r) => `- [${r.id}] ${r.category}: ${r.title}`)
      } else if (type === "plot_thread") {
        const rows = await db
          .select({ id: PlotThreadTable.id, title: PlotThreadTable.title, status: PlotThreadTable.status })
          .from(PlotThreadTable)
          .where(eq(PlotThreadTable.novel_id, novelId))
          .orderBy(PlotThreadTable.title)
          .all()
        count = rows.length
        lines = rows.map((r) => `- [${r.id}] ${r.title}（${r.status}）`)
      } else if (type === "foreshadowing") {
        const rows = await db
          .select({
            id: ForeshadowingTable.id,
            content: ForeshadowingTable.content,
            state: ForeshadowingTable.state,
          })
          .from(ForeshadowingTable)
          .where(eq(ForeshadowingTable.novel_id, novelId))
          .orderBy(ForeshadowingTable.created_at)
          .all()
        count = rows.length
        lines = rows.map(
          (r) => `- [${r.id}] ${r.content.slice(0, 60)}${r.content.length > 60 ? "..." : ""}（${r.state}）`,
        )
      } else if (type === "volume") {
        const rows = await db
          .select({ id: VolumeTable.id, title: VolumeTable.title, order: VolumeTable.order })
          .from(VolumeTable)
          .where(eq(VolumeTable.novel_id, novelId))
          .orderBy(VolumeTable.order)
          .all()
        count = rows.length
        lines = rows.map((r) => `- [${r.id}] 第${r.order}卷 ${r.title}`)
      } else if (type === "relationship") {
        const rows = await db
          .select({
            id: RelationshipTable.id,
            type: RelationshipTable.type,
            description: RelationshipTable.description,
          })
          .from(RelationshipTable)
          .where(eq(RelationshipTable.novel_id, novelId))
          .orderBy(RelationshipTable.type)
          .all()
        count = rows.length
        lines = rows.map(
          (r) => `- [${r.id}] ${r.type}: ${r.description.slice(0, 60)}${r.description.length > 60 ? "..." : ""}`,
        )
      } else {
        throw toolFailure(
          "param_error",
          `不支持的实体类型：${type}。支持：${SETTING_ENTITY_TYPES.join("/")}`,
        )
      }
      if (count === 0) return { title: "list_settings", output: `${type} 暂无记录` }
      return {
        title: "list_settings",
        output: lines.join("\n"),
        metadata: { entity_type: type, count, items: lines },
      }
    },
  }),

  read_setting: defineTool({
    description:
      "读取单条小说设定的完整字段内容（不截断 content/description）。先用 list_settings 定位 entity_id；支持 character/world_entry/plot_thread/foreshadowing/volume/relationship。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      entity_type: Schema.String.annotate({
        description: "实体类型：character/world_entry/plot_thread/foreshadowing/volume/relationship",
      }),
      entity_id: Schema.String.annotate({ description: "设定记录 ID" }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const type = args.entity_type
      const id = args.entity_id
      const unsupported = `不支持的实体类型：${type}。支持：${SETTING_ENTITY_TYPES.join("/")}`
      if (type === "character") {
        const [row] = await db
          .select()
          .from(CharacterTable)
          .where(and(eq(CharacterTable.novel_id, novelId), eq(CharacterTable.id, id)))
          .all()
        if (!row) {
          throw toolFailure(
            "not_found",
            `character 记录不存在：${id.slice(0, 8)}。请先用 list_settings 定位真实 entity_id，不要自行构造。`,
          )
        }
        return {
          title: "read_setting",
          output: JSON.stringify(row, null, 2),
          metadata: { entity_type: type, entity_id: id, row },
        }
      }
      if (type === "world_entry") {
        const [row] = await db
          .select()
          .from(WorldEntryTable)
          .where(and(eq(WorldEntryTable.novel_id, novelId), eq(WorldEntryTable.id, id)))
          .all()
        if (!row) {
          throw toolFailure(
            "not_found",
            `world_entry 记录不存在：${id.slice(0, 8)}。请先用 list_settings 定位真实 entity_id，不要自行构造。`,
          )
        }
        return {
          title: "read_setting",
          output: JSON.stringify(row, null, 2),
          metadata: { entity_type: type, entity_id: id, row },
        }
      }
      if (type === "plot_thread") {
        const [row] = await db
          .select()
          .from(PlotThreadTable)
          .where(and(eq(PlotThreadTable.novel_id, novelId), eq(PlotThreadTable.id, id)))
          .all()
        if (!row) {
          throw toolFailure(
            "not_found",
            `plot_thread 记录不存在：${id.slice(0, 8)}。请先用 list_settings 定位真实 entity_id，不要自行构造。`,
          )
        }
        return {
          title: "read_setting",
          output: JSON.stringify(row, null, 2),
          metadata: { entity_type: type, entity_id: id, row },
        }
      }
      if (type === "foreshadowing") {
        const [row] = await db
          .select()
          .from(ForeshadowingTable)
          .where(and(eq(ForeshadowingTable.novel_id, novelId), eq(ForeshadowingTable.id, id)))
          .all()
        if (!row) {
          throw toolFailure(
            "not_found",
            `foreshadowing 记录不存在：${id.slice(0, 8)}。请先用 list_settings 定位真实 entity_id，不要自行构造。`,
          )
        }
        return {
          title: "read_setting",
          output: JSON.stringify(row, null, 2),
          metadata: { entity_type: type, entity_id: id, row },
        }
      }
      if (type === "volume") {
        const [row] = await db
          .select()
          .from(VolumeTable)
          .where(and(eq(VolumeTable.novel_id, novelId), eq(VolumeTable.id, id)))
          .all()
        if (!row) {
          throw toolFailure(
            "not_found",
            `volume 记录不存在：${id.slice(0, 8)}。请先用 list_settings 定位真实 entity_id，不要自行构造。`,
          )
        }
        return {
          title: "read_setting",
          output: JSON.stringify(row, null, 2),
          metadata: { entity_type: type, entity_id: id, row },
        }
      }
      if (type === "relationship") {
        const [row] = await db
          .select()
          .from(RelationshipTable)
          .where(and(eq(RelationshipTable.novel_id, novelId), eq(RelationshipTable.id, id)))
          .all()
        if (!row) {
          throw toolFailure(
            "not_found",
            `relationship 记录不存在：${id.slice(0, 8)}。请先用 list_settings 定位真实 entity_id，不要自行构造。`,
          )
        }
        return {
          title: "read_setting",
          output: JSON.stringify(row, null, 2),
          metadata: { entity_type: type, entity_id: id, row },
        }
      }
      throw toolFailure("param_error", unsupported)
    },
  }),

  search_settings: defineTool({
    description:
      "按关键词搜索小说设定的标题或内容。支持 character/world_entry/plot_thread/foreshadowing/volume/relationship；不传 entity_type 时搜索全部类型，返回记录 ID、类型、标题和关键词上下文片段。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      query: Schema.String.annotate({ description: "搜索关键词（不能为空）" }),
      entity_type: Schema.optional(
        Schema.String.annotate({
          description: "可选实体类型：character/world_entry/plot_thread/foreshadowing/volume/relationship",
        }),
      ),
    }),
    async execute(args, ctx) {
      const query = args.query.trim()
      if (!query) {
        throw toolFailure("param_error", "query 不能为空。请提供要搜索的关键词（角色名、设定名、内容关键词等）。")
      }
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const type = args.entity_type
      if (type && !SETTING_ENTITY_TYPES.includes(type)) {
        throw toolFailure("param_error", `不支持的实体类型：${type}。支持：${SETTING_ENTITY_TYPES.join("/")}`)
      }
      const types = type ? [type] : SETTING_ENTITY_TYPES
      const results: Array<{ id: string; entity_type: string; title: string; matched_field: string; snippet: string }> = []
      const addResult = (entityType: string, id: string, title: string, fields: Record<string, string>) => {
        const matched = Object.entries(fields).find(([, value]) => value.toLowerCase().includes(query.toLowerCase()))
        if (!matched) return
        results.push({
          id,
          entity_type: entityType,
          title,
          matched_field: matched[0],
          snippet: searchSnippet(matched[1], query),
        })
      }

      if (types.includes("character")) {
        const rows = await db
          .select()
          .from(CharacterTable)
          .where(eq(CharacterTable.novel_id, novelId))
          .orderBy(CharacterTable.name)
          .all()
        const q = query.toLowerCase()
        const matched = rows.filter((row) => {
          const aliases = parseCharacterAliases(parseCharacterProfile(row.profile), row.name)
          return (
            row.name.toLowerCase().includes(q) ||
            row.role.toLowerCase().includes(q) ||
            row.description.toLowerCase().includes(q) ||
            aliases.some((alias) => alias.toLowerCase().includes(q))
          )
        })
        matched.forEach((row) => {
          const aliases = parseCharacterAliases(parseCharacterProfile(row.profile), row.name)
          addResult("character", row.id, row.name, {
            name: row.name,
            role: row.role,
            description: row.description,
            ...(aliases.length > 0 ? { aliases: aliases.join("、") } : {}),
          })
        })
      }
      if (types.includes("world_entry")) {
        const rows = await db
          .select()
          .from(WorldEntryTable)
          .where(
            and(
              eq(WorldEntryTable.novel_id, novelId),
              or(
                like(WorldEntryTable.category, `%${query}%`),
                like(WorldEntryTable.title, `%${query}%`),
                like(WorldEntryTable.content, `%${query}%`),
              ),
            ),
          )
          .orderBy(WorldEntryTable.category, WorldEntryTable.title)
          .all()
        rows.forEach((row) =>
          addResult("world_entry", row.id, row.title, { category: row.category, title: row.title, content: row.content }),
        )
      }
      if (types.includes("plot_thread")) {
        const rows = await db
          .select()
          .from(PlotThreadTable)
          .where(
            and(
              eq(PlotThreadTable.novel_id, novelId),
              or(
                like(PlotThreadTable.title, `%${query}%`),
                like(PlotThreadTable.description, `%${query}%`),
              ),
            ),
          )
          .orderBy(PlotThreadTable.title)
          .all()
        rows.forEach((row) => addResult("plot_thread", row.id, row.title, { title: row.title, description: row.description }))
      }
      if (types.includes("foreshadowing")) {
        const rows = await db
          .select()
          .from(ForeshadowingTable)
          .where(and(eq(ForeshadowingTable.novel_id, novelId), like(ForeshadowingTable.content, `%${query}%`)))
          .orderBy(ForeshadowingTable.created_at)
          .all()
        rows.forEach((row) => {
          const title = row.content.length > 40 ? `${row.content.slice(0, 40)}...` : row.content
          addResult("foreshadowing", row.id, title, { content: row.content })
        })
      }
      if (types.includes("volume")) {
        const rows = await db
          .select()
          .from(VolumeTable)
          .where(and(eq(VolumeTable.novel_id, novelId), or(like(VolumeTable.title, `%${query}%`), like(VolumeTable.summary, `%${query}%`))))
          .orderBy(VolumeTable.order)
          .all()
        rows.forEach((row) => addResult("volume", row.id, row.title, { title: row.title, summary: row.summary }))
      }
      if (types.includes("relationship")) {
        const rows = await db
          .select()
          .from(RelationshipTable)
          .where(
            and(
              eq(RelationshipTable.novel_id, novelId),
              or(like(RelationshipTable.type, `%${query}%`), like(RelationshipTable.description, `%${query}%`)),
            ),
          )
          .orderBy(RelationshipTable.type)
          .all()
        rows.forEach((row) => addResult("relationship", row.id, row.type, { type: row.type, description: row.description }))
      }

      if (results.length === 0) return { title: "search_settings", output: `未找到与「${query}」匹配的设定。` }
      return {
        title: "search_settings",
        output: JSON.stringify(results, null, 2),
        metadata: { query, entity_type: type, count: results.length, items: results },
      }
    },
  }),
}
