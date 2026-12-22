/**
 * technique 域写作工具（V2 版）。从 novel-writer.ts 机械转换，窗口期 V1 入口保留同名 zod 版；execute 函数体与 V1 逐字一致。
 */
import { createHash } from "crypto"
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { Option, Schema } from "effect"
import { and, desc, eq } from "drizzle-orm"
import type { SessionDomain } from "../../v2/effect/session.js"
import { defineTool, type ToolContext } from "../../v2/effect/tool.js"
import { IntegerInput } from "./integer-input.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { LEVEL_CRITERIA } from "../technique.js"
import { recordMetrics, recordMetricsBatch } from "../evaluate/metrics.js"
import {
  ChapterTable,
  getDb,
  getNovelArchive,
  NovelSplitDraftTable,
  NovelTable,
  readTechniqueInjection,
  resolveChapterOutline,
  TechniqueActivationTable,
  TechniqueActivationStateTable,
  TechniqueFeedbackTable,
  withTransaction,
} from "../session-store.js"
import { requireToolNovelId } from "./session-novel.js"
import { activateTechniqueSet, readTechniqueActivationState } from "../technique-activation.js"
import { formatActivatedTechniqueList, formatTechniquePoolCard, formatTechniquesForPrompt, GUIDANCE_MAX_CHARS } from "../technique-inject.js"
import { applyTechniqueFallbackActivation, resolveTechniqueContext, validateTechniqueCuration, type TechniqueCurationSection } from "../technique-selection.js"
import { resolveBookContentNature, resolveChapterContentNature } from "../technique-nature.js"
import { listTechniqueEntriesForNovel, loadTechniqueUsageStats, readTechniquePoolState } from "../technique-store.js"
import { inferChapterSceneTypes } from "../technique-retrieval.js"
import { compileSceneChecklist } from "../scene-constraints.js"
import type { TechniqueActivationPurpose, TechniqueEntry } from "../technique.js"

function resolveFeedbackPurpose(
  db: ReturnType<typeof getDb>,
  novelId: string,
  chapterId: string,
  explicit?: TechniqueActivationPurpose,
): TechniqueActivationPurpose | undefined {
  if (explicit !== undefined) return explicit
  const state = db
    .select({ purpose: TechniqueActivationStateTable.purpose })
    .from(TechniqueActivationStateTable)
    .where(
      and(
        eq(TechniqueActivationStateTable.novel_id, novelId),
        eq(TechniqueActivationStateTable.chapter_id, chapterId),
      ),
    )
    .orderBy(desc(TechniqueActivationStateTable.updated_at))
    .limit(1)
    .get()
  return state?.purpose === "draft" || state?.purpose === "revise" ? state.purpose : undefined
}

async function resolveChapterTarget(
  session: SessionDomain,
  db: ReturnType<typeof getDb>,
  sessionID: string,
  directory: string,
  args: { novel_id?: string; chapter_id?: string; chapter_number?: number },
) {
  const chapterNumber = args.chapter_number
  if (args.chapter_id === undefined && chapterNumber === undefined) {
    throw toolFailure(
      "param_error",
      "请提供 chapter_id 或 chapter_number 之一；chapter_id 必须来自 list_chapters / import_split_commit 返回。",
    )
  }
  const contextualNovelId = await requireToolNovelId(session, db, sessionID, directory, args.novel_id)

  if (args.chapter_id !== undefined) {
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, args.chapter_id)).get()
    if (chapter === undefined) {
      throw toolFailure(
        "not_found",
        `章节不存在：${args.chapter_id}。请先用 list_chapters 或 import_split_commit 获取真实章节 ID，或改传 chapter_number。`,
        { code: "chapter_not_found" },
      )
    }
    if (contextualNovelId !== chapter.novel_id) {
      throw toolFailure(
        "param_error",
        `章节 ${chapter.id} 属于书籍 ${chapter.novel_id}，与目标书籍 ${contextualNovelId} 不一致，禁止跨书访问或写入。`,
        { code: "cross_novel_chapter" },
      )
    }
    if (chapterNumber !== undefined && chapter.order !== chapterNumber) {
      throw toolFailure(
        "param_error",
        `chapter_id 与 chapter_number 指向不同章节（章节实际序号为 ${chapter.order}，收到 ${chapterNumber}），请校正后重试。`,
        { code: "chapter_locator_conflict" },
      )
    }
    return chapter
  }
  const chapter = db
    .select()
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, contextualNovelId), eq(ChapterTable.order, chapterNumber!)))
    .get()
  if (chapter === undefined) {
    throw toolFailure(
      "not_found",
      `第${chapterNumber}章不存在。请先用 list_chapters 确认真实章节序号；如跨书，请提供 novel_id。`,
      { code: "chapter_not_found" },
    )
  }
  return chapter
}

async function resolveOptionalTechniqueNovel(
  session: SessionDomain,
  db: ReturnType<typeof getDb>,
  sessionID: string,
  directory: string,
  explicitNovelId?: string,
): Promise<string | undefined> {
  try {
    return await requireToolNovelId(session, db, sessionID, directory, explicitNovelId)
  } catch (error) {
    const novels = db.select({ id: NovelTable.id }).from(NovelTable).limit(1).all()
    if (novels.length === 0) return undefined
    throw error
  }
}

async function allowAdultForBooking(
  directory: string,
  novelId?: string | null,
  contentNature?: string,
): Promise<boolean> {
  if (!novelId) return false
  return (
    (await resolveBookContentNature(directory, novelId)) === "adult" &&
    resolveChapterContentNature(contentNature) === "adult"
  )
}

function shadowBlockedForWriting(ctx: { agent: string }, directory: string): string | undefined {
  if (readTechniqueInjection(directory)) return undefined
  if (ctx.agent === "writer" || ctx.agent === "reviser") {
    return "当前项目处于技法 shadow 模式，本轮不提供可用于写作的技法指导。"
  }
  return undefined
}

async function resolveOptionalChapterContext(
  session: SessionDomain,
  db: ReturnType<typeof getDb>,
  sessionID: string,
  directory: string,
  args: { novel_id?: string; chapter_id?: string; chapter_number?: number },
): Promise<{
  novelId?: string
  chapter?: typeof ChapterTable.$inferSelect
  outline: string
  sceneChecklist: string | null
}> {
  if (args.chapter_id === undefined && args.chapter_number === undefined) {
    return {
      novelId: await resolveOptionalTechniqueNovel(session, db, sessionID, directory, args.novel_id),
      outline: "",
      sceneChecklist: null,
    }
  }
  const chapter = await resolveChapterTarget(session, db, sessionID, directory, args)
  const outline = await resolveChapterOutline(chapter.novel_id, chapter.order, directory)
  const outlineText = outline.outline ?? ""
  return {
    novelId: chapter.novel_id,
    chapter,
    outline: outlineText,
    sceneChecklist: outlineText ? compileSceneChecklist(outlineText) : null,
  }
}

function activationFailureCategory(reason: string): "not_found" | "state_conflict" | "gate_blocked" | "param_error" {
  if (reason.includes("不存在或不属于")) return "not_found"
  if (reason.includes("停用或归档")) return "state_conflict"
  if (reason.includes("内容性质闸门")) return "gate_blocked"
  return "param_error"
}

