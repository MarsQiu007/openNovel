/**
 * characters 域写作工具（V2 版）。从 novel-writer.ts 机械转换，窗口期 V1 入口保留同名 zod 版；
 * execute 函数体与 V1 逐字一致。
 */
import { eq, inArray } from "drizzle-orm"
import { Schema } from "effect"
import { defineTool } from "../../v2/effect/tool.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { archiveDescription, deduplicateCharacters, mergeCharactersIntoTarget, scanReferences } from "../state-commit.js"
import { applyImpact, buildImpactReport, planImpact, type ImpactReport } from "../setting-impact.js"
import { normalizeSettingText, SETTING_TEXT_FORMAT_RULE, settingTextFormatError } from "../setting-text.js"
import { applyProfilePatch, applyProfileRemove, profileShapeError } from "../profile-ops.js"
import {
  CharacterTable,
  getDb,
  mergeCharacterAliases,
  RelationshipTable,
  normalizeCharacterName,
  parseCharacterAliases,
  parseCharacterProfile,
  serializeCharacterProfile,
  type CharacterProfile,
} from "../session-store.js"
import { resolveNovelId } from "./shared.js"
import { collectIncomingAliases, isGenericAddressTerm, resolveCharacterByNameOrAlias } from "../character-resolver.js"
import { findCharacterIdentityCandidates } from "../character-identity.js"

