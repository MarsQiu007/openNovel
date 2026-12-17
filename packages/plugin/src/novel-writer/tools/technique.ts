/**
 * technique 域写作工具（V2 版）。从 novel-writer.ts 机械转换，窗口期 V1 入口保留同名 zod 版；execute 函数体与 V1 逐字一致。
 */
import { createHash } from "crypto"
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { Option, Schema } from "effect"
import { and, eq } from "drizzle-orm"
import type { SessionDomain } from "../../v2/effect/session.js"
import { defineTool } from "../../v2/effect/tool.js"
import { IntegerInput } from "./integer-input.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { LEVEL_CRITERIA } from "../technique.js"
import { recordMetrics, recordMetricsBatch } from "../evaluate/metrics.js"
import { ChapterTable, getDb, getNovelArchive, NovelSplitDraftTable, NovelTable, withTransaction } from "../session-store.js"
import { requireToolNovelId } from "./session-novel.js"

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
        `章节 ${chapter.id} 属于书籍 ${chapter.novel_id}，与目标书籍 ${contextualNovelId} 不一致，禁止跨书入库。`,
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

export const createTechniqueTools = (deps: { session: SessionDomain }) => ({
  record_technique_feedback: defineTool({
    description:
      "记录写作技法的使用反馈（auditor 专用）。对 shadow-mode 检索到的技法，评估其在本章是否被有效运用，并给出评分。反馈只写入当前书籍库。",
    args: Schema.Struct({
      technique_id: Schema.String.annotate({ description: "技法 ID" }),
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
      score: Schema.Number.annotate({ description: "技法运用效果评分 0-1，1 为效果显著" }),
      was_used: Schema.Boolean.annotate({ description: "技法是否在正文中被实际运用" }),
      comment: Schema.String.annotate({ description: "评语（可为空字符串）" }),
    }),
    async execute(args, ctx) {
      const { recordFeedback, updateConfidenceFromFeedback } = await import("../technique-store.js")
      await recordFeedback(
        {
          techniqueId: args.technique_id,
          chapterId: args.chapter_id,
          score: Math.max(0, Math.min(1, args.score)),
          wasUsed: args.was_used,
          comment: args.comment,
          createdAt: Date.now(),
        },
        ctx.directory,
      )
      await updateConfidenceFromFeedback(args.technique_id, ctx.directory)
      return {
        title: "record_technique_feedback",
        output: `已记录技法 ${args.technique_id.slice(0, 8)} 反馈（score=${args.score}）`,
      }
    },
  }),

  save_technique: defineTool({
    description:
      "把提炼出的写作技法入库（对话学习流程专用）。自动执行质量过滤（模糊指令黑名单、指令长度、必须有原文证据）；与库中同名技法自动合并证据，或传 merge_target_id 显式合并到近似技法。合并只追加证据，不动已有技法的状态与置信度。技法始终写入当前书籍库；scope 只表示内容性质：general=通用写法，adult=专门用于成人/情色场景写法的技法。仅当技法本身专门指导成人内容时标 adult；通用叙事、文笔、对话、节奏与人物技法即使出自成人书籍或判断存疑也标 general（误标 adult 会在普通书与普通章节被召回闸门过滤）。",
    args: Schema.Struct({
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
      scope: Schema.Literals(["general", "adult"]).annotate({
        description:
          "内容性质判断（必填）：general=通用写法；adult=专门用于成人/情色场景写法的技法。只影响当前书籍库召回闸门，不决定存储位置。通用技法或判断存疑时一律 general",
      }),
      merge_target_id: Schema.optional(Schema.String.annotate({ description: "显式合并目标技法 ID；不传时按同名自动合并" })),
    }),
    async execute(args, ctx) {
      const { saveTechnique } = await import("../technique-learn.js")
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
        },
        args.merge_target_id,
        ctx.directory,
      )
      // 自评价埋点：learn 回流漏斗（created/merged 为回流，rejected 为过滤严格度信号）
      recordMetrics(ctx.directory, { domain: "c6-technique", key: `technique.learn.${result.action}`, delta: 1 })
      if (result.action === "rejected") {
        throw toolFailure(
          "content_rejected",
          `技法入库被拒绝：「${args.name}」${result.reason}。请给出具体可操作的指令并附原文证据后重试。`,
        )
      }
      if (result.action === "merged") {
        return {
          title: "save_technique",
          output: `已合并到技法 ${result.technique_id.slice(0, 8)}`,
          metadata: { action: "merged", technique_id: result.technique_id },
        }
      }
      return {
        title: "save_technique",
        output: `已入库技法「${args.name}」（unverified/0.5，id=${result.technique_id.slice(0, 8)}）`,
        metadata: { action: "created", technique_id: result.technique_id },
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
          scope: Schema.Literals(["general", "adult"]).annotate({ description: "内容性质：general=通用写法；adult=专门用于成人/情色场景写法的技法（通用写法或存疑一律 general）" }),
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
      type Prepared = { index: number; name: string; input: Parameters<typeof saveTechniqueTx>[1] }
      const results: Array<{ index: number; name: string; action: "created" | "merged" | "rejected"; technique_id?: string; reason?: string }> = []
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
        }
        const preflight = preflightTechnique(input)
        if (!preflight.ok) {
          results.push({ index, name: item.name, action: "rejected", reason: preflight.reason })
          continue
        }
        writable.push({ index, name: item.name, input })
      }

      // 可写项单事务结算：任何意外存储异常整体回滚并以工具失败抛出，不伪装部分成功
      if (writable.length > 0) {
        const settled = withTransaction(db, (tx) =>
          writable.map((entry) => {
            const saved = saveTechniqueTx(tx, entry.input)
            if (saved.action === "rejected")
              throw toolFailure("internal", `技法「${entry.name}」预检后写入异常：${saved.reason}`)
            return { index: entry.index, name: entry.name, action: saved.action, technique_id: saved.technique_id }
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
      "查询技法库现有技法（对话学习与召回评估共用）。可按名称关键词、场景类型、层级、状态过滤；返回每条技法的 id、名称、原则与指令摘要，供合并判断或多轮召回参考。状态过滤语义：缺省为全部；`verified` 需经反馈积累产生，新库条目常全部为 `unverified`。",
    args: Schema.Struct({
      keyword: Schema.optional(Schema.String.annotate({ description: "名称/原则/指令关键词（不区分大小写）" })),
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
      limit: Schema.optional(IntegerInput.annotate({ description: "返回条数上限，默认 10" })),
    }),
    async execute(args, ctx) {
      const { searchTechniques } = await import("../technique-learn.js")
      const { lines, count, total, unverified } = await searchTechniques(
        {
          keyword: args.keyword,
          sceneType: args.scene_type,
          level: args.level,
          status: args.status,
          limit: args.limit,
        },
        ctx.directory,
      )
      return {
        title: "search_techniques",
        output:
          count > 0
            ? lines.join("\n")
            : total === 0
              ? "本书技法库为空"
              : `过滤条件命中 0 条（无匹配条目）：库内共 ${total} 条（未验证 ${unverified} 条），可移除或放宽过滤条件后重试`,
        metadata: { count },
      }
    },
  }),

  confirm_techniques: defineTool({
    description:
      "确认本轮注入 writer prompt 的技法最终列表（pipeline 召回评估后调用）。逐个递增使用计数并记录饱和度账本（按章使用分布），按 1000 token 预算裁剪后返回『写作技法指导』段落文本——把返回文本原样放进 writer dispatch prompt。",
    args: Schema.Struct({
      ids: Schema.mutable(Schema.Array(Schema.String)).annotate({ description: "确认注入的技法 ID 列表（默认不超过 3 条）" }),
      chapter_number: Schema.optional(
        Schema.Number.annotate({ description: "本轮起草的章节序号（记入饱和度账本按章分布；缺省只累计总量）" }),
      ),
    }),
    async execute(args, ctx) {
      const { confirmTechniques } = await import("../technique-learn.js")
      const { section, injected } = await confirmTechniques(args.ids, ctx.directory, args.chapter_number)
      return {
        title: "confirm_techniques",
        output: section === "" ? "（无有效技法 ID，本轮不注入写作技法指导）" : section,
        metadata: { injected },
      }
    },
  }),

  verify_technique: defineTool({
    description:
      "作者确认转正：把 unverified 技法显式流转为 verified（agent-memory-system 转正门槛——反馈积累只推置信度，状态流转必须经作者确认）。仅在作者明确表示认可该技法后调用；confirmed 后技法进入记忆注入的本书技巧卡候选。",
    args: Schema.Struct({
      technique_id: Schema.String.annotate({ description: "技法 ID（search_techniques 拿）" }),
    }),
    async execute(args, ctx) {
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
      return { title: "verify_technique", output: `技法 ${args.technique_id.slice(0, 8)} 已经作者确认转正（verified）` }
    },
  }),

  promote_technique: defineTool({
    description:
      "技法固化：把 verified 技法晋升进分层规范文件（.novel/instructions/<layer>.md，全书层 book / 卷层 volume-<n>），固化后技法行 retired 留痕、不再进注入候选——规范通道接管（agent-instruction-layering）。仅在作者明确要求固化时调用；前提是技法已 verified（未转正先用 verify_technique 经作者确认）。",
    args: Schema.Struct({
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
      const { promoteTechniqueToSpec } = await import("../technique-learn.js")
      const result = await promoteTechniqueToSpec(args.technique_id, ctx.directory, layer)
      if (!result.ok) {
        if (result.error.startsWith("技法不存在")) {
          throw toolFailure(
            "not_found",
            `固化失败：${result.error}。请用 search_techniques 查看现存技法 ID 后重试。`,
          )
        }
        throw toolFailure("state_conflict", `固化失败：${result.error}`)
      }
      return {
        title: "promote_technique",
        output: `技法 ${args.technique_id.slice(0, 8)} 已固化进 ${result.spec_path}（技法行 retired 留痕，后续经写作规范通道注入）`,
        metadata: { technique_id: result.technique_id, spec_path: result.spec_path },
      }
    },
  }),
})