const techniqueActivationArgs = Schema.Struct({
  novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定或单书项目解析" })),
  ids: Schema.mutable(Schema.Array(Schema.String)).annotate({ description: "本轮激活的技法 ID 列表（0–20 条；空列表仅 replace 模式可清空）" }),
  chapter_id: Schema.optional(Schema.String.annotate({ description: "章节 ID；与 chapter_number 二选一，同时提供时必须指向同一章" })),
  chapter_number: Schema.optional(IntegerInput.annotate({ description: "章节序号（从 1 开始）；与 chapter_id 二选一" })),
  purpose: Schema.optional(
    Schema.Literals(["draft", "revise"]).annotate({ description: "当前写作阶段；只允许 draft/revise，默认 draft" }),
  ),
  mode: Schema.optional(
    Schema.Literals(["replace", "add"]).annotate({ description: "replace=替换（默认，空列表清空）；add=追加且合并后不超过 20 条" }),
  ),
  content_nature: Schema.optional(
    Schema.Literals(["general", "adult"]).annotate({
      description: "本章内容性质判断；缺省按 general 从紧处理，仅 adult 书且本章 adult 时放行受限技法",
    }),
  ),
  guidance: Schema.optional(
    Schema.String.annotate({
      description: "整合写作要点（≤3000 字符）；replace 传入（未传则清空旧 guidance），add 不改 guidance",
    }),
  ),
  sections: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({
          title: Schema.String.annotate({ description: "场景小节标题" }),
          points: Schema.mutable(
            Schema.Array(
              Schema.Struct({
                text: Schema.String.annotate({ description: "整合后的写作要点正文" }),
                ids: Schema.mutable(Schema.Array(Schema.String)).annotate({ description: "来源技法 id（须 ⊆ selected_ids）" }),
                reason: Schema.String.annotate({ description: "适用理由（为何适合本章场景/剧情需求）" }),
              }),
            ),
          ),
        }),
      ),
    ).annotate({ description: "结构化精挑要点（pipeline 使用）：工具校验 ids ⊆ selected_ids 且并集覆盖、渲染 guidance（≤3000 字符）" }),
  ),
  fallback: Schema.optional(
    Schema.Boolean.annotate({
      description: "工具内全库算法兜底：true 时忽略 ids/guidance/sections，由工具统一检索取实质相关信号并机械分组激活（ids 可传空数组）",
    }),
  ),
})

interface TechniqueActivationToolArgs {
  novel_id?: string
  ids: string[]
  chapter_id?: string
  chapter_number?: number
  purpose?: TechniqueActivationPurpose
  mode?: "replace" | "add"
  content_nature?: "general" | "adult"
  guidance?: string
  sections?: TechniqueCurationSection[]
  fallback?: boolean
}

async function executeTechniqueActivation(
  deps: { session: SessionDomain },
  args: TechniqueActivationToolArgs,
  ctx: ToolContext,
  title: "activate_techniques" | "confirm_techniques",
) {
  if (!readTechniqueInjection(ctx.directory)) {
    return {
      title,
      output: "当前项目处于技法 shadow 模式，本轮不建立或提供可用于写作的技法激活指导。",
      metadata: {
        shadow_mode: true,
        active_count: 0,
        active_ids: [],
        active_technique_count: 0,
        active_technique_ids: [],
        injected: 0,
        injected_ids: [],
      },
    }
  }
  const db = getDb(ctx.directory)
  const chapter = await resolveChapterTarget(deps.session, db, ctx.sessionID, ctx.directory, args)
  const purpose = args.purpose ?? "draft"
  const mode = args.mode ?? "replace"
  const allowAdult = await allowAdultForBooking(ctx.directory, chapter.novel_id, args.content_nature)

  const respond = (
    result: { entries: TechniqueEntry[]; activeIds: string[]; trimmedIds: string[]; guidance?: string | null },
    extra?: { fallback?: boolean },
  ) => {
    const guidance = result.guidance ?? null
    const lines: string[] = []
    if (result.entries.length === 0) {
      lines.push(`已清空第${chapter.order}章 ${purpose} 激活技法集合；writer/reviser 本轮不接收写作技法指导。`)
    } else if (guidance && guidance.trim().length > 0) {
      lines.push("═══ 写作技法指导（已激活）═══")
      lines.push(guidance.trimEnd())
      lines.push("")
      lines.push("已激活技法（id / 名称）：")
      lines.push(...formatActivatedTechniqueList(result.entries))
    } else {
      lines.push(formatTechniquesForPrompt(result.entries.map((entry) => ({ entry, matchScore: entry.confidence }))))
    }
    if (ctx.agent === "pipeline" && result.entries.length > 0) {
      lines.push("", "active_technique_briefs（原始指令，供 auditor 对照）：")
      for (const entry of result.entries) {
        lines.push(`- [${entry.id}] ${entry.name}（active）：${entry.instruction}`)
      }
    }
    return {
      title,
      output: lines.join("\n"),
      metadata: {
        novel_id: chapter.novel_id,
        chapter_id: chapter.id,
        chapter_number: chapter.order,
        purpose,
        mode,
        active_count: result.activeIds.length,
        active_ids: result.activeIds,
        active_technique_count: result.activeIds.length,
        active_technique_ids: result.activeIds,
        injected: result.entries.length,
        injected_ids: result.activeIds,
        trimmed_ids: result.trimmedIds,
        guidance,
        active_technique_briefs: result.entries.map((entry) => ({
          id: entry.id,
          name: entry.name,
          instruction: entry.instruction,
          source: "active" as const,
        })),
        shadow_mode: false,
        ...(extra?.fallback ? { fallback: true } : {}),
      },
    }
  }

  // ① 工具内全库算法兜底（fallback:true）：忽略 ids/guidance/sections。
  if (args.fallback === true) {
    const techniqueContext = await resolveTechniqueContext({
      novelId: chapter.novel_id,
      chapterNumber: chapter.order,
      purpose,
      contentNature: args.content_nature,
      directory: ctx.directory,
    })
    const fallbackResult = await applyTechniqueFallbackActivation({
      novelId: chapter.novel_id,
      chapterId: chapter.id,
      chapterNumber: chapter.order,
      purpose,
      context: techniqueContext,
      directory: ctx.directory,
    })
    if (!fallbackResult.ok) throw toolFailure(activationFailureCategory(fallbackResult.reason), fallbackResult.reason)
    return respond({ ...fallbackResult, guidance: fallbackResult.guidance }, { fallback: true })
  }

  // ② 结构化精挑（sections）：由工具代码校验 + 确定性渲染 guidance。
  if (args.sections !== undefined) {
    if (mode !== "replace") throw toolFailure("param_error", 'sections 精挑仅支持 mode="replace"')
    const poolState = readTechniquePoolState(db, chapter.novel_id, chapter.id, purpose)
    if (!poolState) {
      throw toolFailure(
        "state_conflict",
        `第${chapter.order}章 ${purpose} 尚无技法池记录，无法校验精挑；请改用 fallback: true。`,
        { code: "pool_missing" },
      )
    }
    const validation = validateTechniqueCuration({
      ids: args.ids,
      sections: args.sections,
      poolIds: poolState.poolIds,
      relevantIds: poolState.relevantIds,
    })
    if (!validation.ok) {
      if (ctx.directory) {
        recordMetrics(ctx.directory, {
          domain: "c6-technique",
          key: "technique.curation.invalid",
          delta: 1,
          chapter: chapter.order,
        })
      }
      throw toolFailure("param_error", `精挑校验失败：${validation.reason}`, { code: "curation_invalid" })
    }
    const result = await activateTechniqueSet(
      {
        novelId: chapter.novel_id,
        chapterId: chapter.id,
        purpose,
        ids: validation.ids,
        mode: "replace",
        channel: "curated",
        allowAdult,
        guidance: validation.guidance,
      },
      ctx.directory,
    )
    if (!result.ok) throw toolFailure(activationFailureCategory(result.reason), result.reason)
    if (ctx.directory && result.activeIds.length > 0) {
      recordMetrics(ctx.directory, {
        domain: "c6-technique",
        key: "technique.curated",
        delta: result.activeIds.length,
        chapter: chapter.order,
      })
    }
    return respond({ ...result, guidance: validation.guidance })
  }

  // ③ 手动 / 按需激活（兼容旧路径）
  const guidance = args.guidance !== undefined ? args.guidance.slice(0, GUIDANCE_MAX_CHARS) : undefined
  const result = await activateTechniqueSet(
    {
      novelId: chapter.novel_id,
      chapterId: chapter.id,
      purpose,
      ids: args.ids,
      mode,
      channel: "on_demand",
      allowAdult,
      ...(guidance !== undefined ? { guidance } : {}),
    },
    ctx.directory,
  )
  if (!result.ok) throw toolFailure(activationFailureCategory(result.reason), result.reason)
  const requestedActive = args.ids.filter((id) => result.activeIds.includes(id)).length
  if (ctx.directory) {
    recordMetricsBatch(ctx.directory, [
      ...(requestedActive > 0
        ? [{ domain: "c6-technique", key: "technique.activated", delta: requestedActive, chapter: chapter.order }]
        : []),
      ...(result.trimmedIds.length > 0
        ? [{ domain: "c6-technique", key: "technique.p7.trimmed", delta: result.trimmedIds.length, chapter: chapter.order }]
        : []),
    ])
  }
  const stateGuidance = readTechniqueActivationState(chapter.novel_id, chapter.id, purpose, ctx.directory)?.guidance ?? null
  return respond({ ...result, guidance: stateGuidance })
}