export const charactersTools = {
  manage_characters: defineTool({
    description:
      "管理小说角色信息。可新增或更新角色（name/role/description/status/aliases/profile）。character_id 为空时新增；name 会按「归一化正式名 → 唯一称谓别名」匹配既有角色，同一人物的不同称呼（如「安香茹」「大国母亲」「安老师」）应通过 aliases 登记到同一角色，不要另建角色。status 可设为 'active'（活跃）或 'departed'（退场）；退场后后续章节不再安排出场，但历史章节提及仍然有效。主角不能设为 departed。\n\n档案塑造（character-profile）：update JSON 支持三种档案操作，一次只能传一种——profile 为整包替换（对象：appearance 身体特征/speech 说话习惯/tone 语气/personality 个性/mannerism 习惯动作/extensions 自定义 KV，值限字符串，未携带的维度视为删除；整包替换仍保留既有称谓别名）；profile_patch 为按维度补丁（核心维度整值覆盖，extensions 按键合并、空字符串值删除该扩展项）；profile_remove 为维度删除（如 [\"mannerism\"] 或 [\"extensions.武器风格\"]）。档案修改与 description 修改一样走设定影响面。\n\n" + SETTING_TEXT_FORMAT_RULE,
    args: Schema.Struct({
      character_id: Schema.String.annotate({ description: "角色 ID；传空字符串表示新增角色" }),
      update: Schema.String.annotate({
        description:
          '角色更新内容 JSON：{name?,role?,description?,status?,novel_id?,aliases?,profile?,profile_patch?,profile_remove?}；aliases 为同一人物的称谓别名（字符串或字符串数组，如 ["大国母亲","安老师"]）；profile 整包 / profile_patch 按维度补丁 / profile_remove 维度删除三者互斥',
      }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      let patch: {
        name?: string
        role?: string
        description?: string
        status?: string
        novel_id?: string
        aliases?: string | string[]
        profile?: CharacterProfile
        profile_patch?: CharacterProfile
        profile_remove?: string[]
      }
      try {
        patch = JSON.parse(args.update)
      } catch {
        throw toolFailure("param_error", `update 不是合法 JSON：${args.update}`)
      }
      if (patch.novel_id) patch.novel_id = await resolveNovelId(db, patch.novel_id)
      if (typeof patch.name === "string") patch.name = normalizeCharacterName(patch.name)
      if (typeof patch.description === "string") patch.description = normalizeSettingText(patch.description)
      const textError = settingTextFormatError(patch.description, "character", "description")
      if (textError) throw toolFailure("param_error", `设定文本格式校验失败：${textError}`)

      // 档案塑造输入校验：整包与补丁/删除互斥，key 白名单 + 值类型
      if (patch.profile !== undefined && (patch.profile_patch !== undefined || patch.profile_remove !== undefined)) {
        throw toolFailure("param_error", "profile（整包替换）与 profile_patch / profile_remove 互斥，一次只能传一种档案操作。")
      }
      if (patch.profile !== undefined) {
        const error = profileShapeError(patch.profile, "profile")
        if (error) throw toolFailure("param_error", error)
      }
      if (patch.profile_patch !== undefined) {
        const error = profileShapeError(patch.profile_patch, "profile_patch")
        if (error) throw toolFailure("param_error", error)
      }
      if (patch.profile_remove !== undefined && !Array.isArray(patch.profile_remove)) {
        throw toolFailure("param_error", `profile_remove 必须是维度 key 数组，如 ["mannerism"]。`)
      }

      // 基于基础档案应用塑造操作；无档案参数时不改动档案
      function resolveProfileOperation(base: CharacterProfile): { profile?: CharacterProfile; error?: string } {
        if (patch.profile !== undefined) return { profile: patch.profile }
        if (patch.profile_patch === undefined && patch.profile_remove === undefined) return {}
        let next = base
        if (patch.profile_patch !== undefined) next = applyProfilePatch(next, patch.profile_patch)
        if (patch.profile_remove !== undefined) {
          const removed = applyProfileRemove(next, patch.profile_remove)
          if (removed.error) return removed
          next = removed.profile
        }
        return { profile: next }
      }

      // 新增角色
      if (args.character_id.length === 0) {
        if (!patch.novel_id) throw toolFailure("param_error", "新增角色需提供 novel_id（在 update JSON 中携带）。")
        if (!patch.name) throw toolFailure("param_error", "新增角色需提供 name（在 update JSON 中携带）。")

        const novelCharacters = await db
          .select({
            id: CharacterTable.id,
            name: CharacterTable.name,
            role: CharacterTable.role,
            description: CharacterTable.description,
            profile: CharacterTable.profile,
          })
          .from(CharacterTable)
          .where(eq(CharacterTable.novel_id, patch.novel_id))
          .all()
        const resolution = resolveCharacterByNameOrAlias(novelCharacters, patch.name)
        if (resolution.status === "ambiguous") {
          throw toolFailure(
            "param_error",
            `名称/称谓「${patch.name}」同时匹配 ${resolution.candidates.length} 个既有角色（${resolution.candidates.map((c) => c.name).join("、")}），存在歧义，请先通过 deduplicate_characters 合并重复角色。`,
          )
        }
        if (resolution.status === "not_found" && isGenericAddressTerm(patch.name)) {
          throw toolFailure(
            "param_error",
            `「${patch.name}」是泛称，不能作为角色正式名。请改用本名、代号或特定化称谓（如「大国母亲」「安老师」），或将其登记为既有角色的 aliases。`,
          )
        }
        if (resolution.status === "resolved") {
          const dup = resolution.character
          const existingProfile = parseCharacterProfile(dup.profile)
          const op = resolveProfileOperation(existingProfile)
          if (op.error) throw toolFailure("param_error", op.error)
          // 若通过别名命中（如传「大国母亲」命中「安香茹」），保留正式名不改名，并确保该称谓已登记
          const baseProfile = op.profile ?? existingProfile
          const withExistingAliases = patch.profile !== undefined
            ? mergeCharacterAliases(baseProfile, dup.name, parseCharacterAliases(existingProfile, dup.name))
            : baseProfile
          const nextProfile = mergeCharacterAliases(withExistingAliases, dup.name, [
            ...collectIncomingAliases(patch),
            patch.name,
          ])
          const serialized = serializeCharacterProfile(nextProfile)
          await db
            .update(CharacterTable)
            .set({
              role: patch.role ?? dup.role,
              description: patch.description ?? dup.description,
              ...(serialized !== dup.profile ? { profile: serialized } : {}),
            })
            .where(eq(CharacterTable.id, dup.id))
            .run()
          await scanReferences(db, patch.novel_id, "character", dup.id, "description", patch.description ?? dup.description)
          return {
            title: "manage_characters（已合并重复）",
            output: `角色「${patch.name}」指向既有角色「${dup.name}」，已合并更新：${dup.id}`,
            metadata: { character_id: dup.id, merged: true },
          }
        }

        const existingRelationships = db
          .select({ charAId: RelationshipTable.char_a_id, charBId: RelationshipTable.char_b_id, type: RelationshipTable.type })
          .from(RelationshipTable)
          .where(eq(RelationshipTable.novel_id, patch.novel_id))
          .all()
        const identityCandidates = findCharacterIdentityCandidates({
          candidate: { name: patch.name, description: patch.description ?? "", aliases: collectIncomingAliases(patch) },
          existing: novelCharacters,
          existingRelationships,
        })
        const strongIdentity = identityCandidates.find((candidate) => candidate.strength === "strong")
        if (strongIdentity) {
          throw toolFailure(
            "param_error",
            `角色「${patch.name}」疑似与既有角色「${strongIdentity.characterName}」同指（${strongIdentity.reason}）；如为同一人请直接使用既有正式名并把「${patch.name}」写入 aliases，如确为不同角色请改用本名或代号区分。`,
          )
        }
        const weakWarnings = identityCandidates.map(
          (candidate) => `疑似与既有角色「${candidate.characterName}」同指：${candidate.reason}`,
        )
        const op = resolveProfileOperation({})
        if (op.error) throw toolFailure("param_error", op.error)
        const nextProfile = mergeCharacterAliases(op.profile ?? {}, patch.name, collectIncomingAliases(patch))
        const serialized = serializeCharacterProfile(nextProfile)
        const id = crypto.randomUUID()
        await db
          .insert(CharacterTable)
          .values({
            id,
            novel_id: patch.novel_id,
            name: patch.name,
            role: patch.role ?? "",
            description: patch.description ?? "",
            ...(serialized ? { profile: serialized } : {}),
          })
          .run()
        return {
          title: "manage_characters",
          output: `已新增角色「${patch.name}」：${id}${weakWarnings.length > 0 ? `\n⚠ 疑似同指提示（如为同一人请合并并写入 aliases）：\n- ${weakWarnings.join("\n- ")}` : ""}`,
          metadata: { character_id: id },
        }
      }

      // 更新现有角色
      const [existing] = await db
        .select()
        .from(CharacterTable)
        .where(eq(CharacterTable.id, args.character_id))
        .all()
      if (!existing) {
        throw toolFailure(
          "not_found",
          `角色不存在：${args.character_id}。请确认 character_id 来自 save_novel_settings / manage_characters 等工具的真实返回，不要自行构造。`,
        )
      }

      const oldDesc = existing.description
      const newDesc = patch.description ?? existing.description

      if (patch.description !== undefined && oldDesc.length > 0 && newDesc.length < oldDesc.length * 0.5) {
        throw toolFailure(
          "gate_blocked",
          `新描述(${newDesc.length}字)比旧描述(${oldDesc.length}字)短超过一半，可能丢失信息，已拦截。\n\n旧描述全文：\n${oldDesc}\n\n如确认无误，请在 update 中保留旧描述的内容后再提交。`,
        )
      }

      if (patch.description !== undefined && oldDesc.length > 0 && newDesc.length < oldDesc.length) {
        await archiveDescription(ctx.directory, existing.novel_id, "character", args.character_id, oldDesc, newDesc)
      }

      // 主角保护：不能退场
      if (patch.status === "departed" && existing.role === "protagonist") {
        throw toolFailure(
          "gate_blocked",
          `主角「${existing.name}」不能退场。如需更换主角，请先创建新主角并用 update 将旧主角的 role 改为非主角。`,
        )
      }

      const existingProfile = parseCharacterProfile(existing.profile)
      const op = resolveProfileOperation(existingProfile)
      if (op.error) throw toolFailure("param_error", op.error)

      let nextName = existing.name
      const extraAliases: string[] = collectIncomingAliases(patch)
      const renameWarnings: string[] = []
      if (patch.name && patch.name !== existing.name) {
        const novelCharacters = await db
          .select({ id: CharacterTable.id, name: CharacterTable.name, description: CharacterTable.description, profile: CharacterTable.profile })
          .from(CharacterTable)
          .where(eq(CharacterTable.novel_id, existing.novel_id))
          .all()
        const nameResolution = resolveCharacterByNameOrAlias(novelCharacters, patch.name)
        if (nameResolution.status === "ambiguous") {
          throw toolFailure("param_error", `角色名/称谓「${patch.name}」匹配到多个既有角色，存在歧义，无法改名。`)
        }
        if (nameResolution.status === "resolved" && nameResolution.character.id !== existing.id) {
          throw toolFailure(
            "param_error",
            `角色名/称谓「${patch.name}」已被既有角色「${nameResolution.character.name}」占用，如需合并请使用 deduplicate_characters。`,
          )
        }
        if (nameResolution.status === "resolved" && normalizeCharacterName(nameResolution.character.name) !== patch.name) {
          // patch.name 命中的是本角色已有别名：保持正式名不变，仅补充登记称谓
          extraAliases.push(patch.name)
        } else {
          if (isGenericAddressTerm(patch.name)) {
            throw toolFailure(
              "param_error",
              `「${patch.name}」是泛称，不能作为角色正式名。请改用本名、代号或特定化称谓，或保留正式名并把该称谓写入 aliases。`,
            )
          }
          const existingRelationships = db
            .select({ charAId: RelationshipTable.char_a_id, charBId: RelationshipTable.char_b_id, type: RelationshipTable.type })
            .from(RelationshipTable)
            .where(eq(RelationshipTable.novel_id, existing.novel_id))
            .all()
          const renameIdentity = findCharacterIdentityCandidates({
            candidate: { name: patch.name, description: newDesc, aliases: collectIncomingAliases(patch) },
            existing: novelCharacters.filter((c) => c.id !== existing.id),
            existingRelationships,
          })
          const strongIdentity = renameIdentity.find((candidate) => candidate.strength === "strong")
          if (strongIdentity) {
            throw toolFailure(
              "param_error",
              `角色「${existing.name}」改名为「${patch.name}」后疑似与既有角色「${strongIdentity.characterName}」同指（${strongIdentity.reason}）；请改用既有正式名、并入 aliases 或先合并重复角色。`,
            )
          }
          renameWarnings.push(
            ...renameIdentity.map((candidate) => `疑似与既有角色「${candidate.characterName}」同指：${candidate.reason}`),
          )
          // 真正改名：旧正式名保留为别名，避免正文/章纲/关系描述中的旧引用失配
          extraAliases.push(existing.name)
          nextName = patch.name
        }
      }

      let nextProfile = op.profile ?? (extraAliases.length > 0 ? existingProfile : undefined)
      if (nextProfile !== undefined) {
        // 整包替换 profile 时保留身份别名；显式 profile_patch aliases="" 或 profile_remove 可删除
        if (patch.profile !== undefined) {
          nextProfile = mergeCharacterAliases(nextProfile, nextName, parseCharacterAliases(existingProfile, existing.name))
        }
        nextProfile = mergeCharacterAliases(nextProfile, nextName, extraAliases)
      }
      const serializedProfile = nextProfile !== undefined ? serializeCharacterProfile(nextProfile) : undefined
      const profileChanged = serializedProfile !== undefined && serializedProfile !== existing.profile
      const newProfile = profileChanged ? serializedProfile : existing.profile

      await db
        .update(CharacterTable)
        .set({
          name: nextName,
          role: patch.role ?? existing.role,
          description: newDesc,
          ...(profileChanged ? { profile: newProfile } : {}),
        })
        .where(eq(CharacterTable.id, args.character_id))
        .run()

      const changedFields: string[] = []
      if (nextName !== existing.name) changedFields.push("name")
      if (patch.role !== undefined) changedFields.push("role")
      if (patch.description !== undefined) changedFields.push("description")
      if (profileChanged) changedFields.push("profile")
      await scanReferences(db, existing.novel_id, "character", args.character_id, "description", newDesc)

      let impact: ImpactReport | undefined
      if (changedFields.length > 0) {
        const intent = {
          novelId: existing.novel_id,
          entityType: "character",
          entityId: args.character_id,
          field: changedFields.join(", "),
          oldValue: JSON.stringify({ name: existing.name, role: existing.role, description: existing.description, profile: existing.profile }),
          newValue: JSON.stringify({
            name: nextName,
            role: patch.role ?? existing.role,
            description: newDesc,
            profile: newProfile,
          }),
          reason: `角色「${existing.name}」更新（${changedFields.join(", ")}）`,
        }
        const created = await applyImpact(db, intent)
        impact = await buildImpactReport(db, intent, await planImpact(db, intent), created)
      }

      return {
        title: "manage_characters",
        output: `已更新角色「${nextName}」${impact && impact.task_count > 0 ? `（联动任务 ${impact.task_count} 个，待处理 ${impact.pending_count} 个）` : ""}${renameWarnings.length > 0 ? `\n⚠ 疑似同指提示（如为同一人请合并并写入 aliases）：\n- ${renameWarnings.join("\n- ")}` : ""}`,
        metadata: { character_id: args.character_id, impact },
      }
    },
  }),

  deduplicate_characters: defineTool({
    description:
      "检查并合并小说中重复角色。dry_run=true（默认）只报告：完全同名重复组与疑似同指候选（仅报告，绝不自动合并）；dry_run=false 执行同名机械合并（复用单事务合并：非破坏合并描述与五维档案，把被删角色名与其别名写入保留角色 aliases，迁移角色状态/人物关系/弧光目标/地图图钉/实体引用/待更新项/记忆事实/描述历史后删除重复行）。异名同指（如「安香茹」「大国母亲」「安老师」）MUST 先在 dry_run 候选或描述报告中确认，再通过 keep_id + merge_ids + aliases（分号分隔）显式合并；merge_ids 非空时只处理指定目标（dry_run=true 为预览，dry_run=false 执行）。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      dry_run: Schema.Boolean.annotate({ description: "true=仅检查不修改，返回完整描述（默认）；false=执行合并" }),
      force: Schema.Boolean.annotate({
        description:
          "dry_run=false 时，跳过长度保护检查强制执行同名合并（默认 false）。当保留描述比原始描述短时会触发警告并阻止合并，确认信息无丢失后可设 true 强制执行",
      }),
      keep_id: Schema.optional(Schema.String.annotate({ description: "显式合并时保留的角色 ID（与 merge_ids 搭配使用）" })),
      merge_ids: Schema.optional(Schema.Array(Schema.String).annotate({ description: "显式合并时待合并进 keep_id 的角色 ID 列表" })),
      aliases: Schema.optional(Schema.String.annotate({ description: "显式合并时补充登记到保留角色的称谓别名（分号分隔字符串，如 \"大国母亲；安老师\"）" })),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const lines: string[] = []
      const mergeIds = args.merge_ids ?? []

      // 显式合并：异名同指须先确认，再指定 keep_id + merge_ids（+ aliases）执行
      if (args.keep_id || mergeIds.length > 0) {
        if (!args.keep_id || mergeIds.length === 0) {
          throw toolFailure("param_error", "显式合并需同时提供 keep_id 与 merge_ids（待合并角色 ID 列表）。")
        }
        const aliasList = (Array.isArray(args.aliases) ? args.aliases : (args.aliases ?? "").split(/[；;，,、\n]+/))
          .map((alias) => String(alias).trim())
          .filter((alias) => alias.length > 0)
        if (args.dry_run ?? true) {
          const [keepRow] = db.select().from(CharacterTable).where(eq(CharacterTable.id, args.keep_id)).all()
          const mergeRows = db.select().from(CharacterTable).where(inArray(CharacterTable.id, mergeIds)).all()
          lines.push("[显式合并预览] 未执行任何修改")
          if (keepRow) lines.push(`保留：${keepRow.id.slice(0, 8)}「${keepRow.name}」${keepRow.description ? "｜" + keepRow.description.slice(0, 80) : ""}`)
          for (const row of mergeRows) {
            lines.push(`合并进保留角色：${row.id.slice(0, 8)}「${row.name}」${row.description ? "｜" + row.description.slice(0, 80) : ""}`)
          }
          if (aliasList.length > 0) lines.push(`补充别名：${aliasList.join("、")}`)
          lines.push("确认无误后以 dry_run=false 重新调用执行合并。")
        } else {
          const merged = await mergeCharactersIntoTarget(ctx.directory, novelId, args.keep_id, [...mergeIds], aliasList)
          lines.push(`[已执行] 已把 ${merged.merged_count} 个角色合并进保留角色 ${merged.kept_id.slice(0, 8)}`)
          if (merged.description_merged) lines.push("  描述已合并")
          if (merged.aliases.length > 0) lines.push(`  称谓别名：${merged.aliases.join("、")}`)
          const m = merged.migrated
          lines.push(
            `  迁移：状态 ${m.states}、关系 ${m.relationships}、弧光 ${m.arcs}、图钉 ${m.map_pins}、引用 ${m.entity_refs}、待更新 ${m.pending_updates}、记忆事实 ${m.memory_facts}、描述历史 ${m.description_history}、候选设定 ${m.pending_settings}、整理草案 ${m.staged_changes}`,
          )
        }
        return {
          title: "deduplicate_characters",
          output: lines.join("\n"),
          metadata: { explicit_merge: true, keep_id: args.keep_id, merge_ids: mergeIds },
        }
      }

      const result = await deduplicateCharacters(ctx.directory, novelId, args.dry_run ?? true, args.force ?? false)

      if (result.warnings.length > 0) {
        for (const w of result.warnings) {
          lines.push(`⚠ ${w}`)
        }
        lines.push("")
      }
      if (result.duplicates.length === 0 && result.warnings.length === 0) {
        lines.push("未发现完全同名重复角色")
      } else if (result.duplicates.length > 0) {
        lines.push(
          `${result.dry_run ? "[检查]" : "[已执行]"} 发现 ${result.duplicates.length} 组同名重复角色，共 ${result.total_removed} 条待删除`,
        )
        for (const d of result.duplicates) {
          lines.push("")
          lines.push(`「${d.name}」x${d.count}（保留 ${d.kept_id.slice(0, 8)}）`)
          if (result.dry_run) {
            for (const r of d.records) {
              const tag = r.id === d.kept_id ? "保留" : "重复"
              lines.push(`  [${tag}] ${r.id.slice(0, 8)} | role: ${r.role || "(空)"}`)
              lines.push(`    ${r.description || "(空描述)"}`)
            }
          } else {
            lines.push(`  已删除 ${d.removed_ids.length} 条${d.merged_description ? "（描述已合并）" : ""}`)
          }
        }
      }

      if (result.candidates.length > 0) {
        lines.push("")
        lines.push("疑似同指候选（仅报告，不会自动合并；确认同指后用 keep_id + merge_ids + aliases 指定合并）：")
        for (const c of result.candidates) {
          lines.push(`- 「${c.name}」(${c.id.slice(0, 8)}) 与「${c.other_name}」(${c.other_id.slice(0, 8)})：${c.reason}`)
          if (result.dry_run) {
            lines.push(`    ${c.role || "(空定位)"}｜${(c.description || "(空描述)").slice(0, 100)}`)
            lines.push(`    ${c.other_role || "(空定位)"}｜${(c.other_description || "(空描述)").slice(0, 100)}`)
          }
        }
      }

      return {
        title: "deduplicate_characters",
        output: lines.join("\n"),
        metadata: result,
      }
    },
  }),
}