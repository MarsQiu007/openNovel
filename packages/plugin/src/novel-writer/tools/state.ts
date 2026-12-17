/**
 * state 域写作工具（V2 版）。从 novel-writer.ts 机械转换，窗口期 V1 入口保留同名 zod 版；execute 函数体与 V1 逐字一致。
 */
import { Option, Schema } from "effect"
import { z } from "zod"
import { syncArcProgress } from "../arc-progress.js"
import { loadFullCharacterBindingView } from "../drift-guards.js"
import { persistStateDelta, validateStateDelta } from "../pipeline.js"
import {
  chapterSummaryBindingError,
  commitStateWithReport,
  FACT_TYPES,
  StateDeltaSchema,
} from "../state-commit.js"
import { getDb } from "../session-store.js"
import { defineTool } from "../../v2/effect/tool.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { resolveNovelId } from "./shared.js"

const optionalDataField = (description: string) => Schema.optional(Schema.Unknown).annotate({ description })

const StateDeltaDataInputSchema = Schema.StructWithRest(
  Schema.Struct({
    name: optionalDataField("character/location：名称；character create/update 必填"),
    role: optionalDataField("character：角色定位"),
    description: optionalDataField("character/relationship/world_entry/location/plot_thread：描述"),
    aliases: optionalDataField("character：称谓别名，字符串或字符串数组"),
    active: optionalDataField("character：是否活跃（0/1 或布尔值）"),
    location: optionalDataField("character：当前位置"),
    mood: optionalDataField("character：当前情绪"),
    summary: optionalDataField("character 状态摘要或 chapter_summary 章节摘要"),
    chapter_id: optionalDataField("chapter_summary：可省略，提交端自动使用工具参数 chapter_id；如提供必须一致"),
    key_events: optionalDataField("chapter_summary：关键事件字符串数组"),
    char_changes: optionalDataField("chapter_summary：角色变化字符串数组"),
    title: optionalDataField("plot_thread/world_entry/chapter_summary：标题"),
    status: optionalDataField("plot_thread/character：状态"),
    priority: optionalDataField("plot_thread：优先级字符串"),
    closed_at: optionalDataField("plot_thread：关闭时间戳"),
    progress: optionalDataField("plot_thread：进度描述"),
    content: optionalDataField("world_entry/foreshadow：正文或伏笔内容"),
    state: optionalDataField("foreshadow：planted/hinted/resolved/abandoned"),
    planted_chapter_id: optionalDataField("foreshadow：埋设章节 ID"),
    resolved_chapter_id: optionalDataField("foreshadow：回收章节 ID"),
    category: optionalDataField("world_entry/location：分类"),
    tone: optionalDataField("style：基调"),
    pov: optionalDataField("style：视角"),
    tense: optionalDataField("style：时态"),
    rules: optionalDataField("style：风格规则，字符串/数组/对象"),
    event: optionalDataField("timeline：事件描述（timeline create 必填）"),
    timestamp: optionalDataField("timeline：故事层时间标记"),
    relative_order: optionalDataField("timeline：相对顺序"),
    level: optionalDataField("tension：0-10 的张力值（tension create/update 必填）"),
    reason: optionalDataField("tension：评分依据"),
    char_a_id: optionalDataField("relationship：角色 A 的 ID、姓名或本地引用"),
    char_b_id: optionalDataField("relationship：角色 B 的 ID、姓名或本地引用"),
    char_a_name: optionalDataField("relationship：角色 A 姓名/称谓"),
    char_b_name: optionalDataField("relationship：角色 B 姓名/称谓"),
    char_a_ref: optionalDataField("relationship：角色 A 本地引用"),
    char_b_ref: optionalDataField("relationship：角色 B 本地引用"),
    type: optionalDataField("relationship：关系类型"),
    type_strength: optionalDataField("relationship：strong/weak"),
    importance: optionalDataField("character/world_entry/location：重要度 0-3"),
    quote: optionalDataField("可核验事实的逐字引句"),
    quote_span: optionalDataField("引句定位区间"),
    conflict_note: optionalDataField("冲突标注说明"),
    conflict_kind: optionalDataField("冲突类型"),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
).annotate({
  description:
    "按 fact_type 填写的事实数据对象。tension create/update 必须提供 level（0-10 数字）；timeline 仅 create 且必须提供 event；chapter_summary 的 chapter_id 可省略并由工具参数回填。",
})

const StateDeltaInputSchema = Schema.Struct({
  fact_type: Schema.Literals(FACT_TYPES).annotate({
    description: `事实类型：${FACT_TYPES.join(" / ")}`,
  }),
  action: Schema.Literals(["create", "update", "delete"]).annotate({ description: "操作类型：create / update / delete" }),
  entity_id: Schema.String.annotate({
    description: "实体 ID，必须非空；建议按类型使用 char_/rel_/plot_/fs_/world_/summary_/style_/time_/loc_/tension_ 前缀",
  }),
  data: StateDeltaDataInputSchema,
}).annotate({ description: "单条 observer delta；字段必须放在 data 对象内" })

const StateDeltaInputArraySchema = Schema.Array(StateDeltaInputSchema).annotate({
  description:
    "observer 产出并经 reflector 校验通过的 delta 数组。直接传数组，不要再次序列化为字符串；chapter_summary 的 data.chapter_id 可省略。",
})

const formatDeltaValidationError = (error: unknown): string => {
  if (error instanceof z.ZodError) return z.prettifyError(error)
  return error instanceof Error ? error.message : String(error)
}

export const stateTools = {
  validate_state_delta: defineTool({
    description: "验证状态变更。检查当前章节是否有有效的状态变更需要提交。流水线步骤6（reflect）。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const result = await validateStateDelta(novelId, args.chapter_id, ctx.directory)
      return { title: "validate_state_delta", output: result.message, metadata: { status: result.status } }
    },
  }),
  commit_state_delta: defineTool({
    description:
      "提交状态变更到持久层（仅章节元数据）。注意：此工具只写入 chapter_summary 条目（标题/字数/状态/序号），不提取角色状态、剧情线索、伏笔等变更。完整状态提交请使用 commit_observer_delta 工具传入 observer/reflector 校验的 delta 数组（兼容 delta_json）。流水线步骤7（sync）应使用 commit_observer_delta，非此工具。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      const result = await persistStateDelta(novelId, args.chapter_id, ctx.directory)
      return { title: "commit_state_delta", output: result.message, metadata: { status: result.status } }
    },
  }),
  commit_observer_delta: defineTool({
    description:
      "提交 observer 提取并经 reflector 校验的状态变更 delta，写入状态日志与物化视图。优先传结构化 delta 数组：每条包含 fact_type、action、非空 entity_id 和 data 对象；tension 的 data.level 必须是 0-10 数字，timeline 仅 create 且 data.event 非空，chapter_summary 的 data.chapter_id 可省略并由本章 chapter_id 回填。兼容旧 delta_json 字符串，但与 delta 二选一。",
    args: Schema.Struct({
      novel_id: Schema.String.annotate({ description: "小说 ID" }),
      chapter_id: Schema.String.annotate({ description: "章节 ID" }),
      delta: Schema.optional(StateDeltaInputArraySchema).annotate({
        description: "结构化 observer delta 数组（推荐）；与 delta_json 二选一",
      }),
      delta_json: Schema.optional(Schema.String).annotate({
        description: "兼容旧调用：reflector 校验通过的 delta JSON 字符串；新调用请直接传 delta 数组",
      }),
    }),
    async execute(args, ctx) {
      const db = getDb(ctx.directory)
      const novelId = await resolveNovelId(db, args.novel_id)
      if (args.delta !== undefined && args.delta_json !== undefined) {
        throw toolFailure("param_error", "delta 与 delta_json 只能二选一；推荐直接传结构化 delta 数组。")
      }
      if (args.delta === undefined && args.delta_json === undefined) {
        throw toolFailure("param_error", "请提供结构化 delta 数组；兼容旧调用可传 delta_json，二者至少提供一个。")
      }
      let rawDelta: unknown = args.delta
      if (args.delta_json !== undefined) {
        const parsed = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)(args.delta_json)
        rawDelta = Option.getOrUndefined(parsed)
        if (rawDelta === undefined) {
          throw toolFailure("param_error", "delta_json 不是合法 JSON。请检查引号/逗号/括号，或直接改用结构化 delta 数组。")
        }
      }
      let delta
      try {
        delta = StateDeltaSchema.parse(rawDelta)
      } catch (err) {
        throw toolFailure(
          "param_error",
          `delta 校验失败：\n${formatDeltaValidationError(err)}\n请修正后重试；每条必须包含 fact_type/action/entity_id/data，tension 用 data.level、timeline 用 data.event。`,
        )
      }
      const chapterBindingError = chapterSummaryBindingError(delta, args.chapter_id)
      if (chapterBindingError) throw toolFailure("param_error", chapterBindingError)
      try {
        const bindingView = await loadFullCharacterBindingView(db, novelId)
        const report = await commitStateWithReport(novelId, args.chapter_id, delta, db, bindingView)
        const lines: string[] = [`状态变更已提交，共 ${report.count} 条日志`]
        if (report.pending.length > 0) {
          lines.push(`\n📋 候选区新增 ${report.pending.length} 条（importance=1 或 type_strength=weak，待用户审阅）：`)
          for (const p of report.pending.slice(0, 5)) {
            const tag = p.type_strength ? ` [${p.type_strength}]` : ` [imp=${p.importance}]`
            lines.push(`  - [${p.candidate_type}${tag}] ${p.display_title} (id=${p.id.slice(0, 8)})`)
          }
          if (report.pending.length > 5) lines.push(`  …还有 ${report.pending.length - 5} 条`)
          lines.push(`  → 用 list_pending_settings 查看，accept_pending_setting / reject_pending_setting / merge_pending_settings 管理`)
        }
        if (report.conflicts.length > 0) {
          lines.push(`\n⚠️ 冲突标注 ${report.conflicts.length} 条（不污染 WorldEntryTable.content，已分离到 WorldEntryConflictTable）：`)
          for (const c of report.conflicts.slice(0, 5)) {
            lines.push(`  - [${c.conflict_kind}] ${c.conflict_note.slice(0, 80)}`)
          }
        }
        if (report.discarded > 0) {
          lines.push(`\n🗑️ 临时提及 ${report.discarded} 条（importance=0，不入库）`)
        }
        // 结构线/弧光进度同步：把锚定本章的节点标记为已写，更新弧光实际区间/状态
        // 传目录字符串而非 db 句柄：getDb 按解析路径缓存返回同一实例，且埋点需要可信项目根
        const arcProgress = await syncArcProgress(ctx.directory, novelId, args.chapter_id)
        if (arcProgress.beatsDrafted > 0) {
          lines.push(`\n🎬 弧光进度：${arcProgress.beatsDrafted} 个节点已落地`)
          if (arcProgress.arcsStarted.length > 0)
            lines.push(`  启动：${arcProgress.arcsStarted.join("、")}`)
          if (arcProgress.arcsCompleted.length > 0)
            lines.push(`  完结：${arcProgress.arcsCompleted.join("、")}`)
        }
        return {
          title: "commit_observer_delta",
          output: lines.join("\n"),
          metadata: { ...report, arcProgress },
        }
      } catch (err) {
        throw toolFailure(
          "internal",
          `状态提交失败：${err instanceof Error ? err.message : String(err)}。本次提交未完成，请检查后重试。`,
        )
      }
    },
  }),
}