export const createTechniqueTools = (deps: { session: SessionDomain }) => ({
  record_technique_feedback: defineTool({
    description:
      "记录写作技法的使用反馈（auditor 专用）。注入开启时仅可评估本轮已激活技法；shadow 模式可评估已检索候选。反馈只写入当前书籍库。",
    args: Schema.Struct({
      technique_id: Schema.String.annotate({ description: "技法 ID" }),
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
      score: Schema.Number.annotate({ description: "技法运用效果评分 0-1，1 为效果显著" }),
      was_used: Schema.Boolean.annotate({ description: "技法是否在正文中被实际运用" }),
      comment: Schema.String.annotate({ description: "评语（可为空字符串）" }),
      purpose: Schema.optional(
        Schema.Literals(["draft", "revise"]).annotate({
          description: "对应激活阶段；省略时按本章最近更新的激活状态判定",
        }),
      ),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await requireToolNovelId(deps.session, db, ctx.sessionID, ctx.directory)
      const chapter = db
        .select({ id: ChapterTable.id, order: ChapterTable.order })
        .from(ChapterTable)
        .where(and(eq(ChapterTable.id, args.chapter_id), eq(ChapterTable.novel_id, novelId)))
        .get()
      if (!chapter) {
        throw toolFailure("not_found", `章节不存在或不属于当前书籍：${args.chapter_id}`, { code: "chapter_not_found" })
      }
      const entry = (await listTechniqueEntriesForNovel(novelId, ctx.directory)).find((item) => item.id === args.technique_id)
      if (!entry) {
        throw toolFailure("not_found", `技法不存在或不属于当前书籍：${args.technique_id.slice(0, 8)}`)
      }
      const injectionEnabled = readTechniqueInjection(ctx.directory)
      if (injectionEnabled) {
        const feedbackPurpose = resolveFeedbackPurpose(db, novelId, args.chapter_id, args.purpose)
        const active = db
          .select({ technique_id: TechniqueActivationTable.technique_id })
          .from(TechniqueActivationTable)
          .where(
            and(
              eq(TechniqueActivationTable.novel_id, novelId),
              eq(TechniqueActivationTable.chapter_id, args.chapter_id),
              eq(TechniqueActivationTable.technique_id, args.technique_id),
              eq(TechniqueActivationTable.active, 1),
              ...(feedbackPurpose ? [eq(TechniqueActivationTable.purpose, feedbackPurpose)] : []),
            ),
          )
          .get()
        if (!active) {
          throw toolFailure(
            "state_conflict",
            `技法 ${args.technique_id.slice(0, 8)} 不在本章本轮激活集合中；注入模式只允许评估已激活技法。`,
            { code: "technique_not_active" },
          )
        }
      }
      const score = Math.max(0, Math.min(1, args.score))
      const { recordFeedback, updateConfidenceFromFeedback } = await import("../technique-store.js")
      await recordFeedback(
        {
          techniqueId: args.technique_id,
          chapterId: args.chapter_id,
          score,
          wasUsed: args.was_used,
          comment: args.comment,
          source: injectionEnabled ? "active" : "shadow_candidate",
          createdAt: Date.now(),
        },
        ctx.directory,
      )
      await updateConfidenceFromFeedback(args.technique_id, ctx.directory)
      recordMetrics(ctx.directory, {
        domain: "c6-technique",
        key: "technique.feedback.recorded",
        delta: 1,
        chapter: chapter.order,
      })
      if (args.was_used) {
        recordMetrics(ctx.directory, {
          domain: "c6-technique",
          key: "technique.feedback.used",
          delta: 1,
          chapter: chapter.order,
        })
      }
      return {
        title: "record_technique_feedback",
        output: `已记录技法 ${args.technique_id.slice(0, 8)} 反馈（score=${score}，was_used=${args.was_used}）`,
        metadata: { technique_id: args.technique_id, chapter_id: args.chapter_id, score, was_used: args.was_used },
      }
    },
  }),

  save_technique: defineTool({
    description:
      "把提炼出的写作技法入库（对话学习流程专用）。自动执行质量过滤（模糊指令黑名单、指令长度、必须有原文证据）；与库中同名技法自动合并证据，或传 merge_target_id 显式合并到近似技法。合并只追加证据，不动已有技法的状态与置信度。技法始终写入当前书籍库；scope 只表示内容性质：general=通用写法，adult=专门用于成人/情色场景写法的技法。仅当技法本身专门指导成人内容时标 adult；通用叙事、文笔、对话、节奏与人物技法即使出自成人书籍或判断存疑也标 general（误标 adult 会在普通书与普通章节被召回闸门过滤）。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定或单书项目解析" })),
      name: Schema.String.annotate({ description: "技法名称" }),
      principle: Schema.String.annotate({ description: "抽象原则：技法本质概括" }),
      instruction: Schema.String.annotate({ description: "操作指令：可直接给写作模型的具体指令" }),
      scene_types: Schema.mutable(Schema.Array(Schema.String)).annotate({
        description:
          "适用场景类型列表（规范词表：action/dialogue/description/suspense/emotion_shift/transition/general，可多选，不确定或跨场景用 general）",
      }),
      level: Schema.Literals(["paragraph", "sentence", "dialogue", "description", "transition"]).annotate({
        description: `技法作用层级，判定必须按以下判据：${LEVEL_CRITERIA}`,
      }),
      evidence: Schema.Array(
        Schema.Struct({
          source_title: Schema.String.annotate({ description: "来源书名" }),
          source_location: Schema.String.annotate({ description: "来源位置（章节号）" }),
          excerpt: Schema.String.annotate({ description: "原文片段（逐字引用）" }),
          annotation: Schema.String.annotate({ description: "技法标注说明" }),
        }),
      ).annotate({ description: "证据列表（至少一条）" }),
      common_misuse: Schema.String.annotate({ description: "常见误用方式" }),
      when_to_use: Schema.optional(Schema.String.annotate({ description: "适用时机（可选）；例如：对话显得直白时" })),
      problem_tags: Schema.optional(
        Schema.mutable(Schema.Array(Schema.String)).annotate({
          description: "问题标签（可选）；例如：对话平淡、潜台词不足、转场生硬",
        }),
      ),
      scope: Schema.Literals(["general", "adult"]).annotate({
        description:
          "内容性质判断（必填）：general=通用写法；adult=专门用于成人/情色场景写法的技法。只影响当前书籍库召回闸门，不决定存储位置。通用技法或判断存疑时一律 general",
      }),
      merge_target_id: Schema.optional(Schema.String.annotate({ description: "显式合并目标技法 ID；不传时按同名/相似度自动合并（与 force_new 互斥）" })),
      force_new: Schema.optional(
        Schema.Boolean.annotate({ description: "显式跳过相似度自动合并直接新建（不能与 merge_target_id 同时传入）" }),
      ),
    }),
    async execute(args, ctx) {
      const { saveTechnique } = await import("../technique-learn.js")
      const db = getDb(ctx.directory)
      const novelId = await requireToolNovelId(deps.session, db, ctx.sessionID, ctx.directory, args.novel_id)
      const result = await saveTechnique(
        {
          name: args.name,
          principle: args.principle,
          instruction: args.instruction,
          sceneTypes: args.scene_types,
          level: args.level,
          evidence: args.evidence.map((e) => ({
            sourceTitle: e.source_title,
            sourceLocation: e.source_location,
            excerpt: e.excerpt,
            annotation: e.annotation,
          })),
          commonMisuse: args.common_misuse,
          scope: args.scope,
          whenToUse: args.when_to_use,
          problemTags: args.problem_tags,
          novelId,
        },
        args.merge_target_id,
        ctx.directory,
        { forceNew: args.force_new === true },
      )
      // 自评价埋点：learn 回流漏斗（created/merged 为回流，rejected 为过滤严格度信号）
      recordMetrics(ctx.directory, { domain: "c6-technique", key: `technique.learn.${result.action}`, delta: 1 })
      if (result.action === "rejected") {
        if (result.reason.includes("不能同时传入")) {
          throw toolFailure("param_error", `技法入库参数错误：${result.reason}`)
        }
        throw toolFailure(
          "content_rejected",
          `技法入库被拒绝：「${args.name}」${result.reason}。请给出具体可操作的指令并附原文证据后重试。`,
        )
      }
      if (result.action === "merged") {
        const via = result.matched_by === "similarity" && result.similarity !== undefined
          ? `（相似度 ${result.similarity.toFixed(2)}）`
          : result.matched_by === "explicit"
            ? "（显式指定）"
            : ""
        return {
          title: "save_technique",
          output: `已合并到技法 ${result.technique_id.slice(0, 8)}${via}`,
          metadata: {
            action: "merged",
            technique_id: result.technique_id,
            matched_by: result.matched_by,
            ...(result.similarity !== undefined ? { similarity: result.similarity } : {}),
          },
        }
      }
      const hints = result.similar_candidates ?? []
      return {
        title: "save_technique",
        output:
          `已入库技法「${args.name}」（unverified/0.5，id=${result.technique_id.slice(0, 8)}）` +
          (hints.length > 0
            ? `\n疑似同类候选（未合并；如确认同类可传 merge_target_id 显式合并）：\n${hints
                .map((hint) => `- [${hint.technique_id}] ${hint.name}（相似度 ${hint.similarity.toFixed(2)}）`)
                .join("\n")}`
            : ""),
        metadata: {
          action: "created",
          technique_id: result.technique_id,
          ...(hints.length > 0 ? { similar_candidates: hints } : {}),
        },
      }
    },
  }),


  save_chapter_techniques: defineTool({
    description:
      "章节流程技法批量入库（AI 拆章/逐章学习专用）：以真实 chapter_id 或 chapter_number 定位章节并自动确定书名与「第 N 章 章题」，调用方只需提供技法与 excerpt/annotation 证据，禁止手工填写 source_title/source_location。chapter_id 与 chapter_number 至少提供一个；同时提供时必须指向同一章。每条摘录须可追溯至该章当前正文或 AI 拆章已消费草稿的无标题存档原文。逐项返回 created/merged/rejected，单项内容拒绝不影响其他合法项；可写项单事务结算，存储异常整体回滚。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定书籍或单书项目解析，且必须与章节所属书籍一致" })),
      chapter_id: Schema.optional(Schema.String.annotate({ description: "真实章节 ID（来自 list_chapters / import_split_commit 返回）；与 chapter_number 二选一" })),
      chapter_number: Schema.optional(IntegerInput.annotate({ description: "章节序号（从 1 开始）；与 chapter_id 二选一，同时提供时必须指向同一章" })),
      techniques: Schema.Array(
        Schema.Struct({
          name: Schema.String.annotate({ description: "技法名称" }),
          principle: Schema.String.annotate({ description: "抽象原则：技法本质概括" }),
          instruction: Schema.String.annotate({ description: "操作指令：可直接给写作模型的具体指令" }),
          scene_types: Schema.mutable(Schema.Array(Schema.String)).annotate({
            description: "适用场景类型列表（action/dialogue/description/suspense/emotion_shift/transition/general，可多选）",
          }),
          level: Schema.Literals(["paragraph", "sentence", "dialogue", "description", "transition"]).annotate({
            description: `技法作用层级，判定必须按以下判据：${LEVEL_CRITERIA}`,
          }),
          evidence: Schema.Array(
            Schema.Struct({
              excerpt: Schema.String.annotate({ description: "原文逐字摘录（须存在于落章正文或允许的存档原文）" }),
              annotation: Schema.String.annotate({ description: "技法标注说明" }),
            }),
          ).annotate({ description: "证据列表（至少一条；来源书名与章节位置由系统填充）" }),
          common_misuse: Schema.String.annotate({ description: "常见误用方式" }),
          when_to_use: Schema.optional(Schema.String.annotate({ description: "适用时机（可选）；例如：对话显得直白时" })),
          problem_tags: Schema.optional(
            Schema.mutable(Schema.Array(Schema.String)).annotate({
              description: "问题标签（可选）；例如：对话平淡、潜台词不足、转场生硬",
            }),
          ),
          scope: Schema.Literals(["general", "adult"]).annotate({ description: "内容性质：general=通用写法；adult=专门用于成人/情色场景写法的技法（通用写法或存疑一律 general）" }),
          force_new: Schema.optional(Schema.Boolean.annotate({ description: "显式跳过相似度自动合并直接新建（默认 false）" })),
        }),
      ).annotate({ description: "待入库技法数组" }),
    }),
    async execute(args, ctx) {
      const { preflightTechnique, saveTechniqueTx } = await import("../technique-learn.js")
      const db = getDb(ctx.directory)
      const chapter = await resolveChapterTarget(deps.session, db, ctx.sessionID, ctx.directory, args)
      const novel = db.select({ title: NovelTable.title }).from(NovelTable).where(eq(NovelTable.id, chapter.novel_id)).get()
      if (novel === undefined)
        throw toolFailure("not_found", `章节所属书籍不存在：${chapter.novel_id}`, { code: "novel_not_found" })

      // 可追溯文本集合：当前落章正文 + AI 拆章已消费草稿对应的无标题存档切片（哈希一致时）
      const normalizeNewlines = (value: string) => value.replace(/\r\n?/g, "\n")
      const allowedTexts = [normalizeNewlines(chapter.content)]
      const consumedDraft = db
        .select()
        .from(NovelSplitDraftTable)
        .where(eq(NovelSplitDraftTable.chapter_id, chapter.id))
        .all()
        .find((row) => row.status === "consumed")
      if (consumedDraft !== undefined) {
        const archive = await getNovelArchive(chapter.novel_id, ctx.directory)
        const archivePath = archive === undefined ? undefined : join(ctx.directory, archive.file_path)
        if (archive !== undefined && archivePath !== undefined && existsSync(archivePath)) {
          const bytes = readFileSync(archivePath)
          if (createHash("sha256").update(bytes).digest("hex") === consumedDraft.archive_text_hash) {
            const text = bytes.toString("utf8")
            const block = Option.flatMap(
              Schema.decodeUnknownOption(Schema.UnknownFromJsonString)(consumedDraft.title_block_json),
              (value) =>
                Schema.decodeUnknownOption(
                  Schema.Struct({ heading_ranges: Schema.Array(Schema.Struct({ start: Schema.Number, end: Schema.Number })) }),
                )(value),
            )
            if (block._tag === "Some") {
              const excluded = block.value.heading_ranges
              const slice = text.slice(consumedDraft.window_cursor, consumedDraft.end_offset)
              const paragraphs: string[] = []
              let cursor = 0
              while (cursor < slice.length) {
                const lineEnd = slice.indexOf("\n", cursor)
                const stop = lineEnd === -1 ? slice.length : lineEnd
                const absolute = consumedDraft.window_cursor + cursor
                if (!excluded.some((range) => absolute >= range.start && absolute < range.end)) {
                  const line = slice.slice(cursor, stop).trim()
                  if (line.length > 0) paragraphs.push(line)
                }
                if (lineEnd === -1) break
                cursor = lineEnd + 1
              }
              allowedTexts.push(normalizeNewlines(paragraphs.join("\n\n")))
            }
          }
        }
      }

      const sourceTitle = novel.title
      const sourceLocation = `第 ${chapter.order} 章 ${chapter.title}`
      type Prepared = { index: number; name: string; input: Parameters<typeof saveTechniqueTx>[1]; forceNew: boolean }
      const results: Array<{
        index: number
        name: string
        action: "created" | "merged" | "rejected"
        technique_id?: string
        reason?: string
        matched_by?: "explicit" | "name" | "similarity"
        similarity?: number
        similar_candidates?: Array<{ technique_id: string; name: string; similarity: number }>
      }> = []
      const writable: Prepared[] = []

      for (const [index, item] of args.techniques.entries()) {
        if (item.evidence.length === 0) {
          results.push({ index, name: item.name, action: "rejected", reason: "缺少原文证据" })
          continue
        }
        const untraceable = item.evidence.find(
          (e) => e.excerpt.trim().length === 0 || !allowedTexts.some((text) => text.includes(normalizeNewlines(e.excerpt))),
        )
        if (untraceable !== undefined) {
          results.push({ index, name: item.name, action: "rejected", reason: `source_mismatch：摘录无法在落章正文或允许的存档原文中追溯（${untraceable.excerpt.slice(0, 30)}）` })
          continue
        }
        const input: Prepared["input"] = {
          name: item.name,
          principle: item.principle,
          instruction: item.instruction,
          sceneTypes: item.scene_types,
          level: item.level,
          evidence: item.evidence.map((e) => ({ sourceTitle, sourceLocation, excerpt: e.excerpt, annotation: e.annotation })),
          commonMisuse: item.common_misuse,
          scope: item.scope,
          whenToUse: item.when_to_use,
          problemTags: item.problem_tags,
          novelId: chapter.novel_id,
        }
        const preflight = preflightTechnique(input)
        if (!preflight.ok) {
          results.push({ index, name: item.name, action: "rejected", reason: preflight.reason })
          continue
        }
        writable.push({ index, name: item.name, input, forceNew: item.force_new === true })
      }

      // 可写项单事务结算：任何意外存储异常整体回滚并以工具失败抛出，不伪装部分成功
      if (writable.length > 0) {
        const settled = withTransaction(db, (tx) =>
          writable.map((entry) => {
            const saved = saveTechniqueTx(tx, entry.input, undefined, { forceNew: entry.forceNew })
            if (saved.action === "rejected")
              throw toolFailure("internal", `技法「${entry.name}」预检后写入异常：${saved.reason}`)
            if (saved.action === "merged") {
              return {
                index: entry.index,
                name: entry.name,
                action: saved.action,
                technique_id: saved.technique_id,
                matched_by: saved.matched_by,
                ...(saved.similarity !== undefined ? { similarity: saved.similarity } : {}),
              }
            }
            return {
              index: entry.index,
              name: entry.name,
              action: saved.action,
              technique_id: saved.technique_id,
              ...(saved.similar_candidates ? { similar_candidates: saved.similar_candidates } : {}),
            }
          }),
        )
        results.push(...settled)
      }
      results.sort((a, b) => a.index - b.index)
      const created = results.filter((r) => r.action === "created").length
      const merged = results.filter((r) => r.action === "merged").length
      const rejected = results.filter((r) => r.action === "rejected").length
      if (ctx.directory) {
        recordMetricsBatch(ctx.directory, [
          { domain: "c6-technique", key: "technique.learn.created", delta: created },
          { domain: "c6-technique", key: "technique.learn.merged", delta: merged },
          { domain: "c6-technique", key: "technique.learn.rejected", delta: rejected },
        ])
      }
      const lines = results.map((r) =>
        r.action === "rejected"
          ? `- [${r.index}] ${r.name}：rejected（${r.reason}）`
          : `- [${r.index}] ${r.name}：${r.action}（${r.technique_id?.slice(0, 8)}）`,
      )
      return {
        title: "save_chapter_techniques",
        output: [`第 ${chapter.order} 章技法批量结算：新增 ${created}、合并 ${merged}、拒绝 ${rejected}（仅可针对 rejected 项修正后重提）`, ...lines].join("\n"),
        metadata: { novel_id: chapter.novel_id, chapter_id: chapter.id, created, merged, rejected, results },
      }
    },
  }),

  search_techniques: defineTool({
    description:
      "检索当前书籍的写作技法库。支持自然语言问题 query、任务阶段 purpose、可选章节与内容性质上下文、场景/层级/状态过滤与 cursor 分页；返回紧凑候选卡（id、名称、适用时机、匹配原因、指令摘要）。query 为空时返回分类浏览信息；writer/reviser 在 shadow 模式下不获得可用于写作的技法内容。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定或单书项目解析" })),
      query: Schema.optional(Schema.String.annotate({ description: "自然语言写作问题，例如「对话太平缺少潜台词」" })),
      keyword: Schema.optional(Schema.String.annotate({ description: "名称/原则/指令关键词（不区分大小写）" })),
      purpose: Schema.optional(
        Schema.Literals(["outline", "draft", "revise", "audit"]).annotate({ description: "当前任务阶段，默认按 draft 检索" }),
      ),
      chapter_id: Schema.optional(Schema.String.annotate({ description: "可选章节 ID；用于复用章节大纲与场景上下文" })),
      chapter_number: Schema.optional(IntegerInput.annotate({ description: "可选章节序号；与 chapter_id 二选一，同时提供时必须指向同一章" })),
      content_nature: Schema.optional(
        Schema.Literals(["general", "adult"]).annotate({
          description: "当前章节内容性质；缺省按 general 从紧处理，仅成人书且本章 adult 时放行受限技法",
        }),
      ),
      scene_type: Schema.optional(
        Schema.String.annotate({
          description: "场景类型过滤（规范词表：action/dialogue/description/suspense/emotion_shift/transition/general）",
        }),
      ),
      level: Schema.optional(
        Schema.Literals(["paragraph", "sentence", "dialogue", "description", "transition"]).annotate({
          description: `技法作用层级过滤，层级判定判据：${LEVEL_CRITERIA}`,
        }),
      ),
      status: Schema.optional(
        Schema.Literals(["unverified", "verified", "shadow", "archived"]).annotate({ description: "状态过滤" }),
      ),
      limit: Schema.optional(IntegerInput.annotate({ description: "返回条数上限，默认 10，最大 50" })),
      cursor: Schema.optional(Schema.String.annotate({ description: "上一页返回的翻页游标" })),
    }),
    async execute(args, ctx) {
      const blocked = shadowBlockedForWriting(ctx, ctx.directory)
      if (blocked) {
        return {
          title: "search_techniques",
          output: blocked,
          metadata: { count: 0, matched: 0, total: 0, shadow_mode: true, empty_reason: "shadow_mode" },
        }
      }
      const { searchTechniques } = await import("../technique-learn.js")
      const db = getDb(ctx.directory)
      const context = await resolveOptionalChapterContext(deps.session, db, ctx.sessionID, ctx.directory, args)
      const queryText = (args.query ?? args.keyword ?? "").trim()
      const allowAdult = await allowAdultForBooking(ctx.directory, context.novelId, args.content_nature)
      const inferredScenes =
        args.scene_type === undefined && (context.chapter !== undefined || queryText.length > 0)
          ? inferChapterSceneTypes(
              context.chapter?.title,
              [context.outline, queryText, context.chapter?.content?.slice(-2000) ?? ""].filter(Boolean).join("\n"),
              context.sceneChecklist,
            )
          : undefined
      const contextText = [
        context.outline,
        args.purpose === "revise" ? (context.chapter?.content?.slice(-3000) ?? "") : "",
        args.query && args.keyword ? args.keyword : "",
      ]
        .filter(Boolean)
        .join("\n")
      const result = await searchTechniques(
        {
          novelId: context.novelId,
          query: args.query,
          keyword: args.keyword,
          purpose: args.purpose,
          sceneType: args.scene_type,
          sceneTypes: inferredScenes,
          contextText: contextText || undefined,
          level: args.level,
          status: args.status,
          limit: args.limit,
          cursor: args.cursor,
          allowAdult,
          chapterOrder: context.chapter?.order,
        },
        ctx.directory,
      )
      recordMetrics(
        ctx.directory,
        result.count > 0
          ? { domain: "c6-technique", key: "technique.pulled", delta: result.count, chapter: context.chapter?.order }
          : { domain: "c6-technique", key: "technique.search.empty", delta: 1, chapter: context.chapter?.order },
      )
      const categories: string[] = []
      if (result.count > 0 && queryText.length === 0 && args.scene_type === undefined && args.level === undefined && args.status === undefined) {
        const sceneSummary = Object.entries(result.sceneCounts)
          .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
          .slice(0, 8)
          .map(([scene, count]) => `${scene}:${count}`)
          .join(" · ")
        const problemSummary = result.problemTagCounts
          .slice(0, 8)
          .map((item) => `${item.tag}:${item.count}`)
          .join(" · ")
        if (sceneSummary) categories.push(`场景分类：${sceneSummary}`)
        if (problemSummary) categories.push(`问题标签：${problemSummary}`)
      }
      let output: string
      if (result.count > 0) {
        output = [...categories, ...result.lines, ...(result.nextCursor ? [`下一页 cursor：${result.nextCursor}`] : [])].join("\n")
      } else if (result.matched > 0 && args.cursor) {
        output = "没有更多结果"
      } else if (result.emptyReason === "library_empty") {
        output = "本书技法库为空（停用/归档条目不计入可检索技法）"
      } else if (result.emptyReason === "no_relevant") {
        output = `未找到与「${queryText}」相关的技法：本书库共 ${result.total} 条，但当前没有达到相关性门槛的候选；可换用更具体的问题词、场景类型后重试`
      } else {
        output = `过滤条件命中 0 条（无匹配条目）：库内共 ${result.total} 条（未验证 ${result.unverified} 条），可移除或放宽过滤条件后重试`
      }
      return {
        title: "search_techniques",
        output,
        metadata: {
          novel_id: context.novelId,
          count: result.count,
          matched: result.matched,
          total: result.total,
          unverified: result.unverified,
          ...(result.nextCursor ? { next_cursor: result.nextCursor } : {}),
          ...(result.emptyReason ? { empty_reason: result.emptyReason } : {}),
          scene_counts: result.sceneCounts,
          problem_tag_counts: result.problemTagCounts,
          shadow_mode: false,
        },
      }
    },
  }),

  read_technique: defineTool({
    description:
      "按技法 ID 读取完整原理、操作指令、常见误用、适用时机、问题标签、原文证据、使用统计与反馈摘要。执行当前书归属与内容性质双闸门；找不到或未通过闸门时明确失败，不泄露其他书条目。",
    args: Schema.Struct({
      technique_id: Schema.String.annotate({ description: "技法 ID（search_techniques 或快照候选返回）" }),
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定或单书项目解析" })),
      chapter_id: Schema.optional(Schema.String.annotate({ description: "可选章节 ID；用于内容性质判断与章节归属校验" })),
      chapter_number: Schema.optional(IntegerInput.annotate({ description: "可选章节序号；与 chapter_id 二选一" })),
      content_nature: Schema.optional(
        Schema.Literals(["general", "adult"]).annotate({ description: "当前章节内容性质；缺省按 general 从紧处理" }),
      ),
    }),
    async execute(args, ctx) {
      const blocked = shadowBlockedForWriting(ctx, ctx.directory)
      if (blocked) return { title: "read_technique", output: blocked, metadata: { shadow_mode: true } }
      const db = getDb(ctx.directory)
      const context = await resolveOptionalChapterContext(deps.session, db, ctx.sessionID, ctx.directory, args)
      if (!context.novelId) {
        throw toolFailure("not_found", "技法不存在或不属于当前书籍", { code: "technique_not_found" })
      }
      const entry = (await listTechniqueEntriesForNovel(context.novelId, ctx.directory)).find(
        (item) => item.id === args.technique_id,
      )
      if (!entry) {
        throw toolFailure("not_found", `技法不存在或不属于当前书籍：${args.technique_id.slice(0, 8)}`, {
          code: "technique_not_found",
        })
      }
      if (entry.status === "archived" || entry.status === "retired") {
        throw toolFailure("state_conflict", `技法已停用或归档：${entry.name}`, { code: "technique_inactive" })
      }
      if (entry.scope === "adult" && !(await allowAdultForBooking(ctx.directory, context.novelId, args.content_nature))) {
        throw toolFailure("gate_blocked", "该技法未通过当前书籍与章节的内容性质闸门", { code: "technique_gate_blocked" })
      }
      const feedbackRows = db
        .select()
        .from(TechniqueFeedbackTable)
        .where(eq(TechniqueFeedbackTable.technique_id, entry.id))
        .orderBy(desc(TechniqueFeedbackTable.created_at))
        .all()
      const usedCount = feedbackRows.filter((row) => row.was_used === 1).length
      const averageScore =
        feedbackRows.length > 0 ? feedbackRows.reduce((sum, row) => sum + row.score, 0) / feedbackRows.length : 0
      const lines = [
        `技法：[${entry.id}] ${entry.name}（${entry.status}，置信度 ${entry.confidence.toFixed(2)}，${entry.scope}，${entry.level}）`,
        `适用场景：${entry.sceneTypes.join("、") || "general"}`,
        `适用时机：${entry.whenToUse?.trim() || "未标注"}`,
        `问题标签：${(entry.problemTags ?? []).join("、") || "未标注"}`,
        `原则：${entry.principle}`,
        `做法：${entry.instruction}`,
        `避免：${entry.commonMisuse?.trim() || "未标注"}`,
        `使用：累计 ${entry.usageCount} 次${entry.lastUsedAt !== null ? `，最近 ${new Date(entry.lastUsedAt).toISOString()}` : "，尚未使用"}`,
        `反馈：共 ${feedbackRows.length} 条，实际使用 ${usedCount} 条，平均评分 ${averageScore.toFixed(2)}`,
      ]
      const recentFeedback = feedbackRows.slice(0, 3)
      if (recentFeedback.length > 0) {
        lines.push("最近反馈：")
        for (const row of recentFeedback) {
          const comment = row.comment.trim() ? `：${row.comment.trim()}` : ""
          lines.push(`- ${row.was_used === 1 ? "已使用" : "未使用"}，评分 ${row.score.toFixed(2)}${comment}`)
        }
      }
      if (entry.evidence.length > 0) {
        lines.push("证据：")
        for (const evidence of entry.evidence) {
          lines.push(`- 《${evidence.sourceTitle}》${evidence.sourceLocation}：${evidence.excerpt}（${evidence.annotation}）`)
        }
      }
      return {
        title: "read_technique",
        output: lines.join("\n"),
        metadata: {
          novel_id: context.novelId,
          technique_id: entry.id,
          status: entry.status,
          scope: entry.scope,
          feedback_count: feedbackRows.length,
          used_count: usedCount,
        },
      }
    },
  }),

  activate_techniques: defineTool({
    description:
      "为当前章节与用途（draft/revise）设置本轮激活写作技法集合。replace（默认）以 ids 替换集合（0–20 条，空列表清空）；add 在现有集合上追加，合并后 1–20 条，超过上限拒绝。支持三种用法：① 手动 replace/add（ids + 可选 guidance）；② 结构化精挑 sections（{title, points:[{text, ids, reason}]}，由工具代码校验池内 id、要点 ids ⊆ selected_ids 且并集覆盖、reason 非空、渲染 guidance ≤3000 字符）；③ fallback:true（忽略 ids/guidance/sections，由工具在全库做统一检索并机械分组兜底）。校验当前书归属、停用/归档与内容性质双闸门，返回『写作技法指导』（整合要点 + 激活 id/名称清单）；writer/reviser 遇到具体问题时应先 search_techniques，再以 mode=add 增补。",
    args: techniqueActivationArgs,
    async execute(args, ctx) {
      return executeTechniqueActivation(deps, args, ctx, "activate_techniques")
    },
  }),

  confirm_techniques: defineTool({
    description:
      "activate_techniques 的兼容别名。提供 chapter_id/chapter_number 时按当前章节写入激活集合并返回『写作技法指导』；未提供章节时仅按预算格式化校验过的技法，不写入激活记录、不累计使用次数。",
    args: techniqueActivationArgs,
    async execute(args, ctx) {
      if (args.chapter_id !== undefined || args.chapter_number !== undefined) {
        return executeTechniqueActivation(deps, args, ctx, "confirm_techniques")
      }
      const blocked = shadowBlockedForWriting(ctx, ctx.directory)
      if (blocked) {
        return {
          title: "confirm_techniques",
          output: blocked,
          metadata: { injected: 0, injected_ids: [], shadow_mode: true },
        }
      }
      const { confirmTechniques } = await import("../technique-learn.js")
      const db = getDb(ctx.directory)
      const novelId = await resolveOptionalTechniqueNovel(deps.session, db, ctx.sessionID, ctx.directory, args.novel_id)
      const allowAdult = await allowAdultForBooking(ctx.directory, novelId, args.content_nature)
      const { section, injected, injected_ids, trimmed_ids } = await confirmTechniques(args.ids, ctx.directory, {
        novelId,
        allowAdult,
      })
      return {
        title: "confirm_techniques",
        output:
          section === ""
            ? args.ids.length === 0
              ? "（无有效技法 ID，本轮不注入写作技法指导）"
              : "没有可用技法（不存在、已停用或未通过内容性质闸门），本轮不注入写作技法指导"
            : section,
        metadata: {
          novel_id: novelId,
          injected,
          injected_ids,
          trimmed_ids,
          active_count: 0,
          active_ids: [],
          active_technique_count: 0,
          active_technique_ids: [],
          shadow_mode: false,
        },
      }
    },
  }),

  record_technique_feedback_batch: defineTool({
    description:
      "批量记录写作技法的使用反馈（auditor 专用）。items 1–20 条：was_used=true 必填 score（0–1），was_used=false 可省略 score/comment（score 记 0）；按 (technique_id, chapter_id) 幂等 upsert；逐条校验并返回 saved/rejected（局部失败不阻断其余合法条目，章节不存在等结构性错误整批失败）；同批重复 technique_id 以最后一条为准。",
    args: Schema.Struct({
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
      purpose: Schema.optional(
        Schema.Literals(["draft", "revise"]).annotate({
          description: "对应激活阶段；省略时按本章最近更新的激活状态判定",
        }),
      ),
      items: Schema.mutable(
        Schema.Array(
          Schema.Struct({
            technique_id: Schema.String.annotate({ description: "技法 ID" }),
            was_used: Schema.Boolean.annotate({ description: "技法是否在正文中被实际运用" }),
            score: Schema.optional(Schema.Number.annotate({ description: "技法运用效果评分 0-1；was_used=true 必填" })),
            comment: Schema.optional(Schema.String.annotate({ description: "评语；was_used=false 可省略" })),
          }),
        ),
      ).annotate({ description: "待提交的反馈列表（1–20 条）" }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await requireToolNovelId(deps.session, db, ctx.sessionID, ctx.directory)
      const chapter = db
        .select({ id: ChapterTable.id, order: ChapterTable.order })
        .from(ChapterTable)
        .where(and(eq(ChapterTable.id, args.chapter_id), eq(ChapterTable.novel_id, novelId)))
        .get()
      if (!chapter) {
        throw toolFailure("not_found", `章节不存在或不属于当前书籍：${args.chapter_id}`, { code: "chapter_not_found" })
      }
      if (args.items.length === 0 || args.items.length > 20) {
        throw toolFailure("param_error", `items 必须为 1–20 条（收到 ${args.items.length} 条）`)
      }
      const injectionEnabled = readTechniqueInjection(ctx.directory)
      const entries = await listTechniqueEntriesForNovel(novelId, ctx.directory)
      const entryIds = new Set(entries.map((entry) => entry.id))
      const activeIds = new Set<string>()
      if (injectionEnabled) {
        const feedbackPurpose = resolveFeedbackPurpose(db, novelId, args.chapter_id, args.purpose)
        const rows = db
          .select({ technique_id: TechniqueActivationTable.technique_id })
          .from(TechniqueActivationTable)
          .where(
            and(
              eq(TechniqueActivationTable.novel_id, novelId),
              eq(TechniqueActivationTable.chapter_id, args.chapter_id),
              eq(TechniqueActivationTable.active, 1),
              ...(feedbackPurpose ? [eq(TechniqueActivationTable.purpose, feedbackPurpose)] : []),
            ),
          )
          .all()
        for (const row of rows) activeIds.add(row.technique_id)
      }

      const deduped = new Map<string, { item: (typeof args.items)[number]; index: number }>()
      args.items.forEach((item, index) => deduped.set(item.technique_id, { item, index }))

      const rejected: Array<{ index: number; technique_id: string; reason: string }> = []
      const valid: Array<{ techniqueId: string; score: number; wasUsed: boolean; comment: string }> = []
      for (const { item, index } of deduped.values()) {
        const techniqueId = typeof item.technique_id === "string" ? item.technique_id.trim() : ""
        if (!techniqueId || !entryIds.has(techniqueId)) {
          rejected.push({ index, technique_id: techniqueId, reason: "技法不存在或不属于当前书籍" })
          continue
        }
        if (injectionEnabled && !activeIds.has(techniqueId)) {
          rejected.push({ index, technique_id: techniqueId, reason: "不在本章本轮激活集合中；注入模式只允许评估已激活技法" })
          continue
        }
        if (item.was_used) {
          if (item.score === undefined || !Number.isFinite(item.score)) {
            rejected.push({ index, technique_id: techniqueId, reason: "was_used=true 缺少有效 score" })
            continue
          }
        }
        const score = item.was_used ? Math.max(0, Math.min(1, item.score as number)) : 0
        valid.push({ techniqueId, score, wasUsed: item.was_used, comment: item.comment ?? "" })
      }

      const source = injectionEnabled ? ("active" as const) : ("shadow_candidate" as const)
      const { recordFeedback, updateConfidenceFromFeedback } = await import("../technique-store.js")
      for (const item of valid) {
        await recordFeedback(
          {
            techniqueId: item.techniqueId,
            chapterId: args.chapter_id,
            score: item.score,
            wasUsed: item.wasUsed,
            comment: item.comment,
            source,
            createdAt: Date.now(),
          },
          ctx.directory,
        )
        await updateConfidenceFromFeedback(item.techniqueId, ctx.directory)
        recordMetrics(ctx.directory, {
          domain: "c6-technique",
          key: "technique.feedback.recorded",
          delta: 1,
          chapter: chapter.order,
        })
        if (item.wasUsed) {
          recordMetrics(ctx.directory, {
            domain: "c6-technique",
            key: "technique.feedback.used",
            delta: 1,
            chapter: chapter.order,
          })
        }
      }
      const lines = [`已保存 ${valid.length} 条技法反馈${rejected.length > 0 ? `，拒绝 ${rejected.length} 条` : ""}。`]
      for (const item of rejected) lines.push(`- 拒绝 item[${item.index}] ${item.technique_id.slice(0, 8)}：${item.reason}`)
      return {
        title: "record_technique_feedback_batch",
        output: lines.join("\n"),
        metadata: {
          chapter_id: args.chapter_id,
          source,
          saved: valid.length,
          rejected,
        },
      }
    },
  }),

  read_technique_pool: defineTool({
    description:
      "读取本章该用途的技法池卡片（只读，curator 专用）。返回池内条目：id、名称、场景、适用时机、问题标签、近20章战绩、置信度与指令摘要。",
    args: Schema.Struct({
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
      purpose: Schema.optional(Schema.Literals(["draft", "revise"]).annotate({ description: "用途；默认 draft" })),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const chapter = db
        .select({ id: ChapterTable.id, novel_id: ChapterTable.novel_id, order: ChapterTable.order })
        .from(ChapterTable)
        .where(eq(ChapterTable.id, args.chapter_id))
        .get()
      if (!chapter) throw toolFailure("not_found", `章节不存在：${args.chapter_id}`, { code: "chapter_not_found" })
      const purpose = args.purpose ?? "draft"
      const state = readTechniquePoolState(db, chapter.novel_id, args.chapter_id, purpose)
      if (!state) {
        return {
          title: "read_technique_pool",
          output: `第${chapter.order}章 ${purpose} 尚无技法池记录（尚未抽样或已进入激活状态）。`,
          metadata: { chapter_id: args.chapter_id, purpose, pool_count: 0, pool_ids: [], relevant_count: 0, relevant_ids: [] },
        }
      }
      const entries = await listTechniqueEntriesForNovel(chapter.novel_id, ctx.directory)
      const byId = new Map(entries.map((entry) => [entry.id, entry]))
      const usage = loadTechniqueUsageStats(db, chapter.order)
      const emptyStats = { feedbackCount: 0, usedCount: 0, avgScore: null, utility: null, allTimeUsedCount: 0 }
      const cards = state.poolIds.flatMap((id) => {
        const entry = byId.get(id)
        if (!entry) return []
        return [formatTechniquePoolCard(entry, usage.get(id) ?? emptyStats)]
      })
      const lines = [
        `第${chapter.order}章 ${purpose} 技法池：共 ${cards.length} 条（其中达到实质相关信号 ${state.relevantIds.length} 条）。`,
        "以下为池内卡片（仅供精挑；未激活条目不作为 writer 正文指令）：",
        ...cards,
      ]
      return {
        title: "read_technique_pool",
        output: lines.join("\n"),
        metadata: {
          chapter_id: args.chapter_id,
          purpose,
          pool_count: cards.length,
          pool_ids: state.poolIds,
          relevant_count: state.relevantIds.length,
          relevant_ids: state.relevantIds,
        },
      }
    },
  }),

  verify_technique: defineTool({
    description:
      "作者确认转正：把当前书籍库的 unverified 技法显式流转为 verified。反馈积累只推置信度，状态流转必须经作者确认；转正后在统一技法检索排序中获得已验证权重，不再进入已移除的独立记忆注入技巧卡通道。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定或单书项目解析" })),
      technique_id: Schema.String.annotate({ description: "技法 ID（search_techniques 拿）" }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await requireToolNovelId(deps.session, db, ctx.sessionID, ctx.directory, args.novel_id)
      const target = (await listTechniqueEntriesForNovel(novelId, ctx.directory)).find(
        (entry) => entry.id === args.technique_id,
      )
      if (!target) {
        throw toolFailure("not_found", `转正失败：技法不存在或不属于当前书籍：${args.technique_id.slice(0, 8)}`)
      }
      const { verifyTechnique } = await import("../technique-store.js")
      const result = await verifyTechnique(args.technique_id, ctx.directory)
      if (!result.ok) {
        if (result.error.startsWith("技法不存在")) {
          throw toolFailure(
            "not_found",
            `转正失败：${result.error}。请用 search_techniques 查看现存技法 ID 后重试。`,
          )
        }
        throw toolFailure("state_conflict", `转正失败：${result.error}`)
      }
      recordMetrics(ctx.directory, { domain: "c6-technique", key: "technique.verified", delta: 1 })
      return { title: "verify_technique", output: `技法 ${args.technique_id.slice(0, 8)} 已经作者确认转正（verified）` }
    },
  }),

  promote_technique: defineTool({
    description:
      "技法固化：把当前书籍库的 verified 技法晋升进分层规范文件（.novel/instructions/<layer>.md，全书层 book / 卷层 volume-<n>），固化后技法行 retired 留痕、不再进入统一技法检索候选——规范通道接管（agent-instruction-layering）。仅在作者明确要求固化时调用；前提是技法已 verified（未转正先用 verify_technique 经作者确认）。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID（可选）；不传时按会话绑定或单书项目解析" })),
      technique_id: Schema.String.annotate({ description: "技法 ID（search_techniques 拿）" }),
      layer: Schema.optional(
        Schema.String.annotate({ description: "目标规范层：book（默认，全书生效）或 volume-<n>（第 n 卷）" }),
      ),
    }),
    async execute(args, ctx) {
      const layer = args.layer ?? "book"
      if (!/^(book|volume-\d+)$/.test(layer)) {
        throw toolFailure("param_error", `固化失败：layer 只能是 book 或 volume-<n>，收到：${layer}。请修正 layer 后重试。`)
      }
      const db = getDb(ctx.directory)
      const novelId = await requireToolNovelId(deps.session, db, ctx.sessionID, ctx.directory, args.novel_id)
      const { promoteTechniqueToSpec } = await import("../technique-learn.js")
      const result = await promoteTechniqueToSpec(args.technique_id, ctx.directory, layer, novelId)
      if (!result.ok) {
        if (result.error.startsWith("技法不存在")) {
          throw toolFailure(
            "not_found",
            `固化失败：${result.error}。请用 search_techniques 查看现存技法 ID 后重试。`,
          )
        }
        throw toolFailure("state_conflict", `固化失败：${result.error}`)
      }
      recordMetrics(ctx.directory, { domain: "c6-technique", key: "technique.promoted", delta: 1 })
      return {
        title: "promote_technique",
        output: `技法 ${args.technique_id.slice(0, 8)} 已固化进 ${result.spec_path}（技法行 retired 留痕，后续经写作规范通道注入）`,
        metadata: { technique_id: result.technique_id, spec_path: result.spec_path },
      }
    },
  }),
})
