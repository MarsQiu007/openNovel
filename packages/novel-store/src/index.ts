/**
 * 会话存储 — 小说项目 DB / session 绑定边界
 *
 * 负责：表定义、DB 路径解析、schema 初始化、per-path Drizzle 缓存、
 * 会话标记（tagNovelSession / getNovelForSession / isNovelSession）、
 * 以及懒绑定（resolveNovelForSession）。
 *
 * 不持有任何 hook 或 tool 注册逻辑。
 */
import { countWords } from "@opennovel-ai/schema/schema"
import { eq, and, or, asc, desc, gt, sql } from "drizzle-orm"
import { sqliteTable, text, integer, real, index, primaryKey, uniqueIndex } from "drizzle-orm/sqlite-core"
import { createDb, type Db } from "#driver"
import { withTransaction, type Tx } from "./tx.js"
import { deleteChapterWithSequence, moveChapterTx, type ChapterDeletion } from "./chapter-sequence.js"
import { requireNormalizedStyleRules } from "./style-rules.js"
import { serializeCharacterProfile, type CharacterProfile } from "./profile.js"
import { Option, Schema } from "effect"
import { TechniqueEvidence } from "@opennovel-ai/schema/technique"
import { inspectEvidenceElement } from "./migrate.js"
import { deleteTechniqueFtsRow, replaceTechniqueFtsRow } from "./technique-fts.js"
import { join } from "path"
import { homedir } from "os"
import { xdgData } from "xdg-basedir"
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, copyFileSync, openSync, writeSync, fsyncSync, closeSync, rmSync } from "fs"

// ─── DDL 表定义 ───

export const SessionNovelTable = sqliteTable(
  "session_novel",
  {
    id: text().primaryKey(),
    session_id: text().notNull(),
    novel_id: text().notNull(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("session_novel_session_id_idx").on(table.session_id),
    index("session_novel_novel_id_idx").on(table.novel_id),
  ],
)

export const NovelTable = sqliteTable("novels", {
  id: text().primaryKey(),
  title: text().notNull(),
  genre: text().notNull(),
  synopsis: text().notNull().default(""),
  master_outline: text().notNull().default(""),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
  status: text().notNull().default("draft"),
  story_spine: text(),
  content_nature: text().notNull().default("general"),
  /** 拆章方式（narrative-unit-split）：fast=快速拆章（脚本） | ai=AI 拆章 */
  split_mode: text().notNull().default("fast"),
  /** 续写基线完成时间（import-continuation-consistency）：NULL=待蒸馏 */
  continuation_baseline_at: integer(),
})

/** 原文存档元数据（narrative-unit-split）：AI 拆章书建书时落档，随书级联删除 */
export const NovelArchiveTable = sqliteTable("novel_archives", {
  id: text().primaryKey(),
  novel_id: text().notNull().unique(),
  content_hash: text().notNull(),
  /** 落盘存档文本（UTF-8）的 SHA-256：与 content_hash（原始导入字节哈希）区分，用于检测外部改档 */
  archive_text_hash: text(),
  encoding: text().notNull(),
  word_count: integer().notNull(),
  file_path: text().notNull(),
  /** 拆章游标（archive 文本字符偏移）：组章续跑的事实来源 */
  split_cursor: integer().notNull().default(0),
  /** AI 拆章强制按 split_min_words/split_max_words 切分（0=未强制，按章题优先） */
  force_split_range: integer().notNull().default(0),
  split_min_words: integer().notNull().default(2000),
  split_max_words: integer().notNull().default(3000),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const CharacterTable = sqliteTable("characters", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  name: text().notNull(),
  role: text().notNull().default(""),
  description: text().notNull().default(""),
  /** 角色定制档案（character-profile）：JSON 字符串，空串=未建档，结构见 ./profile.ts */
  profile: text().notNull().default(""),
  status: text().notNull().default("active"),
  /** 落文状态（agent-memory-system §2.3）：planned=设定未落文 | established=已落文 */
  establishment: text().notNull().default("established"),
  /** 落文章节（establishment=established 时记录） */
  established_chapter_id: text(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

/** AI 拆章组章草稿（ai-split-draft-protocol D2）：只存确定性事实与偏移，不复制正文，随书级联删除 */
export const NovelSplitDraftTable = sqliteTable(
  "novel_split_drafts",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    archive_text_hash: text().notNull(),
    window_id: text().notNull(),
    window_cursor: integer().notNull(),
    end_offset: integer().notNull(),
    raw_word_count: integer().notNull(),
    source_hash: text().notNull(),
    segments_json: text().notNull(),
    /** 本章标题块单元范围与卷归属等边界事实（JSON） */
    title_block_json: text().notNull(),
    status: text().notNull().default("active"),
    chapter_id: text(),
    commit_request_hash: text(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    settled_at: integer(),
  },
  (table) => [
    index("novel_split_drafts_novel_status_idx").on(table.novel_id, table.status),
    index("novel_split_drafts_window_idx").on(table.novel_id, table.window_id),
  ],
)

export const VolumeTable = sqliteTable("volumes", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  title: text().notNull(),
  summary: text().notNull().default(""),
  outline: text().notNull().default(""),
  order: integer().notNull(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const ChapterTable = sqliteTable("chapters", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  volume_id: text(),
  title: text().notNull(),
  content: text().notNull().default(""),
  word_count: integer().notNull().default(0),
  status: text().notNull().default("draft"),
  outline: text().notNull().default(""),
  content_fingerprint: text(),
  /** AI 拆章清洗偏差超限回退后的待补清洗状态（JSON：reason/raw_word_count/fallback_hash/created_at） */
  split_cleaning_pending: text(),
  order: integer().notNull(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const ChapterVersionTable = sqliteTable("chapter_versions", {
  id: text().primaryKey(),
  chapter_id: text().notNull(),
  version: integer().notNull(),
  content: text().notNull(),
  word_count: integer().notNull().default(0),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  created_by: text().notNull(),
})

export const ChapterReviewTable = sqliteTable("chapter_reviews", {
  id: text().primaryKey(),
  chapter_id: text().notNull(),
  round: integer().notNull(),
  source: text().notNull(),
  overall: text().notNull(),
  pass_count: integer().notNull().default(0),
  warn_count: integer().notNull().default(0),
  fail_count: integer().notNull().default(0),
  dimensions: text().notNull().default("[]"),
  summary: text().notNull().default(""),
  session_id: text(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const CharacterStateTable = sqliteTable("character_states", {
  id: text().primaryKey(),
  character_id: text().notNull(),
  chapter_id: text().notNull(),
  active: integer().notNull().default(1),
  location: text().notNull().default(""),
  mood: text().notNull().default(""),
  summary: text().notNull().default(""),
})

export const RelationshipTable = sqliteTable("relationships", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  char_a_id: text().notNull(),
  char_b_id: text().notNull(),
  type: text().notNull().default(""),
  description: text().notNull().default(""),
})

export const PlotThreadTable = sqliteTable("plot_threads", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  title: text().notNull(),
  status: text().notNull().default("open"),
  priority: text().notNull().default("medium"),
  description: text().notNull().default(""),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  closed_at: integer(),
})

export const ForeshadowingTable = sqliteTable("foreshadowing", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  planted_chapter_id: text(),
  resolved_chapter_id: text(),
  content: text().notNull(),
  state: text().notNull().default("planted"),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const WorldEntryTable = sqliteTable("world_entries", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  category: text().notNull().default(""),
  title: text().notNull(),
  content: text().notNull().default(""),
  /** 落文状态（agent-memory-system §2.3）：planned=设定未落文 | established=已落文 */
  establishment: text().notNull().default("established"),
  /** 落文章节（establishment=established 时记录） */
  established_chapter_id: text(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const ChapterSummaryTable = sqliteTable("chapter_summaries", {
  id: text().primaryKey(),
  chapter_id: text().notNull(),
  summary: text().notNull().default(""),
  key_events: text({ mode: "json" }).notNull().default("[]"),
  char_changes: text({ mode: "json" }).notNull().default("[]"),
  source_fingerprint: text(),
  /** 单章角色言行与文风线索（JSON：{ profile_clues, style_clues }），供全书续写基线蒸馏汇总 */
  baseline_clues: text(),
})

export const StyleGuideTable = sqliteTable("style_guide", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  rules: text({ mode: "json" }).notNull().default("{}"),
  tone: text().notNull().default(""),
  pov: text().notNull().default(""),
  tense: text().notNull().default(""),
  /** 原文文风锚点（JSON：[{ chapter_id, chapter_order, excerpt }]） */
  anchors: text(),
  /** 基线蒸馏元数据（JSON：{ generated_at, source_fingerprint, ai_keys, ai_values }），保护人工修改 */
  baseline_meta: text(),
})

export const SoulTable = sqliteTable("soul", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  content: text().notNull().default(""),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const VolumeSummaryTable = sqliteTable("volume_summaries", {
  id: text().primaryKey(),
  volume_id: text().notNull(),
  summary: text().notNull().default(""),
  char_active: text({ mode: "json" }).notNull().default("[]"),
  char_dormant: text({ mode: "json" }).notNull().default("[]"),
  threads_open: text({ mode: "json" }).notNull().default("[]"),
  threads_closed: text({ mode: "json" }).notNull().default("[]"),
})

export const SegmentSummaryTable = sqliteTable("segment_summaries", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  start_chapter: integer().notNull(),
  end_chapter: integer().notNull(),
  summary: text().notNull().default(""),
  source_fingerprint: text(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const NovelStateLogTable = sqliteTable(
  "novel_state_log",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    chapter_id: text(),
    fact_type: text().notNull(),
    fact_data: text({ mode: "json" }).notNull(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("novel_state_log_novel_id_idx").on(table.novel_id),
    index("novel_state_log_chapter_id_idx").on(table.chapter_id),
    index("novel_state_log_fact_type_idx").on(table.novel_id, table.fact_type),
  ],
)

export const TensionLogTable = sqliteTable("tension_log", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  chapter_number: integer().notNull(),
  level: real().notNull(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const HookRotationTable = sqliteTable(
  "hook_rotation",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    hook_type: text().notNull(),
    chapter_id: text(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("hook_rotation_novel_id_idx").on(table.novel_id),
    index("hook_rotation_created_at_idx").on(table.novel_id, table.created_at),
  ],
)

export const EntityRefTable = sqliteTable(
  "entity_refs",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    source_type: text().notNull(),
    source_id: text().notNull(),
    target_type: text().notNull(),
    target_id: text().notNull(),
    ref_field: text().notNull(),
    ref_text: text().notNull().default(""),
    source_fingerprint: text(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("entity_refs_target_idx").on(table.target_type, table.target_id),
    index("entity_refs_source_idx").on(table.source_type, table.source_id),
  ],
)

export const PendingUpdateTable = sqliteTable(
  "pending_updates",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    source_type: text().notNull(),
    source_id: text().notNull(),
    trigger_type: text().notNull(),
    trigger_id: text().notNull(),
    trigger_field: text().notNull().default(""),
    old_value: text().notNull().default(""),
    new_value: text().notNull().default(""),
    reason: text().notNull().default(""),
    status: text().notNull().default("pending"),
    priority: text().notNull().default("medium"),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    resolved_at: integer(),
  },
  (table) => [
    index("pending_updates_novel_id_idx").on(table.novel_id),
    index("pending_updates_status_idx").on(table.novel_id, table.status),
  ],
)

export const SagaSessionTable = sqliteTable(
  "saga_sessions",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    trigger_type: text().notNull(),
    trigger_id: text().notNull(),
    trigger_field: text().notNull().default(""),
    old_value: text().notNull().default(""),
    new_value: text().notNull().default(""),
    reason: text().notNull().default(""),
    status: text().notNull().default("started"),
    total_tasks: integer().notNull().default(0),
    completed_tasks: integer().notNull().default(0),
    failed_tasks: integer().notNull().default(0),
    current_task_id: text(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
    completed_at: integer(),
  },
  (table) => [
    index("saga_sessions_novel_id_idx").on(table.novel_id),
    index("saga_sessions_status_idx").on(table.novel_id, table.status),
  ],
)

export const DescriptionHistoryTable = sqliteTable(
  "description_history",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    entity_type: text().notNull(),
    entity_id: text().notNull(),
    field: text().notNull().default("description"),
    old_value: text().notNull().default(""),
    new_value: text().notNull().default(""),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [index("description_history_entity_idx").on(table.entity_type, table.entity_id)],
)

/**
 * 候选设定表 — observer 提取的"重要性不足"或"关系强度不足"的实体暂存这里。
 * 候选区是"半自动"反向设定的关键：避免 LLM 一次性污染 P5 设定层。
 *
 * 候选来源：
 * - character / world_entry / location 的 importance=1（次要设定，候选）
 * - relationship 的 type_strength="weak"（弱关系，候选）
 * - importance=0 / 一次性提及不入候选区，只入 chapter_summary.key_events
 *
 * 状态机：pending（初始）→ accepted（director 确认入库）| rejected（丢弃）| merged（合并到另一正式条目）
 */
export const PendingSettingTable = sqliteTable(
  "pending_settings",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    /** 候选类型：character / world_entry / location / relationship */
    candidate_type: text().notNull(),
    /** 来源章节 ID（从哪一章提取出来的） */
    source_chapter_id: text(),
    /** 完整的 entity_id 建议（如 char_xxx / world_xxx / rel_xxx_yyy） */
    suggested_entity_id: text().notNull().default(""),
    /** 候选 payload（JSON 字符串，accept 时按字段写入正式表） */
    payload_json: text().notNull().default("{}"),
    /** 候选重要性：1-3（observer 评的，0 不入候选区） */
    importance: integer().notNull().default(1),
    /** 关系强度：strong / weak（仅 relationship 类型有意义） */
    type_strength: text().default(""),
    /** 候选标题（用于显示和去重） */
    display_title: text().notNull().default(""),
    /** 状态：pending / accepted / rejected / merged */
    status: text().notNull().default("pending"),
    /** 合并目标 ID（status=merged 时记录被合并到哪个正式条目） */
    merged_into: text().default(""),
    /** 审阅备注（收件箱条目级备注，「交给 AI 处理」时随指令发出） */
    review_note: text().notNull().default(""),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    resolved_at: integer(),
  },
  (table) => [
    index("pending_settings_novel_idx").on(table.novel_id, table.status),
    index("pending_settings_title_idx").on(table.novel_id, table.display_title),
  ],
)

/**
 * 自由事实表（agent-memory-system，design §2.1）— 既有 StateDelta 管线的补全层。
 *
 * 只承接无实体归宿的 delta：timeline 类型（原仅记日志）、importance=1 的非实体长尾、
 * 作者手记（created_by=author）。实体事实（角色/关系/世界观/伏笔）的归宿仍是既有表，
 * 本表永不重复存实体事实。
 *
 * 出处强制：无出处（chapter_id + quote）的卡不应存在；status 横切状态机
 * pending → reviewed → approved → stale → retired（retired 不删行，留痕）。
 * FTS 检索走 memory_fact_fts 虚表，由写入方应用级同步（同 chapter_summary_fts 惯例）。
 */
export const MemoryFactTable = sqliteTable(
  "memory_fact",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    /** 出处章（observer 提取来源；作者手记可空） */
    chapter_id: text(),
    /** 复用 StateDelta FactType，主要为 timeline */
    fact_type: text().notNull(),
    /** 原文引句（逐字，校准锚点） */
    quote: text(),
    /** 引句定位（偏移区间） */
    quote_span: text(),
    /** 关联实体提示（可空，后续合并升级用） */
    entity_hint: text(),
    /** 结构化事实陈述（保留原文语态，不改写归一） */
    text: text().notNull(),
    /** pending | reviewed | approved | stale | retired */
    status: text().notNull().default("pending"),
    /** 整理合并去向（§6 自动可撤销留痕）：被并卡指向保留卡 ID，撤销时据此还原 */
    retired_into: text(),
    /** 0-100；来源分级：作者裁决 > 审计校准 > observer 登记 */
    confidence: integer().notNull().default(50),
    /** 独立支撑章数 */
    proof_count: integer().notNull().default(1),
    /** observer | author */
    created_by: text().notNull().default("observer"),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("memory_fact_novel_idx").on(table.novel_id, table.status),
    index("memory_fact_chapter_idx").on(table.chapter_id),
  ],
)

/**
 * 物化注入包（design §2.4）— 章审批通过时为「下一章」预计算的四件套序列化结果，
 * 起草开始时一次数据库读。同一输入必得同一注入包（确定性，可测试）。
 */
export const MemoryInjectionSnapshotTable = sqliteTable(
  "memory_injection_snapshot",
  {
    novel_id: text().notNull(),
    chapter_id: text().notNull(),
    /** 四件套序列化结果（JSON）；历史快照可能含已移除的 techniques 字段 */
    payload: text().notNull().default("{}"),
    budget_used: integer().notNull().default(0),
    built_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [primaryKey({ columns: [table.novel_id, table.chapter_id] })],
)

/**
 * 世界观冲突表 — observer 提的 ⚠️ 冲突标注单独存这里，**不污染** WorldEntryTable.content。
 * 解决之前 task 14 的副作用：冲突标注写到 content 末尾，下次 writer 在 P5 看到污染的设定。
 *
 * 字段：
 * - world_entry_id：被冲突的条目（已入库或候选）
 * - conflict_note：冲突描述
 * - source_chapter_id：从哪一章发现冲突
 * - resolved：是否已由用户审阅
 */
export const WorldEntryConflictTable = sqliteTable(
  "world_entry_conflicts",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    /** 冲突涉及的 world_entry ID（可能指向正式表也可能指向候选表） */
    world_entry_id: text().notNull(),
    /** 冲突类型：number_inconsistency（同 category 数字冲突）| synonym_drift（跨 category 同义）| semantic_conflict（语义冲突） */
    conflict_kind: text().notNull().default("semantic_conflict"),
    /** 冲突来源：observer (自动提取) | user_report (用户报告) */
    source: text().notNull().default("observer"),
    source_chapter_id: text(),
    conflict_note: text().notNull().default(""),
    resolved: integer().notNull().default(0),
    /** 处理方式：空=未处理 | update_draft（按正文更新，已生成暂存草案）| ignored（保留现状并忽略） */
    resolution_kind: text().notNull().default(""),
    /** 处理备注（处理方式的选择理由，可追溯） */
    resolution_note: text().notNull().default(""),
    /** 处理时间（resolution_kind 落定时写入） */
    resolved_at: integer(),
    /** 矛盾另一方的记忆事实 ID（memory_fact；检测时能定位到具体事实时填写，agent-memory-system §4） */
    opposing_fact_id: text(),
    /** 两方向影响成本对比缓存（agent-memory-system §4）：方向 A 动 N 张卡 / 方向 B 受影响章节清单 */
    impact_json: text().notNull().default("{}"),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [index("world_entry_conflicts_novel_idx").on(table.novel_id, table.resolved)],
)

/**
 * 暂存变更表 — setting-review-hub 的唯一新增持久化层级（design D2）。
 *
 * 承载 AI 批处理与冲突处理产出的 update / merge 类草案；新建实体候选继续走
 * pending_settings。写入路径 SHALL NOT 触达 pending_updates（写作门禁统改任务）。
 *
 * 状态机：pending（待审）→ accepted（服务端完整重校验后执行）| rejected（拒绝）
 *         | superseded（同一目标的新草案替代旧草案）
 */
export const StagedChangeTable = sqliteTable(
  "staged_changes",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    /** 草案来源：agent（批处理 / organize_settings stage 产出）| user（冲突处理等用户侧动作） */
    source: text().notNull().default("agent"),
    /** 草案种类：update / merge（沿用整理计划操作语义） */
    kind: text().notNull().default("update"),
    /** 实体类型：world_entry / character / plot_thread / foreshadowing / relationship */
    entity_type: text().notNull().default("world_entry"),
    /** 涉及条目 ID（update 为 [目标]；merge 为 [目标, 源…]）JSON 数组 */
    entry_ids: text().notNull().default("[]"),
    /** 旧值快照（按操作字段组织的 JSON） */
    before_json: text().notNull().default("{}"),
    /** 新值快照（接受前可被用户编辑，编辑后仍须通过重校验） */
    after_json: text().notNull().default("{}"),
    /** 产出原因（展示在收件箱与审阅页） */
    reason: text().notNull().default(""),
    /** 证据（来源章节、命中规则、冲突说明等）JSON */
    evidence_json: text().notNull().default("{}"),
    /** 状态：pending / accepted / rejected / superseded */
    status: text().notNull().default("pending"),
    /** 审阅备注（交给 AI 处理时随指令发出） */
    review_note: text().notNull().default(""),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    resolved_at: integer(),
  },
  (table) => [index("staged_changes_novel_idx").on(table.novel_id, table.status)],
)

// ─── B/C 阶段：结构质量与协作体验 ───

export const StoryArcTable = sqliteTable(
  "story_arcs",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    arc_type: text().notNull(),
    title: text().notNull(),
    summary: text().notNull().default(""),
    status: text().notNull().default("planned"),
    target_character_id: text(),
    planned_start_chapter: integer(),
    planned_end_chapter: integer(),
    actual_start_chapter: integer(),
    actual_end_chapter: integer(),
    created_at: integer().notNull().$default(() => Date.now()),
    updated_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("story_arcs_novel_id_idx").on(table.novel_id),
    index("story_arcs_arc_type_idx").on(table.novel_id, table.arc_type),
  ],
)

export const ArcBeatTable = sqliteTable(
  "arc_beats",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    arc_id: text().notNull(),
    chapter_id: text(),
    chapter_order: integer(),
    label: text().notNull(),
    kind: text().notNull().default("note"),
    summary: text().notNull().default(""),
    status: text().notNull().default("planned"),
    created_at: integer().notNull().$default(() => Date.now()),
    updated_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("arc_beats_arc_id_idx").on(table.arc_id),
    index("arc_beats_novel_chapter_idx").on(table.novel_id, table.chapter_order),
    index("arc_beats_chapter_id_idx").on(table.chapter_id),
  ],
)

export const VolumeReviewTable = sqliteTable(
  "volume_reviews",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    volume_id: text().notNull(),
    round: integer().notNull(),
    overall: text().notNull().default(""),
    score: real(),
    strengths_json: text().notNull().default("[]"),
    weaknesses_json: text().notNull().default("[]"),
    structure_json: text().notNull().default("{}"),
    character_arcs_json: text().notNull().default("[]"),
    open_threads_json: text().notNull().default("[]"),
    recommendations_json: text().notNull().default("[]"),
    created_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("volume_reviews_volume_id_idx").on(table.volume_id, table.round),
    index("volume_reviews_novel_id_idx").on(table.novel_id),
  ],
)

export const EditorialReportTable = sqliteTable(
  "editorial_reports",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    scope_type: text().notNull().default("book"),
    scope_id: text(),
    summary: text().notNull().default(""),
    risks_json: text().notNull().default("[]"),
    recommendations_json: text().notNull().default("[]"),
    created_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [index("editorial_reports_novel_id_idx").on(table.novel_id, table.created_at)],
)

export const AnnotationTable = sqliteTable(
  "annotations",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    parent_id: text(),
    target_type: text().notNull(),
    target_id: text(),
    field: text().notNull(),
    source: text().notNull().default("user"),
    anchor_type: text().notNull().default("paragraph"),
    paragraph_index: integer(),
    start_offset: integer(),
    end_offset: integer(),
    end_paragraph_index: integer(),
    quote: text().notNull().default(""),
    comment: text().notNull().default(""),
    suggested_replacement: text(),
    status: text().notNull().default("open"),
    author_session_id: text(),
    execution_round_id: text(),
    created_at: integer().notNull().$default(() => Date.now()),
    updated_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("annotations_target_idx").on(table.target_type, table.target_id, table.status),
    index("annotations_novel_id_idx").on(table.novel_id),
  ],
)

export const AnnotationRoundTable = sqliteTable(
  "annotation_rounds",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    target_type: text().notNull(),
    target_id: text(),
    prompt_snapshot: text().notNull().default(""),
    status: text().notNull().default("running"),
    annotations_snapshot: text().notNull().default("[]"),
    result_summary: text().notNull().default(""),
    result_ref_id: text(),
    created_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [index("annotation_rounds_target_idx").on(table.target_type, table.target_id, table.created_at)],
)

export const OutlineCanvasLayoutTable = sqliteTable("outline_canvas_layout", {
  novel_id: text().primaryKey(),
  layout_json: text({ mode: "json" }).notNull().default("{}"),
  updated_at: integer().notNull().$default(() => Date.now()),
})

export const WorldMapTable = sqliteTable(
  "world_maps",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    title: text().notNull().default(""),
    description: text().notNull().default(""),
    status: text().notNull().default("draft"),
    created_at: integer().notNull().$default(() => Date.now()),
    updated_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("world_maps_novel_status_idx").on(table.novel_id, table.status),
  ],
)

export const WorldMapFeatureTable = sqliteTable(
  "world_map_features",
  {
    id: text().primaryKey(),
    map_id: text().notNull(),
    novel_id: text().notNull(),
    world_entry_id: text(),
    kind: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    color: text().notNull().default("#64748b"),
    x: real(),
    y: real(),
    polygon_json: text({ mode: "json" }).notNull().default("[]"),
    created_at: integer().notNull().$default(() => Date.now()),
    updated_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("world_map_features_map_idx").on(table.map_id),
    index("world_map_features_novel_idx").on(table.novel_id),
    index("world_map_features_world_entry_idx").on(table.world_entry_id),
  ],
)

export const CharacterMapPinTable = sqliteTable(
  "character_map_pins",
  {
    id: text().primaryKey(),
    map_id: text().notNull(),
    novel_id: text().notNull(),
    character_id: text().notNull(),
    feature_id: text(),
    x: real().notNull(),
    y: real().notNull(),
    created_at: integer().notNull().$default(() => Date.now()),
    updated_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [
    index("character_map_pins_map_idx").on(table.map_id),
    index("character_map_pins_novel_idx").on(table.novel_id),
    index("character_map_pins_character_idx").on(table.character_id),
  ],
)

export const SettingImageTable = sqliteTable(
  "setting_images",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    /** 归属实体的多态引用：world_entry / character。不加 owner 外键（SQLite 无多态外键），靠上传校验 + 删除级联保持一致 */
    owner_type: text().notNull(),
    owner_id: text().notNull(),
    filename: text().notNull().default(""),
    mime: text().notNull(),
    bytes: integer().notNull(),
    source: text().notNull().default("user"),
    sort_order: integer().notNull().default(0),
    note: text().notNull().default(""),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("setting_images_owner_idx").on(table.novel_id, table.owner_type, table.owner_id, table.sort_order),
  ],
)

export const TechniqueTable = sqliteTable("techniques", {
  id: text().primaryKey(),
  name: text().notNull(),
  principle: text().notNull(),
  instruction: text().notNull(),
  scene_types: text().notNull().default("[]"),
  level: text().notNull(),
  evidence: text().notNull().default("[]"),
  common_misuse: text().notNull().default(""),
  /** 检索元数据：适用时机（可空，旧数据无需回填） */
  when_to_use: text(),
  /** 检索元数据：问题标签 JSON 字符串数组（可空，旧数据无需回填） */
  problem_tags: text(),
  confidence: real().notNull().default(0.5),
  status: text().notNull().default("unverified"),
  scope: text().notNull().default("general"),
  /** 内容性质重判完成时间（import-continuation-consistency）：NULL=未重判，避免确认 adult 后反复触发升级 */
  scope_reviewed_at: integer(),
  embedding: text(),
  usage_count: integer().notNull().default(0),
  last_used_at: integer(),
  /** 饱和度账本（agent-memory-system §2.2）：近期按卷/章的使用分布 JSON */
  usage_ledger: text().notNull().default("[]"),
  /** 晋升来源留痕：本条目由哪条技巧固化而来（retired 不删行） */
  promoted_from: text(),
  /** 书级归属（书库内多书分域；NULL=历史遗留行，仅单书项目可回填，多书不跨书返回） */
  novel_id: text(),
  created_at: integer().notNull().$default(() => Date.now()),
  updated_at: integer().notNull().$default(() => Date.now()),
}, (table) => [
  index("technique_status_idx").on(table.status),
  index("technique_level_idx").on(table.level),
])

/** 章节-技法-用途激活集合（运行态关联，不复制技法正文；replace 通过 active 切换集合）。 */
export const TechniqueActivationTable = sqliteTable(
  "technique_activation",
  {
    novel_id: text().notNull(),
    chapter_id: text().notNull(),
    technique_id: text().notNull(),
    purpose: text().notNull(),
    /** auto=自动预选，on_demand=agent 按需激活 */
    channel: text().notNull().default("auto"),
    active: integer().notNull().default(1),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    primaryKey({ columns: [table.novel_id, table.chapter_id, table.technique_id, table.purpose] }),
    index("technique_activation_chapter_idx").on(table.novel_id, table.chapter_id, table.purpose, table.active),
  ],
)

/** 章节-用途的激活上下文状态；即使集合被清空也保留状态，避免 writer 再次自动预选覆盖 pipeline 的清空决定。 */
export const TechniqueActivationStateTable = sqliteTable(
  "technique_activation_state",
  {
    novel_id: text().notNull(),
    chapter_id: text().notNull(),
    purpose: text().notNull(),
    /** 整合写作要点（可空；replace 清空时置 null）。 */
    guidance: text(),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [primaryKey({ columns: [table.novel_id, table.chapter_id, table.purpose] })],
)

/** 章节-用途的技法池抽样记录：供结构化精挑校验、池卡还原（read_technique_pool）与同上下文复用。 */
export const TechniquePoolStateTable = sqliteTable(
  "technique_pool_state",
  {
    novel_id: text().notNull(),
    chapter_id: text().notNull(),
    purpose: text().notNull(),
    pool_ids: text().notNull().default("[]"),
    relevant_ids: text().notNull().default("[]"),
    context_hash: text().notNull().default(""),
    created_at: integer().notNull().$default(() => Date.now()),
  },
  (table) => [primaryKey({ columns: [table.novel_id, table.chapter_id, table.purpose] })],
)

export const TechniqueFeedbackTable = sqliteTable("technique_feedback", {
  id: text().primaryKey(),
  technique_id: text().notNull(),
  chapter_id: text().notNull(),
  score: real().notNull(),
  was_used: integer().notNull().default(0),
  comment: text().notNull().default(""),
  /** 反馈来源：active=注入模式激活集合反馈，shadow_candidate=shadow 模式候选反馈。 */
  source: text().notNull().default("active"),
  created_at: integer().notNull().$default(() => Date.now()),
}, (table) => [
  index("technique_feedback_technique_id_idx").on(table.technique_id),
  index("technique_feedback_chapter_id_idx").on(table.chapter_id),
  uniqueIndex("technique_feedback_technique_chapter_unique").on(table.technique_id, table.chapter_id),
])

export const TechniqueShadowLogTable = sqliteTable("technique_shadow_log", {
  id: text().primaryKey(),
  novel_id: text().notNull(),
  chapter_number: integer().notNull(),
  scene_type: text().notNull(),
  query_text: text().notNull().default(""),
  retrieved_technique_ids: text().notNull().default("[]"),
  retrieved_technique_names: text().notNull().default("[]"),
  created_at: integer().notNull().$default(() => Date.now()),
}, (table) => [
  index("technique_shadow_log_novel_id_idx").on(table.novel_id),
])


// ─── DB 路径解析 ───

/**
 * 获取项目级数据库路径 - 每个小说项目独立数据库，实现完全隔离。
 *
 * 优先级：OPENNOVEL_DB 显式指定 > PluginInput.directory 推导 > process.cwd() 兜底。
 */
export function getDbPath(directory?: string | null): string {
  const env = process.env.OPENNOVEL_DB
  if (env) return env
  const base = directory ?? process.cwd()
  return join(base, ".novel", "novel.db")
}

// ─── Schema 初始化 ───

let CREATE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS novels (id text PRIMARY KEY, title text NOT NULL, genre text NOT NULL, synopsis text DEFAULT '' NOT NULL, master_outline text DEFAULT '' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, status text DEFAULT 'draft' NOT NULL, continuation_baseline_at integer);
CREATE TABLE IF NOT EXISTS volumes (id text PRIMARY KEY, novel_id text NOT NULL, title text NOT NULL, summary text DEFAULT '' NOT NULL, outline text DEFAULT '' NOT NULL, "order" integer NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS chapters (id text PRIMARY KEY, novel_id text NOT NULL, volume_id text, title text NOT NULL, content text DEFAULT '' NOT NULL, word_count integer DEFAULT 0 NOT NULL, status text DEFAULT 'draft' NOT NULL, outline text DEFAULT '' NOT NULL, content_fingerprint text, "order" integer NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (volume_id) REFERENCES volumes(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS chapter_versions (id text PRIMARY KEY, chapter_id text NOT NULL, version integer NOT NULL, content text NOT NULL, word_count integer DEFAULT 0 NOT NULL, created_at integer NOT NULL, created_by text NOT NULL, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS chapter_reviews (id text PRIMARY KEY, chapter_id text NOT NULL, round integer NOT NULL, source text NOT NULL, overall text NOT NULL, pass_count integer DEFAULT 0 NOT NULL, warn_count integer DEFAULT 0 NOT NULL, fail_count integer DEFAULT 0 NOT NULL, dimensions text DEFAULT '[]' NOT NULL, summary text DEFAULT '' NOT NULL, session_id text, created_at integer NOT NULL, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS chapter_reviews_chapter_idx ON chapter_reviews(chapter_id, round);
CREATE TABLE IF NOT EXISTS characters (id text PRIMARY KEY, novel_id text NOT NULL, name text NOT NULL, role text DEFAULT '' NOT NULL, description text DEFAULT '' NOT NULL, profile text DEFAULT '' NOT NULL, status text DEFAULT 'active' NOT NULL, establishment text DEFAULT 'established' NOT NULL, established_chapter_id text, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS character_states (id text PRIMARY KEY, character_id text NOT NULL, chapter_id text NOT NULL, active integer DEFAULT 1 NOT NULL, location text DEFAULT '' NOT NULL, mood text DEFAULT '' NOT NULL, summary text DEFAULT '' NOT NULL, FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS chapter_summaries (id text PRIMARY KEY, chapter_id text NOT NULL, summary text DEFAULT '' NOT NULL, key_events text DEFAULT '[]' NOT NULL, char_changes text DEFAULT '[]' NOT NULL, source_fingerprint text, baseline_clues text, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS foreshadowing (id text PRIMARY KEY, novel_id text NOT NULL, planted_chapter_id text, resolved_chapter_id text, content text NOT NULL, state text DEFAULT 'planted' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (planted_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL, FOREIGN KEY (resolved_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS novel_state_log (id text PRIMARY KEY, novel_id text NOT NULL, chapter_id text, fact_type text NOT NULL, fact_data text NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS plot_threads (id text PRIMARY KEY, novel_id text NOT NULL, title text NOT NULL, status text DEFAULT 'open' NOT NULL, priority text DEFAULT 'medium' NOT NULL, description text DEFAULT '' NOT NULL, created_at integer NOT NULL, closed_at integer, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS relationships (id text PRIMARY KEY, novel_id text NOT NULL, char_a_id text NOT NULL, char_b_id text NOT NULL, type text DEFAULT '' NOT NULL, description text DEFAULT '' NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (char_a_id) REFERENCES characters(id) ON DELETE CASCADE, FOREIGN KEY (char_b_id) REFERENCES characters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS session_novel (id text PRIMARY KEY, session_id text NOT NULL, novel_id text NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS style_guide (id text PRIMARY KEY, novel_id text NOT NULL, rules text DEFAULT '{}' NOT NULL, tone text DEFAULT '' NOT NULL, pov text DEFAULT '' NOT NULL, tense text DEFAULT '' NOT NULL, anchors text, baseline_meta text, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS soul (id text PRIMARY KEY, novel_id text NOT NULL, content text DEFAULT '' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS volume_summaries (id text PRIMARY KEY, volume_id text NOT NULL, summary text DEFAULT '' NOT NULL, char_active text DEFAULT '[]' NOT NULL, char_dormant text DEFAULT '[]' NOT NULL, threads_open text DEFAULT '[]' NOT NULL, threads_closed text DEFAULT '[]' NOT NULL, FOREIGN KEY (volume_id) REFERENCES volumes(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS segment_summaries (id text PRIMARY KEY, novel_id text NOT NULL, start_chapter integer NOT NULL, end_chapter integer NOT NULL, summary text DEFAULT '' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS segment_summaries_novel_start_idx ON segment_summaries(novel_id, start_chapter);
CREATE TABLE IF NOT EXISTS world_entries (id text PRIMARY KEY, novel_id text NOT NULL, category text DEFAULT '' NOT NULL, title text NOT NULL, content text DEFAULT '' NOT NULL, establishment text DEFAULT 'established' NOT NULL, established_chapter_id text, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS tension_log (id text PRIMARY KEY, novel_id text NOT NULL, chapter_number integer NOT NULL, level real NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS pending_settings (id text PRIMARY KEY, novel_id text NOT NULL, candidate_type text NOT NULL, source_chapter_id text, suggested_entity_id text DEFAULT '' NOT NULL, payload_json text DEFAULT '{}' NOT NULL, importance integer DEFAULT 1 NOT NULL, type_strength text DEFAULT '' NOT NULL, display_title text DEFAULT '' NOT NULL, status text DEFAULT 'pending' NOT NULL, merged_into text DEFAULT '' NOT NULL, review_note text DEFAULT '' NOT NULL, created_at integer NOT NULL, resolved_at integer, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (source_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS pending_settings_novel_idx ON pending_settings(novel_id, status);
CREATE INDEX IF NOT EXISTS pending_settings_title_idx ON pending_settings(novel_id, display_title);
CREATE TABLE IF NOT EXISTS world_entry_conflicts (id text PRIMARY KEY, novel_id text NOT NULL, world_entry_id text NOT NULL, conflict_kind text DEFAULT 'semantic_conflict' NOT NULL, source text DEFAULT 'observer' NOT NULL, source_chapter_id text, conflict_note text DEFAULT '' NOT NULL, resolved integer DEFAULT 0 NOT NULL, resolution_kind text DEFAULT '' NOT NULL, resolution_note text DEFAULT '' NOT NULL, resolved_at integer, opposing_fact_id text, impact_json text DEFAULT '{}' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (source_chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS staged_changes (id text PRIMARY KEY, novel_id text NOT NULL, source text DEFAULT 'agent' NOT NULL, kind text DEFAULT 'update' NOT NULL, entity_type text DEFAULT 'world_entry' NOT NULL, entry_ids text DEFAULT '[]' NOT NULL, before_json text DEFAULT '{}' NOT NULL, after_json text DEFAULT '{}' NOT NULL, reason text DEFAULT '' NOT NULL, evidence_json text DEFAULT '{}' NOT NULL, status text DEFAULT 'pending' NOT NULL, review_note text DEFAULT '' NOT NULL, created_at integer NOT NULL, resolved_at integer, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS staged_changes_novel_idx ON staged_changes(novel_id, status);
CREATE INDEX IF NOT EXISTS world_entry_conflicts_novel_idx ON world_entry_conflicts(novel_id, resolved);
CREATE TABLE IF NOT EXISTS story_arcs (id text PRIMARY KEY, novel_id text NOT NULL, arc_type text NOT NULL, title text NOT NULL, summary text DEFAULT '' NOT NULL, status text DEFAULT 'planned' NOT NULL, target_character_id text, planned_start_chapter integer, planned_end_chapter integer, actual_start_chapter integer, actual_end_chapter integer, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (target_character_id) REFERENCES characters(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS story_arcs_novel_id_idx ON story_arcs(novel_id);
CREATE INDEX IF NOT EXISTS story_arcs_arc_type_idx ON story_arcs(novel_id, arc_type);
CREATE TABLE IF NOT EXISTS arc_beats (id text PRIMARY KEY, novel_id text NOT NULL, arc_id text NOT NULL, chapter_id text, chapter_order integer, label text NOT NULL, kind text DEFAULT 'note' NOT NULL, summary text DEFAULT '' NOT NULL, status text DEFAULT 'planned' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (arc_id) REFERENCES story_arcs(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS arc_beats_arc_id_idx ON arc_beats(arc_id);
CREATE INDEX IF NOT EXISTS arc_beats_novel_chapter_idx ON arc_beats(novel_id, chapter_order);
CREATE INDEX IF NOT EXISTS arc_beats_chapter_id_idx ON arc_beats(chapter_id);
CREATE TABLE IF NOT EXISTS volume_reviews (id text PRIMARY KEY, novel_id text NOT NULL, volume_id text NOT NULL, round integer NOT NULL, overall text DEFAULT '' NOT NULL, score real, strengths_json text DEFAULT '[]' NOT NULL, weaknesses_json text DEFAULT '[]' NOT NULL, structure_json text DEFAULT '{}' NOT NULL, character_arcs_json text DEFAULT '[]' NOT NULL, open_threads_json text DEFAULT '[]' NOT NULL, recommendations_json text DEFAULT '[]' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (volume_id) REFERENCES volumes(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS volume_reviews_volume_id_idx ON volume_reviews(volume_id, round);
CREATE INDEX IF NOT EXISTS volume_reviews_novel_id_idx ON volume_reviews(novel_id);
CREATE TABLE IF NOT EXISTS editorial_reports (id text PRIMARY KEY, novel_id text NOT NULL, scope_type text DEFAULT 'book' NOT NULL, scope_id text, summary text DEFAULT '' NOT NULL, risks_json text DEFAULT '[]' NOT NULL, recommendations_json text DEFAULT '[]' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS editorial_reports_novel_id_idx ON editorial_reports(novel_id, created_at);
CREATE TABLE IF NOT EXISTS annotations (id text PRIMARY KEY, novel_id text NOT NULL, parent_id text, target_type text NOT NULL, target_id text, field text NOT NULL, source text DEFAULT 'user' NOT NULL, anchor_type text DEFAULT 'paragraph' NOT NULL, paragraph_index integer, start_offset integer, end_offset integer, end_paragraph_index integer, quote text DEFAULT '' NOT NULL, comment text DEFAULT '' NOT NULL, suggested_replacement text, status text DEFAULT 'open' NOT NULL, author_session_id text, execution_round_id text, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (parent_id) REFERENCES annotations(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS annotations_target_idx ON annotations(target_type, target_id, status);
CREATE INDEX IF NOT EXISTS annotations_novel_id_idx ON annotations(novel_id);
CREATE TABLE IF NOT EXISTS annotation_rounds (id text PRIMARY KEY, novel_id text NOT NULL, target_type text NOT NULL, target_id text, prompt_snapshot text DEFAULT '' NOT NULL, status text DEFAULT 'running' NOT NULL, annotations_snapshot text DEFAULT '[]' NOT NULL, result_summary text DEFAULT '' NOT NULL, result_ref_id text, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS annotation_rounds_target_idx ON annotation_rounds(target_type, target_id, created_at);
CREATE TABLE IF NOT EXISTS outline_canvas_layout (novel_id text PRIMARY KEY, layout_json text DEFAULT '{}' NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);

CREATE TABLE IF NOT EXISTS hook_rotation (id text PRIMARY KEY, novel_id text NOT NULL, hook_type text NOT NULL, chapter_id text, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS hook_rotation_novel_id_idx ON hook_rotation(novel_id);
CREATE INDEX IF NOT EXISTS hook_rotation_created_at_idx ON hook_rotation(novel_id, created_at);
CREATE TABLE IF NOT EXISTS entity_refs (id text PRIMARY KEY, novel_id text NOT NULL, source_type text NOT NULL, source_id text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, ref_field text NOT NULL, ref_text text DEFAULT '' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS entity_refs_target_idx ON entity_refs(target_type, target_id);
CREATE INDEX IF NOT EXISTS entity_refs_source_idx ON entity_refs(source_type, source_id);
CREATE TABLE IF NOT EXISTS pending_updates (id text PRIMARY KEY, novel_id text NOT NULL, source_type text NOT NULL, source_id text NOT NULL, trigger_type text NOT NULL, trigger_id text NOT NULL, trigger_field text DEFAULT '' NOT NULL, old_value text DEFAULT '' NOT NULL, new_value text DEFAULT '' NOT NULL, reason text DEFAULT '' NOT NULL, status text DEFAULT 'pending' NOT NULL, priority text DEFAULT 'medium' NOT NULL, created_at integer NOT NULL, resolved_at integer, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS pending_updates_novel_id_idx ON pending_updates(novel_id);
CREATE INDEX IF NOT EXISTS pending_updates_status_idx ON pending_updates(novel_id, status);
CREATE TABLE IF NOT EXISTS saga_sessions (id text PRIMARY KEY, novel_id text NOT NULL, trigger_type text NOT NULL, trigger_id text NOT NULL, trigger_field text DEFAULT '' NOT NULL, old_value text DEFAULT '' NOT NULL, new_value text DEFAULT '' NOT NULL, reason text DEFAULT '' NOT NULL, status text DEFAULT 'started' NOT NULL, total_tasks integer DEFAULT 0 NOT NULL, completed_tasks integer DEFAULT 0 NOT NULL, failed_tasks integer DEFAULT 0 NOT NULL, current_task_id text, created_at integer NOT NULL, updated_at integer NOT NULL, completed_at integer, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS saga_sessions_novel_id_idx ON saga_sessions(novel_id);
CREATE INDEX IF NOT EXISTS saga_sessions_status_idx ON saga_sessions(novel_id, status);
CREATE TABLE IF NOT EXISTS description_history (id text PRIMARY KEY, novel_id text NOT NULL, entity_type text NOT NULL, entity_id text NOT NULL, field text DEFAULT 'description' NOT NULL, old_value text DEFAULT '' NOT NULL, new_value text DEFAULT '' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS description_history_entity_idx ON description_history(entity_type, entity_id);
CREATE VIRTUAL TABLE IF NOT EXISTS chapter_summary_fts USING fts5(novel_id UNINDEXED, chapter_id UNINDEXED, chapter_order UNINDEXED, title, body, tokenize = 'trigram');
INSERT INTO chapter_summary_fts(novel_id, chapter_id, chapter_order, title, body)
SELECT c.novel_id, s.chapter_id, c."order", c.title, COALESCE(s.summary, '') || ' ' || COALESCE(s.key_events, '[]')
FROM chapter_summaries s
JOIN chapters c ON c.id = s.chapter_id
WHERE NOT EXISTS (
  SELECT 1 FROM chapter_summary_fts f WHERE f.novel_id = c.novel_id AND f.chapter_id = s.chapter_id
);
CREATE TABLE IF NOT EXISTS techniques (id text PRIMARY KEY, name text NOT NULL, principle text NOT NULL, instruction text NOT NULL, scene_types text DEFAULT '[]' NOT NULL, level text NOT NULL, evidence text DEFAULT '[]' NOT NULL, common_misuse text DEFAULT '' NOT NULL, when_to_use text, problem_tags text, confidence real DEFAULT 0.5 NOT NULL, status text DEFAULT 'unverified' NOT NULL, scope text DEFAULT 'general' NOT NULL, scope_reviewed_at integer, embedding text, usage_count integer DEFAULT 0 NOT NULL, last_used_at integer, usage_ledger text DEFAULT '[]' NOT NULL, promoted_from text, novel_id text, created_at integer NOT NULL, updated_at integer NOT NULL);
CREATE INDEX IF NOT EXISTS technique_status_idx ON techniques(status);
CREATE INDEX IF NOT EXISTS technique_level_idx ON techniques(level);
CREATE VIRTUAL TABLE IF NOT EXISTS technique_fts USING fts5(novel_id UNINDEXED, technique_id UNINDEXED, text, tokenize = 'trigram');
CREATE TABLE IF NOT EXISTS technique_activation (novel_id text NOT NULL, chapter_id text NOT NULL, technique_id text NOT NULL, purpose text NOT NULL, channel text DEFAULT 'auto' NOT NULL, active integer DEFAULT 1 NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, PRIMARY KEY (novel_id, chapter_id, technique_id, purpose), FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE, FOREIGN KEY (technique_id) REFERENCES techniques(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS technique_activation_chapter_idx ON technique_activation(novel_id, chapter_id, purpose, active);
CREATE TABLE IF NOT EXISTS technique_activation_state (novel_id text NOT NULL, chapter_id text NOT NULL, purpose text NOT NULL, guidance text, updated_at integer NOT NULL, PRIMARY KEY (novel_id, chapter_id, purpose), FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS technique_pool_state (novel_id text NOT NULL, chapter_id text NOT NULL, purpose text NOT NULL, pool_ids text DEFAULT '[]' NOT NULL, relevant_ids text DEFAULT '[]' NOT NULL, context_hash text DEFAULT '' NOT NULL, created_at integer NOT NULL, PRIMARY KEY (novel_id, chapter_id, purpose), FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS technique_feedback (id text PRIMARY KEY, technique_id text NOT NULL, chapter_id text NOT NULL, score real NOT NULL, was_used integer DEFAULT 0 NOT NULL, comment text DEFAULT '' NOT NULL, source text DEFAULT 'active' NOT NULL, created_at integer NOT NULL);
CREATE INDEX IF NOT EXISTS technique_feedback_technique_id_idx ON technique_feedback(technique_id);
CREATE INDEX IF NOT EXISTS technique_feedback_chapter_id_idx ON technique_feedback(chapter_id);
CREATE TABLE IF NOT EXISTS technique_shadow_log (id text PRIMARY KEY, novel_id text NOT NULL, chapter_number integer NOT NULL, scene_type text NOT NULL, query_text text DEFAULT '' NOT NULL, retrieved_technique_ids text DEFAULT '[]' NOT NULL, retrieved_technique_names text DEFAULT '[]' NOT NULL, created_at integer NOT NULL);
CREATE INDEX IF NOT EXISTS technique_shadow_log_novel_id_idx ON technique_shadow_log(novel_id);
CREATE TABLE IF NOT EXISTS chapter_cleanup_proposals (id text PRIMARY KEY, novel_id text NOT NULL, chapter_id text NOT NULL, kind text NOT NULL, paragraph_index integer NOT NULL, start_offset integer NOT NULL, end_offset integer NOT NULL, quote text NOT NULL, replacement text DEFAULT '' NOT NULL, reason text DEFAULT '' NOT NULL, confidence real DEFAULT 1 NOT NULL, status text DEFAULT 'pending' NOT NULL, fail_reason text, applied_from_version_id text, applied_to_version_id text, source_run_id text, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS chapter_cleanup_proposals_novel_status_idx ON chapter_cleanup_proposals(novel_id, status);
CREATE INDEX IF NOT EXISTS chapter_cleanup_proposals_chapter_idx ON chapter_cleanup_proposals(chapter_id, status);`
// 世界地图局部平面坐标固定为 0..10000，几何类型由应用层和 SQLite CHECK 共同约束。
CREATE_TABLES_SQL += `
CREATE TABLE IF NOT EXISTS world_maps (id text PRIMARY KEY, novel_id text NOT NULL, title text DEFAULT '' NOT NULL, description text DEFAULT '' NOT NULL, status text NOT NULL CHECK (status IN ('draft', 'active')), created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS world_maps_novel_status_idx ON world_maps(novel_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS world_maps_one_active_per_novel_idx ON world_maps(novel_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS world_maps_one_draft_per_novel_idx ON world_maps(novel_id) WHERE status = 'draft';
CREATE TABLE IF NOT EXISTS world_map_features (id text PRIMARY KEY, map_id text NOT NULL, novel_id text NOT NULL, world_entry_id text, kind text NOT NULL CHECK (kind IN ('region', 'place')), name text NOT NULL, description text DEFAULT '' NOT NULL, color text DEFAULT '#64748b' NOT NULL, x real, y real, polygon_json text DEFAULT '[]' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (map_id) REFERENCES world_maps(id) ON DELETE CASCADE, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (world_entry_id) REFERENCES world_entries(id) ON DELETE SET NULL, CHECK ((kind = 'place' AND x IS NOT NULL AND y IS NOT NULL AND x >= 0 AND x <= 10000 AND y >= 0 AND y <= 10000) OR (kind = 'region' AND x IS NULL AND y IS NULL)));
CREATE INDEX IF NOT EXISTS world_map_features_map_idx ON world_map_features(map_id);
CREATE INDEX IF NOT EXISTS world_map_features_novel_idx ON world_map_features(novel_id);
CREATE INDEX IF NOT EXISTS world_map_features_world_entry_idx ON world_map_features(world_entry_id);
CREATE TABLE IF NOT EXISTS character_map_pins (id text PRIMARY KEY, map_id text NOT NULL, novel_id text NOT NULL, character_id text NOT NULL, feature_id text, x real NOT NULL CHECK (x >= 0 AND x <= 10000), y real NOT NULL CHECK (y >= 0 AND y <= 10000), created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (map_id) REFERENCES world_maps(id) ON DELETE CASCADE, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE, FOREIGN KEY (feature_id) REFERENCES world_map_features(id) ON DELETE SET NULL);
CREATE UNIQUE INDEX IF NOT EXISTS character_map_pins_map_character_key ON character_map_pins(map_id, character_id);
CREATE INDEX IF NOT EXISTS character_map_pins_map_idx ON character_map_pins(map_id);
CREATE INDEX IF NOT EXISTS character_map_pins_novel_idx ON character_map_pins(novel_id);
CREATE INDEX IF NOT EXISTS character_map_pins_character_idx ON character_map_pins(character_id);
CREATE TABLE IF NOT EXISTS setting_images (id text PRIMARY KEY, novel_id text NOT NULL, owner_type text NOT NULL CHECK (owner_type IN ('world_entry', 'character')), owner_id text NOT NULL, filename text DEFAULT '' NOT NULL, mime text NOT NULL, bytes integer NOT NULL, source text DEFAULT 'user' NOT NULL, sort_order integer DEFAULT 0 NOT NULL, note text DEFAULT '' NOT NULL, created_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS setting_images_owner_idx ON setting_images(novel_id, owner_type, owner_id, sort_order);
CREATE TABLE IF NOT EXISTS manual_edit_sync_queue (id text PRIMARY KEY, novel_id text NOT NULL, entity text NOT NULL, entity_id text, field text NOT NULL DEFAULT '', category text NOT NULL DEFAULT 'creative_fact', status text NOT NULL DEFAULT 'pending', source_fingerprint text, failure_reason text, source text NOT NULL DEFAULT 'manual', created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS manual_edit_sync_queue_novel_status_idx ON manual_edit_sync_queue(novel_id, status);
CREATE INDEX IF NOT EXISTS manual_edit_sync_queue_fingerprint_idx ON manual_edit_sync_queue(novel_id, entity, entity_id, source_fingerprint);
CREATE TABLE IF NOT EXISTS upgrade_state (novel_id text PRIMARY KEY, gate text NOT NULL DEFAULT 'open', updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS upgrade_run (id text PRIMARY KEY, novel_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, activated_at INTEGER, paused_at INTEGER, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS upgrade_run_novel_status_idx ON upgrade_run(novel_id, status);
CREATE TABLE IF NOT EXISTS upgrade_run_chapter (id text PRIMARY KEY, run_id TEXT NOT NULL, chapter_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, started_at INTEGER, completed_at INTEGER, resume_at INTEGER, failure_class TEXT, failure_message TEXT, failure_action TEXT, failure_detail TEXT, queue_entry_id TEXT, FOREIGN KEY (run_id) REFERENCES upgrade_run(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS upgrade_run_chapter_run_idx ON upgrade_run_chapter(run_id, status);
CREATE INDEX IF NOT EXISTS upgrade_run_chapter_chapter_idx ON upgrade_run_chapter(chapter_id);
CREATE TABLE IF NOT EXISTS story_spine_entries (id text PRIMARY KEY, novel_id text NOT NULL, chapter_id text, chapter_order integer, content text NOT NULL, kind text NOT NULL DEFAULT 'chapter', source_fingerprint text, status text NOT NULL DEFAULT 'pending', created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS story_spine_entries_novel_idx ON story_spine_entries(novel_id);
CREATE INDEX IF NOT EXISTS story_spine_entries_chapter_idx ON story_spine_entries(novel_id, chapter_id);
CREATE TABLE IF NOT EXISTS writing_batch (novel_id text PRIMARY KEY, session_id text NOT NULL, start_chapter integer NOT NULL, total integer NOT NULL, last_completed_chapter integer, status text DEFAULT 'running' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);`

// agent-memory-system §2.1/§2.4：自由事实补全层 + 物化注入包。
// FTS 同步沿用仓库惯例走应用级（写入点显式 delete+insert，见 state-commit），此处只做存量回填。
CREATE_TABLES_SQL += `
CREATE TABLE IF NOT EXISTS memory_fact (id text PRIMARY KEY, novel_id text NOT NULL, chapter_id text, fact_type text NOT NULL, quote text, quote_span text, entity_hint text, text text NOT NULL, status text DEFAULT 'pending' NOT NULL, retired_into text, confidence integer DEFAULT 50 NOT NULL, proof_count integer DEFAULT 1 NOT NULL, created_by text DEFAULT 'observer' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS memory_fact_novel_idx ON memory_fact(novel_id, status);
CREATE INDEX IF NOT EXISTS memory_fact_chapter_idx ON memory_fact(chapter_id);
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fact_fts USING fts5(novel_id UNINDEXED, fact_id UNINDEXED, text, quote, tokenize = 'trigram');
INSERT INTO memory_fact_fts(novel_id, fact_id, text, quote)
SELECT f.novel_id, f.id, f.text, COALESCE(f.quote, '')
FROM memory_fact f
WHERE NOT EXISTS (
  SELECT 1 FROM memory_fact_fts t WHERE t.fact_id = f.id
);
CREATE TABLE IF NOT EXISTS memory_injection_snapshot (novel_id text NOT NULL, chapter_id text NOT NULL, payload text DEFAULT '{}' NOT NULL, budget_used integer DEFAULT 0 NOT NULL, built_at integer NOT NULL, PRIMARY KEY (novel_id, chapter_id), FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE, FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS novel_archives (id text PRIMARY KEY, novel_id text NOT NULL UNIQUE, content_hash text NOT NULL, archive_text_hash text, encoding text NOT NULL, word_count integer NOT NULL, file_path text NOT NULL, split_cursor integer DEFAULT 0 NOT NULL, force_split_range integer DEFAULT 0 NOT NULL, split_min_words integer DEFAULT 2000 NOT NULL, split_max_words integer DEFAULT 3000 NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);`
CREATE_TABLES_SQL += `
CREATE TABLE IF NOT EXISTS novel_split_drafts (id text PRIMARY KEY, novel_id text NOT NULL, archive_text_hash text NOT NULL, window_id text NOT NULL, window_cursor integer NOT NULL, end_offset integer NOT NULL, raw_word_count integer NOT NULL, source_hash text NOT NULL, segments_json text NOT NULL, title_block_json text NOT NULL, status text DEFAULT 'active' NOT NULL, chapter_id text, commit_request_hash text, created_at integer NOT NULL, settled_at integer, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS novel_split_drafts_novel_status_idx ON novel_split_drafts(novel_id, status);
CREATE INDEX IF NOT EXISTS novel_split_drafts_window_idx ON novel_split_drafts(novel_id, window_id);`

// ─── DB 连接缓存 ───

/** 旧全局通用技法库路径；仅用于一次性清理，不再用于运行时读写。 */
function legacyGlobalTechniqueDbPath(): string {
  const env = process.env.OPENNOVEL_TECHNIQUE_DB
  if (env) return env
  const base = xdgData ?? join(homedir(), ".local", "share")
  return join(base, "opennovel", "techniques.db")
}

/** 一次性删除旧全局通用技法库及其 sidecar 文件；文件不存在或删除失败都不阻断启动。 */
export function removeLegacyGlobalTechniqueStore(): void {
  const dbPath = legacyGlobalTechniqueDbPath()
  closeDbPath(dbPath)
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      rmSync(`${dbPath}${suffix}`, { force: true })
    } catch (error) {
      console.warn(`[novel-store] 旧全局技法库清理失败，下次启动重试: ${dbPath}${suffix}`, error)
    }
  }
}

const _dbCache = new Map<string, Db>()

export type { Db }

export function getDb(directory?: string | null, options?: { fresh?: boolean }): Db {
  const dbPath = getDbPath(directory)
  // fresh 重建前必须先驱逐旧连接，否则 Windows 下新旧连接可能争用 SQLite 写锁。
  if (options?.fresh) closeDb(dbPath)
  if (!options?.fresh) {
    const cached = _dbCache.get(dbPath)
    if (cached) return cached
  }
  const dir = join(dbPath, "..")
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const db = createDb(dbPath, CREATE_TABLES_SQL)
  if (!options?.fresh) _dbCache.set(dbPath, db)
  return db
}

/**
 * 关闭并驱逐某项目的缓存连接。
 *
 * 云盘同步拉取远端快照替换 novel.db 文件前必须调用——否则替换后旧连接
 * 仍持有已失效的文件句柄，后续写入会落到被替换掉的旧文件上。
 */
/** 按数据库文件路径直接驱逐缓存连接（无法经书目录解析的路径使用），语义同 closeDb。 */
export function closeDbPath(dbPath: string): void {
  const cached = _dbCache.get(dbPath)
  if (!cached) return
  _dbCache.delete(dbPath)
  cached.$client.close()
}

export function closeDb(directory?: string | null): void {
  closeDbPath(getDbPath(directory))
}

// ─── 会话标记 API ───

/**
 * 将会话标记为小说会话（幂等）
 *
 * 同一 (sessionId, novelId) 已存在时直接返回，不重复插入。
 */
export async function tagNovelSession(sessionId: string, novelId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  const existing = await db
    .select({ id: SessionNovelTable.id })
    .from(SessionNovelTable)
    .where(and(eq(SessionNovelTable.session_id, sessionId), eq(SessionNovelTable.novel_id, novelId)))
    .limit(1)
    .all()
  if (existing.length > 0) return
  const id = crypto.randomUUID()
  await db.insert(SessionNovelTable).values({ id, session_id: sessionId, novel_id: novelId }).run()
}

/**
 * 获取会话关联的小说 ID
 */
export async function getNovelForSession(sessionId: string, directory?: string | null): Promise<string | undefined> {
  const db = getDb(directory)
  const rows = await db.select().from(SessionNovelTable).where(eq(SessionNovelTable.session_id, sessionId)).all()
  return rows[0]?.novel_id
}

/**
 * 列出当前目录下所有「会话 ↔ 小说」绑定关系（含小说标题），
 * 供会话页侧边栏一次性构建书籍分组，避免逐会话 N+1 查询。
 */
export async function listSessionNovelBindings(
  directory?: string | null,
): Promise<Array<{ sessionID: string; novelID: string; novelTitle: string }>> {
  const db = getDb(directory)
  const rows = await db
    .select({
      sessionID: SessionNovelTable.session_id,
      novelID: SessionNovelTable.novel_id,
      novelTitle: NovelTable.title,
    })
    .from(SessionNovelTable)
    .innerJoin(NovelTable, eq(SessionNovelTable.novel_id, NovelTable.id))
    .all()
  return rows
}

/**
 * 检查是否为小说会话
 */
export async function isNovelSession(sessionId: string, directory?: string | null): Promise<boolean> {
  const novelId = await getNovelForSession(sessionId, directory)
  return novelId !== undefined
}

/**
 * 解析会话关联的小说 ID，未绑定则尝试懒绑定。
 *
 * 懒绑定规则：当 DB 中恰好存在一本小说时，将其标记为该会话的小说并继续；
 * 0 本或多本均跳过，避免错误绑定。
 */
export async function resolveNovelForSession(
  sessionId: string,
  directory?: string | null,
): Promise<string | undefined> {
  const db = getDb(directory)
  const rows = await db
    .select({ novel_id: SessionNovelTable.novel_id })
    .from(SessionNovelTable)
    .where(eq(SessionNovelTable.session_id, sessionId))
    .limit(1)
    .all()
  if (rows.length > 0) return rows[0].novel_id

  const novels = await db.select({ id: NovelTable.id }).from(NovelTable).limit(2).all()
  if (novels.length !== 1) return undefined
  const novelId = novels[0].id
  await tagNovelSession(sessionId, novelId, directory)
  return novelId
}
/**
 * 解析会话归属小说，支持沿父会话链继承（subagent-session-binding D2）。
 *
 * 解析顺序：
 * 1. 会话自身绑定（含既有「目录恰好一本书」的单书懒绑定）；
 * 2. 沿父会话链逐级向上查找最近一个有绑定关系的祖先会话；
 * 3. 均未命中返回 undefined（无归属）。
 *
 * 命中祖先绑定时将书籍幂等写回当前会话（继承持久化），后续解析直接命中自身绑定。
 * parentOf 由调用方注入（novel-store 不依赖会话库）：返回父会话 ID，无父或查询失败
 * 时返回 undefined——查询失败按无归属降级，不阻断调用方流程。
 */
export async function resolveNovelForSessionWithInheritance(
  sessionId: string,
  directory?: string | null,
  parentOf?: (sessionId: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  const direct = await resolveNovelForSession(sessionId, directory)
  if (direct) return direct
  if (!parentOf) return undefined

  const seen = new Set([sessionId])
  let current = await parentOf(sessionId).catch(() => undefined)
  while (current) {
    if (seen.has(current)) return undefined
    seen.add(current)
    const inherited = await getNovelForSession(current, directory)
    if (inherited) {
      await tagNovelSession(sessionId, inherited, directory)
      return inherited
    }
    current = await parentOf(current).catch(() => undefined)
  }
  return undefined
}

// ─── Chapter outline persistence ───

/** 判断章纲是否足以驱动写作；旧空模板占位符视为不可用。 */
export function isUsableChapterOutline(outline: string | null | undefined): boolean {
  if (!outline) return false
  if (!outline.includes("（待填写）")) return outline.trim().length > 0
  return outline.length >= 2000
}

export type ResolvedChapterOutline = {
  readonly outline: string | null
  readonly available: boolean
  readonly source: "database" | "file" | "missing"
}

/**
 * 按小说 ID 和章节序号解析章纲：数据库优先；旧数据库为空时读取并导入 Markdown 文件。
 * 文件读取失败不抛出，调用方可按章纲缺失继续处理。
 */
export async function resolveChapterOutline(
  novelId: string,
  chapterNumber: number,
  directory?: string | null,
): Promise<ResolvedChapterOutline> {
  const db = getDb(directory)
  const [chapter] = await db
    .select()
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, novelId), eq(ChapterTable.order, chapterNumber)))
    .all()
  if (chapter?.outline) {
    return { outline: chapter.outline, available: isUsableChapterOutline(chapter.outline), source: "database" }
  }

  const filePath = join(join(getDbPath(directory), ".."), "outlines", `chapter-${chapterNumber}.md`)
  if (!existsSync(filePath)) return { outline: null, available: false, source: "missing" }
  let fileOutline: string
  try {
    fileOutline = readFileSync(filePath, "utf-8")
  } catch {
    return { outline: null, available: false, source: "missing" }
  }
  if (chapter && isUsableChapterOutline(fileOutline)) {
    await updateChapter(chapter.id, { outline: fileOutline }, directory)
  }
  return { outline: fileOutline, available: isUsableChapterOutline(fileOutline), source: "file" }
}

export async function resolveMasterOutline(
  novelId: string,
  directory?: string | null,
): Promise<{ outline: string | null; available: boolean; source: "database" | "file" | "missing" }> {
  const db = getDb(directory)
  const [novel] = await db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).all()
  if (novel?.master_outline) {
    return { outline: novel.master_outline, available: true, source: "database" }
  }

  const outlinesDir = join(getDbPath(directory), "..", "outlines")
  const filePath = join(outlinesDir, "master-outline.md")
  const legacyPath = join(outlinesDir, "master.md")
  const readPath = existsSync(filePath) ? filePath : existsSync(legacyPath) ? legacyPath : null
  if (!readPath) return { outline: null, available: false, source: "missing" }
  let fileOutline: string
  try {
    fileOutline = readFileSync(readPath, "utf-8")
  } catch {
    return { outline: null, available: false, source: "missing" }
  }
  if (novel && fileOutline) {
    await db.update(NovelTable).set({ master_outline: fileOutline, updated_at: Date.now() }).where(eq(NovelTable.id, novelId)).run()
  }
  return { outline: fileOutline, available: Boolean(fileOutline), source: "file" }
}

export async function resolveVolumeOutline(
  novelId: string,
  volumeNumber: number,
  directory?: string | null,
): Promise<{ outline: string | null; available: boolean; source: "database" | "file" | "missing" }> {
  const db = getDb(directory)
  const [volume] = await db
    .select()
    .from(VolumeTable)
    .where(and(eq(VolumeTable.novel_id, novelId), eq(VolumeTable.order, volumeNumber)))
    .all()
  if (volume?.outline) {
    return { outline: volume.outline, available: true, source: "database" }
  }

  const filePath = join(getDbPath(directory), "..", "outlines", "volume-" + volumeNumber + ".md")
  if (!existsSync(filePath)) return { outline: null, available: false, source: "missing" }
  let fileOutline: string
  try {
    fileOutline = readFileSync(filePath, "utf-8")
  } catch {
    return { outline: null, available: false, source: "missing" }
  }
  if (volume && fileOutline) {
    await db.update(VolumeTable).set({ outline: fileOutline }).where(eq(VolumeTable.id, volume.id)).run()
  }
  return { outline: fileOutline, available: Boolean(fileOutline), source: "file" }
}


// ─── 技法库管理 API ───
type TechniqueLevel = "paragraph" | "sentence" | "dialogue" | "description" | "transition"
type TechniqueStatus = "unverified" | "verified" | "shadow" | "archived"

type TechniqueRecord = typeof TechniqueTable.$inferSelect
type TechniqueFeedbackRecord = typeof TechniqueFeedbackTable.$inferSelect

function techniqueDb(directory?: string | null) {
  return getDb(directory)
}

export type CreateTechniqueData = {
  name: string
  instruction: string
  principle?: string
  sceneTypes?: ReadonlyArray<string>
  level?: TechniqueLevel
  evidence?: ReadonlyArray<{
    sourceTitle: string
    sourceLocation: string
    excerpt: string
    annotation: string
  }>
  commonMisuse?: string
  status?: TechniqueStatus
  /** 内容性质：general=通用写法；adult=成人内容技法。缺省 general。 */
  scope?: "general" | "adult"
  /** 检索元数据：适用时机（可选，内部/agent 入库路径使用）。 */
  whenToUse?: string
  /** 检索元数据：问题标签（可选，内部/agent 入库路径使用）。 */
  problemTags?: ReadonlyArray<string>
  /** 书级归属（内部/agent 入库路径使用；管理面板旧入口可缺省为 null）。 */
  novelId?: string | null
}

export type UpdateTechniqueData = Partial<CreateTechniqueData>

function toTechnique(row: TechniqueRecord) {
  const problemTags = parseTechniqueStringArray(row.problem_tags ?? "")
  return {
    id: row.id,
    name: row.name,
    principle: row.principle,
    instruction: row.instruction,
    sceneTypes: parseTechniqueStringArray(row.scene_types),
    level: row.level as TechniqueLevel,
    evidence: parseTechniqueEvidence(row.evidence),
    commonMisuse: row.common_misuse,
    // 检索元数据可空：空值不携带 key（optional 契约允许缺省）
    ...(row.when_to_use != null && row.when_to_use.trim().length > 0 ? { whenToUse: row.when_to_use } : {}),
    ...(problemTags.length > 0 ? { problemTags } : {}),
    confidence: row.confidence,
    status: row.status as TechniqueStatus,
    scope: (row.scope ?? "general") as "general" | "adult",
    usageCount: row.usage_count,
    // last_used_at 为 NULL（从未使用）时不携带 key：optional 契约允许缺省、拒绝显式 undefined
    ...(row.last_used_at != null ? { lastUsedAt: row.last_used_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function parseTechniqueStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function parseTechniqueEvidence(raw: string): Array<{
  sourceTitle: string
  sourceLocation: string
  excerpt: string
  annotation: string
}> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is { sourceTitle: string; sourceLocation: string; excerpt: string; annotation: string } =>
        typeof item === "object" && item !== null && !Array.isArray(item),
    )
  } catch {
    return []
  }
}

export type NormalizeTechniqueEvidenceResult =
  | { ok: true; evidence: TechniqueEvidence[] }
  | { ok: false; reason: string }

/**
 * 技法证据入库规范化：按迁移同款规则补全缺失（含 null/非字符串值）的字符串字段后，
 * 逐条经 TechniqueEvidence 协议契约校验。不可修复的候选（元素非对象等）被拒绝并说明原因。
 * save_technique 等直写路径在写库前调用，与存量回填迁移共用同一份补全规则。
 */
export function normalizeTechniqueEvidence(evidence: ReadonlyArray<unknown>): NormalizeTechniqueEvidenceResult {
  const normalized: TechniqueEvidence[] = []
  for (const [index, element] of evidence.entries()) {
    const result = inspectEvidenceElement(element)
    if (result.kind === "not_object") return { ok: false, reason: `证据第 ${index + 1} 条不是对象，无法补全` }
    const decoded = Schema.decodeUnknownOption(TechniqueEvidence)(result.element)
    if (Option.isNone(decoded)) return { ok: false, reason: `证据第 ${index + 1} 条补全后仍不满足协议契约` }
    normalized.push(decoded.value)
  }
  return { ok: true, evidence: normalized }
}

function toTechniqueFeedback(row: TechniqueFeedbackRecord) {
  return {
    id: row.id,
    techniqueId: row.technique_id,
    chapterId: row.chapter_id,
    score: row.score,
    wasUsed: row.was_used === 1,
    comment: row.comment,
    createdAt: row.created_at,
  }
}

/** 列出技法库，按置信度和更新时间排序；embedding 向量不进入管理接口。 */
export async function listTechniques(directory?: string | null) {
  const db = techniqueDb(directory)
  const rows = await db
    .select({
      id: TechniqueTable.id,
      name: TechniqueTable.name,
      principle: TechniqueTable.principle,
      instruction: TechniqueTable.instruction,
      scene_types: TechniqueTable.scene_types,
      level: TechniqueTable.level,
      evidence: TechniqueTable.evidence,
      common_misuse: TechniqueTable.common_misuse,
      when_to_use: TechniqueTable.when_to_use,
      problem_tags: TechniqueTable.problem_tags,
      confidence: TechniqueTable.confidence,
      status: TechniqueTable.status,
      scope: TechniqueTable.scope,
      usage_count: TechniqueTable.usage_count,
      last_used_at: TechniqueTable.last_used_at,
      created_at: TechniqueTable.created_at,
      updated_at: TechniqueTable.updated_at,
    })
    .from(TechniqueTable)
    .orderBy(desc(TechniqueTable.confidence), desc(TechniqueTable.updated_at))
    .all()
  return rows.map((row) => toTechnique(row as TechniqueRecord))
}

/** 读取单条技法及其反馈记录。 */
export async function getTechnique(id: string, directory?: string | null) {
  const db = techniqueDb(directory)
  const [row] = await db.select().from(TechniqueTable).where(eq(TechniqueTable.id, id)).limit(1).all()
  if (!row) return null
  const feedbackRows = await db
    .select()
    .from(TechniqueFeedbackTable)
    .where(eq(TechniqueFeedbackTable.technique_id, id))
    .orderBy(desc(TechniqueFeedbackTable.created_at))
    .all()
  return { technique: toTechnique(row), feedbacks: feedbackRows.map(toTechniqueFeedback) }
}

/** 人工创建技法；初始 confidence 与写作管线新技法保持一致。 */
export async function createTechnique(input: CreateTechniqueData, directory?: string | null) {
  const db = techniqueDb(directory)
  const now = Date.now()
  const values = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    principle: input.principle?.trim() ?? "",
    instruction: input.instruction.trim(),
    scene_types: JSON.stringify(input.sceneTypes ?? ["general"]),
    level: input.level ?? "paragraph",
    evidence: JSON.stringify(input.evidence ?? []),
    common_misuse: input.commonMisuse?.trim() ?? "",
    when_to_use: input.whenToUse?.trim() || null,
    problem_tags: input.problemTags
      ? JSON.stringify(input.problemTags.map((tag) => tag.trim()).filter((tag) => tag.length > 0))
      : null,
    confidence: 0.5,
    status: input.status ?? "unverified",
    scope: input.scope ?? "general",
    embedding: null,
    usage_count: 0,
    last_used_at: null,
    novel_id: input.novelId ?? null,
    created_at: now,
    updated_at: now,
  }
  await db.insert(TechniqueTable).values(values).run()
  replaceTechniqueFtsRow(db, {
    id: values.id,
    novelId: values.novel_id,
    name: values.name,
    principle: values.principle,
    instruction: values.instruction,
    commonMisuse: values.common_misuse,
    whenToUse: values.when_to_use,
    problemTags: values.problem_tags,
    sceneTypes: input.sceneTypes ?? ["general"],
    evidence: input.evidence ?? [],
  })
  return toTechnique(values as TechniqueRecord)
}

/** PATCH 语义更新技法；不修改 confidence、embedding 和使用统计。 */
export async function updateTechnique(id: string, patch: UpdateTechniqueData, directory?: string | null) {
  const db = techniqueDb(directory)
  const [row] = await db.select().from(TechniqueTable).where(eq(TechniqueTable.id, id)).limit(1).all()
  if (!row) return null
  const next = {
    name: patch.name?.trim() ?? row.name,
    principle: patch.principle?.trim() ?? row.principle,
    instruction: patch.instruction?.trim() ?? row.instruction,
    scene_types: patch.sceneTypes ? JSON.stringify(patch.sceneTypes) : row.scene_types,
    level: patch.level ?? row.level,
    evidence: patch.evidence ? JSON.stringify(patch.evidence) : row.evidence,
    common_misuse: patch.commonMisuse?.trim() ?? row.common_misuse,
    when_to_use: patch.whenToUse !== undefined ? patch.whenToUse.trim() || null : row.when_to_use,
    problem_tags:
      patch.problemTags !== undefined
        ? JSON.stringify(patch.problemTags.map((tag) => tag.trim()).filter((tag) => tag.length > 0))
        : row.problem_tags,
    status: patch.status ?? row.status,
    scope: patch.scope ?? (row.scope ?? "general"),
    novel_id: patch.novelId !== undefined ? patch.novelId : row.novel_id,
    updated_at: Date.now(),
  }
  await db.update(TechniqueTable).set(next).where(eq(TechniqueTable.id, id)).run()
  replaceTechniqueFtsRow(db, {
    id,
    novelId: next.novel_id,
    name: next.name,
    principle: next.principle,
    instruction: next.instruction,
    commonMisuse: next.common_misuse,
    whenToUse: next.when_to_use,
    problemTags: next.problem_tags,
    sceneTypes: parseTechniqueStringArray(next.scene_types),
    evidence: next.evidence,
  })
  return toTechnique({ ...row, ...next })
}

/** 删除技法及其反馈记录，避免孤儿反馈在 UI 中残留。 */
export async function deleteTechnique(id: string, directory?: string | null) {
  const db = techniqueDb(directory)
  const [row] = await db
    .select({ id: TechniqueTable.id })
    .from(TechniqueTable)
    .where(eq(TechniqueTable.id, id))
    .limit(1)
    .all()
  if (!row) return false
  deleteTechniqueFtsRow(db, id)
  await db.delete(TechniqueActivationTable).where(eq(TechniqueActivationTable.technique_id, id)).run()
  await db.delete(TechniqueFeedbackTable).where(eq(TechniqueFeedbackTable.technique_id, id)).run()
  await db.delete(TechniqueTable).where(eq(TechniqueTable.id, id)).run()
  return true
}

function techniqueConfigPath(directory?: string | null) {
  return join(join(getDbPath(directory), ".."), "config.json")
}

/** 技法注入开关缺省开启；仅显式 boolean false 关闭，缺失、非法值或文件损坏都按开启处理。 */
export function readTechniqueInjection(directory?: string | null): boolean {
  const path = techniqueConfigPath(directory)
  if (!existsSync(path)) return true
  let raw: string
  try {
    raw = readFileSync(path, "utf-8")
  } catch {
    return true
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
  try {
    const data = JSON.parse(raw) as Record<string, unknown>
    return data.technique_injection !== false
  } catch {
    return true
  }
}

/**
 * 只写入 technique_injection，保留其他配置字段。
 * 文件损坏或写入失败返回 null，调用方转成 400 而不是静默覆盖配置。
 */
export function writeTechniqueInjection(
  directory: string | null | undefined,
  enabled: boolean,
): { enabled: boolean } | null {
  const path = techniqueConfigPath(directory)
  let data: Record<string, unknown> = {}
  if (existsSync(path)) {
    try {
      data = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>
    } catch {
      return null
    }
    try {
      copyFileSync(path, `${path}.bak`)
    } catch {
      return null
    }
  }
  data.technique_injection = enabled
  try {
    mkdirSync(join(path, ".."), { recursive: true })
  } catch {
    return null
  }
  let fd: number | null = null
  try {
    fd = openSync(path, "w")
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", 0, "utf-8")
    fsyncSync(fd)
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
  return { enabled }
}

/**
 * 书级内容性质读取： novels 表首行 content_nature 列（'general' | 'adult'）。
 * 运行时闸门唯一判定来源；无行、缺列或任何异常一律按 'general' 从紧回落，不中断写作主流程。
 */
export async function getBookContentNature(
  directory?: string | null,
  novelId?: string | null,
): Promise<"adult" | "general"> {
  try {
    const db = getDb(directory)
    const [row] = novelId
      ? db
          .select({ content_nature: NovelTable.content_nature })
          .from(NovelTable)
          .where(eq(NovelTable.id, novelId))
          .limit(1)
          .all()
      : db.select({ content_nature: NovelTable.content_nature }).from(NovelTable).limit(1).all()
    return row?.content_nature === "adult" ? "adult" : "general"
  } catch {
    return "general"
  }
}

/** 一次性迁移期使用：书库 techniques 表是否存在 scope=adult 行（存量书 content_nature 置位依据）。 */
export async function bookHasAdultTechniques(directory?: string | null): Promise<boolean> {
  const db = getDb(directory)
  const [row] = await db
    .select({ id: TechniqueTable.id })
    .from(TechniqueTable)
    .where(eq(TechniqueTable.scope, "adult"))
    .limit(1)
    .all()
  return row !== undefined
}
// ─── Approval gate (re-export) ───

export * from "./approval.js"

// ─── 自评价指标写入端（evaluate-metric） ───

export * from "./evaluate-metric.js"

// ─── 工具改进日志文件底座（evaluate-insight） ───

export * from "./evaluate-insight.js"

// ─── Project mode helpers (re-export) ───

export * from "./mode.js"

// ─── Character profile (character-profile) ───

export * from "./profile.js"

/**
 * 创建章节（组合形态）：写库逻辑同步收口本函数，供外层组合点事务内复用。
 * content 缺省为既有行为（空正文、字数 0）；书籍导入等场景传入初始正文时
 * 一次性写入 content 与字数（导入正文不算修订，不落 chapter_versions）。
 * 自编号接续全书末位（chapter-sequence-guard：创建路径同样维护 1..N 唯一连续）。
 */
export function createChapterTx(
  tx: Tx,
  novelId: string,
  title: string,
  order?: number,
  volumeId?: string | null,
  content?: string,
  splitCleaningPending?: string | null,
): string {
  const id = crypto.randomUUID()
  const now = Date.now()
  // 曾默认 0，经 HttpApi 无号建章产生全 0 重号库，后续移动/修复被不变量断言拒绝。
  const nextOrder =
    order ??
    tx
      .select({ order: ChapterTable.order })
      .from(ChapterTable)
      .where(eq(ChapterTable.novel_id, novelId))
      .all()
      .reduce((max, row) => Math.max(max, row.order), 0) +
      1
  tx.insert(ChapterTable)
    .values({
      id,
      novel_id: novelId,
      volume_id: volumeId ?? null,
      title,
      order: nextOrder,
      status: "draft",
      content: content ?? "",
      word_count: content === undefined ? 0 : countWords(content),
      split_cleaning_pending: splitCleaningPending ?? null,
      created_at: now,
      updated_at: now,
    })
    .run()
  return id
}

export async function createChapter(
  novelId: string,
  title: string,
  order?: number,
  volumeId?: string | null,
  directory?: string | null,
): Promise<typeof ChapterTable.$inferSelect> {
  const db = getDb(directory)
  const id = withTransaction(db, (tx) => createChapterTx(tx, novelId, title, order, volumeId))
  return db.select().from(ChapterTable).where(eq(ChapterTable.id, id)).get()!
}

/**
 * 删除章节（完整删除帮手，自包形态）：解锚 → 级联清理 → 删章 → 补位重排与派生同步，
 * 单事务完成。插件 delete_chapter 工具与服务端 deleteChapterEndpoint 共用本入口，
 * 两条删除路径行为一致（chapter-sequence-guard · D4）。
 */
export async function deleteChapter(chapterId: string, directory?: string | null): Promise<ChapterDeletion> {
  return deleteChapterWithSequence(chapterId, directory)
}

/** 创建卷（组合形态）：卷号接续全书末位，供外层组合点事务内复用（如书籍导入整书事务）。 */
export function createVolumeTx(tx: Tx, novelId: string, title: string, summary?: string): string {
  const id = crypto.randomUUID()
  const existing = tx.select().from(VolumeTable).where(eq(VolumeTable.novel_id, novelId)).all()
  const nextOrder = existing.reduce((max, v) => Math.max(max, v.order), 0) + 1
  tx.insert(VolumeTable)
    .values({ id, novel_id: novelId, title, summary: summary ?? "", order: nextOrder, created_at: Date.now() })
    .run()
  return id
}

export async function createVolume(
  novelId: string,
  title: string,
  summary?: string,
  directory?: string | null,
): Promise<typeof VolumeTable.$inferSelect> {
  const db = getDb(directory)
  const id = withTransaction(db, (tx) => createVolumeTx(tx, novelId, title, summary))
  return db.select().from(VolumeTable).where(eq(VolumeTable.id, id)).get()!
}

export async function updateVolume(
  volumeId: string,
  fields: { title?: string; summary?: string },
  directory?: string | null,
): Promise<typeof VolumeTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.title !== undefined) updates.title = fields.title
  if (fields.summary !== undefined) updates.summary = fields.summary
  await db.update(VolumeTable).set(updates).where(eq(VolumeTable.id, volumeId)).run()
  return db.select().from(VolumeTable).where(eq(VolumeTable.id, volumeId)).get()!
}

/** 删除卷（组合形态）：卷内章全部置未分组（保留章节序号），后续卷号 -1 补位，同一事务。 */
export function deleteVolumeTx(tx: Tx, volumeId: string): void {
  const volume = tx.select().from(VolumeTable).where(eq(VolumeTable.id, volumeId)).get()
  if (!volume) throw new Error(`Volume not found: ${volumeId}`)
  tx.update(ChapterTable).set({ volume_id: null }).where(eq(ChapterTable.volume_id, volumeId)).run()
  tx.delete(VolumeTable).where(eq(VolumeTable.id, volumeId)).run()
  tx.update(VolumeTable)
    .set({ order: sql`${VolumeTable.order} - 1` })
    .where(and(eq(VolumeTable.novel_id, volume.novel_id), gt(VolumeTable.order, volume.order)))
    .run()
}

/** 删除卷（自包形态）：章置未分组 + 卷号补位单事务完成。 */
export async function deleteVolume(volumeId: string, directory?: string | null): Promise<void> {
  withTransaction(getDb(directory), (tx) => deleteVolumeTx(tx, volumeId))
}

export async function updateChapter(
  chapterId: string,
  fields: { title?: string; status?: string; outline?: string },
  directory?: string | null,
): Promise<typeof ChapterTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (fields.title !== undefined) updates.title = fields.title
  if (fields.status !== undefined) updates.status = fields.status
  if (fields.outline !== undefined) updates.outline = fields.outline
  await db.update(ChapterTable).set(updates).where(eq(ChapterTable.id, chapterId)).run()
  return db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()!
}

/**
 * 移动章节（自包形态）：to-volume 落目标卷阅读末位全书重排 / up/down 同卷相邻交换，
 * 均经 relocate 原语单事务完成（派生同步 + running 批量作废）；移到「未分组」仅改归属保号。
 */
export async function moveChapter(
  chapterId: string,
  action: "up" | "down" | "to-volume",
  volumeId: string | undefined,
  directory?: string | null,
): Promise<typeof ChapterTable.$inferSelect> {
  return withTransaction(getDb(directory), (tx) => moveChapterTx(tx, chapterId, action, volumeId))
}

export async function createRelationship(
  novelId: string,
  charAId: string,
  charBId: string,
  type: string,
  description?: string,
  directory?: string | null,
): Promise<typeof RelationshipTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  await db
    .insert(RelationshipTable)
    .values({ id, novel_id: novelId, char_a_id: charAId, char_b_id: charBId, type, description: description ?? "" })
    .run()
  return db.select().from(RelationshipTable).where(eq(RelationshipTable.id, id)).get()!
}

export async function updateRelationship(
  relationshipId: string,
  fields: { type?: string; description?: string },
  directory?: string | null,
): Promise<typeof RelationshipTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.type !== undefined) updates.type = fields.type
  if (fields.description !== undefined) updates.description = fields.description
  await db.update(RelationshipTable).set(updates).where(eq(RelationshipTable.id, relationshipId)).run()
  return db.select().from(RelationshipTable).where(eq(RelationshipTable.id, relationshipId)).get()!
}

export async function deleteRelationship(relationshipId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(RelationshipTable).where(eq(RelationshipTable.id, relationshipId)).run()
}

export async function createCharacterState(
  characterId: string,
  input: { chapterId: string; location?: string; mood?: string; summary?: string },
  directory?: string | null,
): Promise<typeof CharacterStateTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  await db
    .insert(CharacterStateTable)
    .values({
      id,
      character_id: characterId,
      chapter_id: input.chapterId,
      active: 1,
      location: input.location ?? "",
      mood: input.mood ?? "",
      summary: input.summary ?? "",
    })
    .run()
  return db.select().from(CharacterStateTable).where(eq(CharacterStateTable.id, id)).get()!
}

export async function updateCharacterState(
  stateId: string,
  fields: { active?: number; location?: string; mood?: string; summary?: string },
  directory?: string | null,
): Promise<typeof CharacterStateTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.active !== undefined) updates.active = fields.active
  if (fields.location !== undefined) updates.location = fields.location
  if (fields.mood !== undefined) updates.mood = fields.mood
  if (fields.summary !== undefined) updates.summary = fields.summary
  await db.update(CharacterStateTable).set(updates).where(eq(CharacterStateTable.id, stateId)).run()
  return db.select().from(CharacterStateTable).where(eq(CharacterStateTable.id, stateId)).get()!
}

export async function deleteCharacterState(stateId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(CharacterStateTable).where(eq(CharacterStateTable.id, stateId)).run()
}

export async function upsertStyleGuide(
  novelId: string,
  fields: { tone?: string; pov?: string; tense?: string; rules?: unknown },
  directory?: string | null,
): Promise<typeof StyleGuideTable.$inferSelect> {
  // 规则先归一化：非空且无法归一化时整体拒绝（tone/pov/tense 也不写入，不产生部分成功）
  const rules = fields.rules === undefined ? undefined : requireNormalizedStyleRules(fields.rules)
  const db = getDb(directory)
  const existing = await db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelId)).get()
  if (!existing) {
    const id = crypto.randomUUID()
    await db
      .insert(StyleGuideTable)
      .values({
        id,
        novel_id: novelId,
        tone: fields.tone ?? "",
        pov: fields.pov ?? "",
        tense: fields.tense ?? "",
        // rules 列是 drizzle json 模式，直接传对象（内部会序列化一次）；再 JSON.stringify 会产生双重编码
        rules: rules ?? {},
      })
      .run()
    return db.select().from(StyleGuideTable).where(eq(StyleGuideTable.id, id)).get()!
  }
  const updates: Record<string, unknown> = {}
  if (fields.tone !== undefined) updates.tone = fields.tone
  if (fields.pov !== undefined) updates.pov = fields.pov
  if (fields.tense !== undefined) updates.tense = fields.tense
  if (rules !== undefined) updates.rules = rules
  await db.update(StyleGuideTable).set(updates).where(eq(StyleGuideTable.id, existing.id)).run()
  return db.select().from(StyleGuideTable).where(eq(StyleGuideTable.id, existing.id)).get()!
}

export async function getSoul(
  novelId: string,
  directory?: string | null,
): Promise<typeof SoulTable.$inferSelect | undefined> {
  const db = getDb(directory)
  return db.select().from(SoulTable).where(eq(SoulTable.novel_id, novelId)).get()
}

export async function upsertSoul(
  novelId: string,
  content: string,
  directory?: string | null,
): Promise<typeof SoulTable.$inferSelect> {
  const db = getDb(directory)
  const existing = await db.select().from(SoulTable).where(eq(SoulTable.novel_id, novelId)).get()
  if (!existing) {
    const id = crypto.randomUUID()
    await db.insert(SoulTable).values({ id, novel_id: novelId, content }).run()
    return db.select().from(SoulTable).where(eq(SoulTable.id, id)).get()!
  }
  await db.update(SoulTable).set({ content, updated_at: Date.now() }).where(eq(SoulTable.id, existing.id)).run()
  return db.select().from(SoulTable).where(eq(SoulTable.id, existing.id)).get()!
}

export async function updateNovel(
  novelId: string,
  fields: { title?: string; synopsis?: string; genre?: string; content_nature?: string },
  directory?: string | null,
): Promise<typeof NovelTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (fields.title !== undefined) updates.title = fields.title
  if (fields.synopsis !== undefined) updates.synopsis = fields.synopsis
  if (fields.genre !== undefined) updates.genre = fields.genre
  if (fields.content_nature !== undefined) updates.content_nature = fields.content_nature
  await db.update(NovelTable).set(updates).where(eq(NovelTable.id, novelId)).run()
  return db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).get()!
}

export async function deleteNovel(novelId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(NovelTable).where(eq(NovelTable.id, novelId)).run()
}

/** 读取原文存档元数据；无存档（存量书/快速拆章书）返回 undefined。 */
export async function getNovelArchive(novelId: string, directory?: string | null) {
  const db = getDb(directory)
  return db.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, novelId)).get()
}

/**
 * 写入原文存档元数据（novelID 唯一）。重复保存覆盖元数据并重置拆章游标——
 * 存档内容变化意味着此前组章结果作废，续跑必须从头评估。
 */
export async function saveNovelArchive(
  novelId: string,
  input: { contentHash: string; encoding: string; wordCount: number; filePath: string },
  directory?: string | null,
): Promise<typeof NovelArchiveTable.$inferSelect> {
  const db = getDb(directory)
  const now = Date.now()
  const existing = db.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, novelId)).get()
  if (existing) {
    await db
      .update(NovelArchiveTable)
      .set({
        content_hash: input.contentHash,
        encoding: input.encoding,
        word_count: input.wordCount,
        file_path: input.filePath,
        split_cursor: 0,
        updated_at: now,
      })
      .where(eq(NovelArchiveTable.novel_id, novelId))
      .run()
    return db.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, novelId)).get()!
  }
  const id = crypto.randomUUID()
  await db
    .insert(NovelArchiveTable)
    .values({
      id,
      novel_id: novelId,
      content_hash: input.contentHash,
      encoding: input.encoding,
      word_count: input.wordCount,
      file_path: input.filePath,
      created_at: now,
      updated_at: now,
    })
    .run()
  return db.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.id, id)).get()!
}

/** 推进拆章游标（组章落章后调用；续跑从该偏移继续）。 */
export async function advanceSplitCursor(novelId: string, cursor: number, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db
    .update(NovelArchiveTable)
    .set({ split_cursor: cursor, updated_at: Date.now() })
    .where(eq(NovelArchiveTable.novel_id, novelId))
    .run()
}

export async function createCharacter(
  novelId: string,
  name: string,
  role?: string,
  description?: string,
  profile?: CharacterProfile,
  directory?: string | null,
): Promise<typeof CharacterTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(CharacterTable)
    .values({
      id,
      novel_id: novelId,
      name,
      role: role ?? "",
      description: description ?? "",
      profile: serializeCharacterProfile(profile),
      created_at: now,
    })
    .run()
  return db.select().from(CharacterTable).where(eq(CharacterTable.id, id)).get()!
}

export async function updateCharacter(
  characterId: string,
  fields: { name?: string; role?: string; description?: string; profile?: CharacterProfile; status?: string },
  directory?: string | null,
): Promise<typeof CharacterTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.name !== undefined) updates.name = fields.name
  if (fields.role !== undefined) updates.role = fields.role
  if (fields.description !== undefined) updates.description = fields.description
  if (fields.profile !== undefined) updates.profile = serializeCharacterProfile(fields.profile)
  if (fields.status !== undefined) updates.status = fields.status
  await db.update(CharacterTable).set(updates).where(eq(CharacterTable.id, characterId)).run()
  return db.select().from(CharacterTable).where(eq(CharacterTable.id, characterId)).get()!
}

/**
 * 删除角色。
 *
 * 保护规则：
 * 1. 主角（role=protagonist）禁止删除——删主角等于删小说。
 * 2. 已在章节正文中出场过的角色禁止硬删——叙事历史不可抹除，
 *    应改用退场（updateCharacter status=departed）。
 * 3. 满足删除条件时手动级联清理 character_states / relationships / entity_refs，
 *    不依赖 FK CASCADE（Node 运行时 foreign_keys 行为不稳）。
 */
export async function deleteCharacter(characterId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  const [char] = await db.select().from(CharacterTable).where(eq(CharacterTable.id, characterId)).all()
  if (!char) return
  if (char.role === "protagonist") {
    throw new Error("PROTAGONIST_CANNOT_BE_DELETED")
  }
  const appeared = await db
    .select({ id: EntityRefTable.id })
    .from(EntityRefTable)
    .where(
      and(
        eq(EntityRefTable.target_type, "character"),
        eq(EntityRefTable.target_id, characterId),
        eq(EntityRefTable.source_type, "chapter"),
      ),
    )
    .limit(1)
    .all()
  if (appeared.length > 0) {
    throw new Error("CHARACTER_APPEARED_IN_CHAPTERS")
  }
  await db.delete(CharacterStateTable).where(eq(CharacterStateTable.character_id, characterId)).run()
  await db
    .delete(RelationshipTable)
    .where(or(eq(RelationshipTable.char_a_id, characterId), eq(RelationshipTable.char_b_id, characterId)))
    .run()
  await db
    .delete(EntityRefTable)
    .where(and(eq(EntityRefTable.target_type, "character"), eq(EntityRefTable.target_id, characterId)))
    .run()
  await deleteSettingImagesForOwner("character", characterId, directory)
  await db.delete(CharacterTable).where(eq(CharacterTable.id, characterId)).run()
}

export async function createTensionPoint(
  novelId: string,
  chapterNumber: number,
  level: number,
  directory?: string | null,
): Promise<typeof TensionLogTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(TensionLogTable)
    .values({
      id,
      novel_id: novelId,
      chapter_number: chapterNumber,
      level,
      created_at: now,
    })
    .run()
  return db.select().from(TensionLogTable).where(eq(TensionLogTable.id, id)).get()!
}

export async function updateTensionPoint(
  pointId: string,
  level: number,
  directory?: string | null,
): Promise<typeof TensionLogTable.$inferSelect> {
  const db = getDb(directory)
  await db.update(TensionLogTable).set({ level }).where(eq(TensionLogTable.id, pointId)).run()
  return db.select().from(TensionLogTable).where(eq(TensionLogTable.id, pointId)).get()!
}

export async function deleteTensionPoint(pointId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(TensionLogTable).where(eq(TensionLogTable.id, pointId)).run()
}

export async function createPlotThread(
  novelId: string,
  title: string,
  priority?: string,
  description?: string,
  directory?: string | null,
): Promise<typeof PlotThreadTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(PlotThreadTable)
    .values({
      id,
      novel_id: novelId,
      title,
      status: "open",
      priority: priority ?? "medium",
      description: description ?? "",
      created_at: now,
    })
    .run()
  return db.select().from(PlotThreadTable).where(eq(PlotThreadTable.id, id)).get()!
}

export async function updatePlotThread(
  threadId: string,
  fields: { title?: string; status?: string; priority?: string; description?: string },
  directory?: string | null,
): Promise<typeof PlotThreadTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.title !== undefined) updates.title = fields.title
  if (fields.status !== undefined) {
    updates.status = fields.status
    updates.closed_at = fields.status === "closed" ? Date.now() : null
  }
  if (fields.priority !== undefined) updates.priority = fields.priority
  if (fields.description !== undefined) updates.description = fields.description
  await db.update(PlotThreadTable).set(updates).where(eq(PlotThreadTable.id, threadId)).run()
  return db.select().from(PlotThreadTable).where(eq(PlotThreadTable.id, threadId)).get()!
}

export async function deletePlotThread(threadId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(PlotThreadTable).where(eq(PlotThreadTable.id, threadId)).run()
}

export async function createForeshadowing(
  novelId: string,
  content: string,
  plantedChapterId?: string | null,
  directory?: string | null,
): Promise<typeof ForeshadowingTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(ForeshadowingTable)
    .values({
      id,
      novel_id: novelId,
      planted_chapter_id: plantedChapterId ?? null,
      content,
      state: "planted",
      created_at: now,
    })
    .run()
  return db.select().from(ForeshadowingTable).where(eq(ForeshadowingTable.id, id)).get()!
}

export async function updateForeshadowing(
  entryId: string,
  fields: { content?: string; state?: string; resolvedChapterId?: string | null },
  directory?: string | null,
): Promise<typeof ForeshadowingTable.$inferSelect | null> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.content !== undefined) updates.content = fields.content
  if (fields.state !== undefined) updates.state = fields.state
  if (fields.resolvedChapterId !== undefined) updates.resolved_chapter_id = fields.resolvedChapterId
  await db.update(ForeshadowingTable).set(updates).where(eq(ForeshadowingTable.id, entryId)).run()
  return db.select().from(ForeshadowingTable).where(eq(ForeshadowingTable.id, entryId)).get() ?? null
}

export async function deleteForeshadowing(entryId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(ForeshadowingTable).where(eq(ForeshadowingTable.id, entryId)).run()
}

export async function createWorldEntry(
  novelId: string,
  category: string,
  title: string,
  content?: string,
  directory?: string | null,
): Promise<typeof WorldEntryTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(WorldEntryTable)
    .values({
      id,
      novel_id: novelId,
      category,
      title,
      content: content ?? "",
      created_at: now,
    })
    .run()
  return db.select().from(WorldEntryTable).where(eq(WorldEntryTable.id, id)).get()!
}

export async function updateWorldEntry(
  entryId: string,
  fields: { category?: string; title?: string; content?: string },
  directory?: string | null,
): Promise<typeof WorldEntryTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (fields.category !== undefined) updates.category = fields.category
  if (fields.title !== undefined) updates.title = fields.title
  if (fields.content !== undefined) updates.content = fields.content
  await db.update(WorldEntryTable).set(updates).where(eq(WorldEntryTable.id, entryId)).run()
  return db.select().from(WorldEntryTable).where(eq(WorldEntryTable.id, entryId)).get()!
}

export async function deleteWorldEntry(entryId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await deleteSettingImagesForOwner("world_entry", entryId, directory)
  await db
    .delete(AnnotationTable)
    .where(and(eq(AnnotationTable.target_type, "world_entry"), eq(AnnotationTable.target_id, entryId)))
    .run()
  await db
    .delete(AnnotationRoundTable)
    .where(and(eq(AnnotationRoundTable.target_type, "world_entry"), eq(AnnotationRoundTable.target_id, entryId)))
    .run()
  await db.delete(WorldEntryTable).where(eq(WorldEntryTable.id, entryId)).run()
}

// ─── 世界地图数据层 ───

export type WorldMapStatus = "draft" | "active"
export type WorldMapPoint = { x: number; y: number }
export type WorldMapStoreErrorCode =
  | "conflict"
  | "feature_not_found"
  | "invalid_coordinate"
  | "invalid_polygon"
  | "map_not_found"
  | "novel_not_found"
  | "parent_not_found"

export class WorldMapStoreError extends Error {
  constructor(
    readonly code: WorldMapStoreErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "WorldMapStoreError"
  }
}

function requireCoordinate(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 10000) {
    throw new WorldMapStoreError("invalid_coordinate", "地图坐标必须在 0..10000 范围内")
  }
  return value
}

function requirePolygon(value: readonly WorldMapPoint[]): WorldMapPoint[] {
  if (value.length < 3) throw new WorldMapStoreError("invalid_polygon", "区域多边形至少需要三个顶点")
  return value.map((point) => ({ x: requireCoordinate(point.x), y: requireCoordinate(point.y) }))
}

function requireOwnedMap(novelId: string, mapId: string, directory?: string | null) {
  const map = getDb(directory)
    .select()
    .from(WorldMapTable)
    .where(and(eq(WorldMapTable.id, mapId), eq(WorldMapTable.novel_id, novelId)))
    .get()
  if (!map) throw new WorldMapStoreError("map_not_found", `世界地图不存在：${mapId}`)
  return map
}

export async function createWorldMap(
  novelId: string,
  input: { title?: string; description?: string; status?: WorldMapStatus },
  directory?: string | null,
): Promise<typeof WorldMapTable.$inferSelect> {
  const db = getDb(directory)
  const novel = await db.select({ id: NovelTable.id }).from(NovelTable).where(eq(NovelTable.id, novelId)).get()
  if (!novel) throw new WorldMapStoreError("novel_not_found", `小说不存在：${novelId}`)
  const status = input.status ?? "draft"
  const existing = await db
    .select({ id: WorldMapTable.id })
    .from(WorldMapTable)
    .where(and(eq(WorldMapTable.novel_id, novelId), eq(WorldMapTable.status, status)))
    .get()
  if (existing) throw new WorldMapStoreError("conflict", `小说已存在 ${status} 状态的世界地图`)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(WorldMapTable)
    .values({ id, novel_id: novelId, title: input.title ?? "", description: input.description ?? "", status, created_at: now, updated_at: now })
    .run()
  return db.select().from(WorldMapTable).where(eq(WorldMapTable.id, id)).get()!
}

export async function getWorldMap(novelId: string, mapId: string, directory?: string | null) {
  return getDb(directory)
    .select()
    .from(WorldMapTable)
    .where(and(eq(WorldMapTable.id, mapId), eq(WorldMapTable.novel_id, novelId)))
    .get()
}

export async function getWorldMapByStatus(novelId: string, status: WorldMapStatus, directory?: string | null) {
  return getDb(directory)
    .select()
    .from(WorldMapTable)
    .where(and(eq(WorldMapTable.novel_id, novelId), eq(WorldMapTable.status, status)))
    .get()
}

export async function getWorldMapAggregate(novelId: string, status: WorldMapStatus, directory?: string | null) {
  const db = getDb(directory)
  const map = await getWorldMapByStatus(novelId, status, directory)
  if (!map) return undefined
  const [features, pins] = await Promise.all([
    db.select().from(WorldMapFeatureTable).where(eq(WorldMapFeatureTable.map_id, map.id)).all(),
    db.select().from(CharacterMapPinTable).where(eq(CharacterMapPinTable.map_id, map.id)).all(),
  ])
  return { map, features, pins }
}

export async function updateWorldMap(
  novelId: string,
  mapId: string,
  input: { title?: string; description?: string },
  directory?: string | null,
): Promise<typeof WorldMapTable.$inferSelect> {
  const map = requireOwnedMap(novelId, mapId, directory)
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (input.title !== undefined) updates.title = input.title
  if (input.description !== undefined) updates.description = input.description
  const db = getDb(directory)
  await db.update(WorldMapTable).set(updates).where(eq(WorldMapTable.id, map.id)).run()
  return db.select().from(WorldMapTable).where(eq(WorldMapTable.id, map.id)).get()!
}

export async function deleteWorldMap(novelId: string, mapId: string, directory?: string | null): Promise<void> {
  const map = requireOwnedMap(novelId, mapId, directory)
  await getDb(directory).delete(WorldMapTable).where(eq(WorldMapTable.id, map.id)).run()
}

export async function promoteWorldMapDraft(novelId: string, mapId: string, directory?: string | null) {
  const db = getDb(directory)
  const draft = requireOwnedMap(novelId, mapId, directory)
  if (draft.status !== "draft") throw new WorldMapStoreError("conflict", "只有地图草稿可以确认为正式地图")
  db.transaction((tx) => {
    const active = tx
      .select({ id: WorldMapTable.id })
      .from(WorldMapTable)
      .where(and(eq(WorldMapTable.novel_id, novelId), eq(WorldMapTable.status, "active")))
      .get()
    if (active) tx.delete(WorldMapTable).where(eq(WorldMapTable.id, active.id)).run()
    tx.update(WorldMapTable)
      .set({ status: "active", updated_at: Date.now() })
      .where(eq(WorldMapTable.id, draft.id))
      .run()
  })
  return db.select().from(WorldMapTable).where(eq(WorldMapTable.id, draft.id)).get()!
}

export type WorldMapDraftFeatureInput = {
  kind: "region" | "place"
  name: string
  description?: string
  color?: string
  worldEntryId?: string | null
  x?: number
  y?: number
  polygon?: readonly WorldMapPoint[]
}

function validateWorldMapDraftFeatures(
  novelId: string,
  features: readonly WorldMapDraftFeatureInput[],
  directory?: string | null,
) {
  if (features.length === 0) throw new WorldMapStoreError("invalid_polygon", "AI 草稿至少需要一个地图要素")
  const db = getDb(directory)
  return features.map((input) => {
    if (!input.name.trim()) throw new WorldMapStoreError("invalid_polygon", "地图要素名称不能为空")
    if (input.worldEntryId) {
      const entry = db
        .select({ id: WorldEntryTable.id })
        .from(WorldEntryTable)
        .where(and(eq(WorldEntryTable.id, input.worldEntryId), eq(WorldEntryTable.novel_id, novelId)))
        .get()
      if (!entry) throw new WorldMapStoreError("parent_not_found", `世界观条目不存在：${input.worldEntryId}`)
    }
    const x = input.kind === "place" ? requireCoordinate(input.x ?? Number.NaN) : null
    const y = input.kind === "place" ? requireCoordinate(input.y ?? Number.NaN) : null
    if (input.kind === "place" && (x === null || y === null)) {
      throw new WorldMapStoreError("invalid_coordinate", "命名地点必须提供 x/y 坐标")
    }
    const polygon = input.kind === "region" ? requirePolygon(input.polygon ?? []) : []
    const now = Date.now()
    return {
      id: crypto.randomUUID(),
      map_id: "",
      novel_id: novelId,
      world_entry_id: input.worldEntryId ?? null,
      kind: input.kind,
      name: input.name,
      description: input.description ?? "",
      color: input.color ?? "#64748b",
      x,
      y,
      polygon_json: polygon,
      created_at: now,
      updated_at: now,
    }
  })
}

export async function replaceWorldMapDraft(
  novelId: string,
  input: { title?: string; description?: string; features: readonly WorldMapDraftFeatureInput[] },
  directory?: string | null,
): Promise<typeof WorldMapTable.$inferSelect> {
  const novel = await getDb(directory)
    .select({ id: NovelTable.id })
    .from(NovelTable)
    .where(eq(NovelTable.id, novelId))
    .get()
  if (!novel) throw new WorldMapStoreError("novel_not_found", `小说不存在：${novelId}`)
  const rows = validateWorldMapDraftFeatures(novelId, input.features, directory)
  const db = getDb(directory)
  const existing = await getWorldMapByStatus(novelId, "draft", directory)
  const map = existing ?? await createWorldMap(novelId, { status: "draft" }, directory)
  const title = input.title ?? (existing?.title || "AI 世界地图")
  const description = input.description ?? existing?.description ?? ""
  db.transaction((tx) => {
    tx.delete(CharacterMapPinTable).where(eq(CharacterMapPinTable.map_id, map.id)).run()
    tx.delete(WorldMapFeatureTable).where(eq(WorldMapFeatureTable.map_id, map.id)).run()
    tx.update(WorldMapTable)
      .set({ title, description, updated_at: Date.now() })
      .where(eq(WorldMapTable.id, map.id))
      .run()
    for (const row of rows) {
      tx.insert(WorldMapFeatureTable).values({ ...row, map_id: map.id }).run()
    }
  })
  return db.select().from(WorldMapTable).where(eq(WorldMapTable.id, map.id)).get()!
}

export async function createWorldMapFeature(
  novelId: string,
  mapId: string,
  input: {
    kind: "region" | "place"
    name: string
    description?: string
    color?: string
    worldEntryId?: string | null
    x?: number
    y?: number
    polygon?: readonly WorldMapPoint[]
  },
  directory?: string | null,
): Promise<typeof WorldMapFeatureTable.$inferSelect> {
  const db = getDb(directory)
  const map = requireOwnedMap(novelId, mapId, directory)
  if (input.worldEntryId) {
    const entry = await db
      .select({ id: WorldEntryTable.id })
      .from(WorldEntryTable)
      .where(and(eq(WorldEntryTable.id, input.worldEntryId), eq(WorldEntryTable.novel_id, novelId)))
      .get()
    if (!entry) throw new WorldMapStoreError("parent_not_found", `世界观条目不存在：${input.worldEntryId}`)
  }
  const x = input.kind === "place" && input.x !== undefined ? requireCoordinate(input.x) : null
  const y = input.kind === "place" && input.y !== undefined ? requireCoordinate(input.y) : null
  const polygon = input.kind === "region" ? requirePolygon(input.polygon ?? []) : []
  if (input.kind === "place" && (x === null || y === null)) {
    throw new WorldMapStoreError("invalid_coordinate", "命名地点必须提供 x/y 坐标")
  }
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(WorldMapFeatureTable)
    .values({
      id,
      map_id: map.id,
      novel_id: novelId,
      world_entry_id: input.worldEntryId ?? null,
      kind: input.kind,
      name: input.name,
      description: input.description ?? "",
      color: input.color ?? "#64748b",
      x,
      y,
      polygon_json: polygon,
      created_at: now,
      updated_at: now,
    })
    .run()
  return db.select().from(WorldMapFeatureTable).where(eq(WorldMapFeatureTable.id, id)).get()!
}

export async function updateWorldMapFeature(
  novelId: string,
  mapId: string,
  featureId: string,
  input: {
    name?: string
    description?: string
    color?: string
    worldEntryId?: string | null
    x?: number
    y?: number
    polygon?: readonly WorldMapPoint[]
  },
  directory?: string | null,
): Promise<typeof WorldMapFeatureTable.$inferSelect> {
  const db = getDb(directory)
  requireOwnedMap(novelId, mapId, directory)
  const feature = await db
    .select()
    .from(WorldMapFeatureTable)
    .where(and(eq(WorldMapFeatureTable.id, featureId), eq(WorldMapFeatureTable.map_id, mapId)))
    .get()
  if (!feature) throw new WorldMapStoreError("feature_not_found", `地图要素不存在：${featureId}`)
  if (input.worldEntryId) {
    const entry = await db
      .select({ id: WorldEntryTable.id })
      .from(WorldEntryTable)
      .where(and(eq(WorldEntryTable.id, input.worldEntryId), eq(WorldEntryTable.novel_id, novelId)))
      .get()
    if (!entry) throw new WorldMapStoreError("parent_not_found", `世界观条目不存在：${input.worldEntryId}`)
  }
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (input.name !== undefined) updates.name = input.name
  if (input.description !== undefined) updates.description = input.description
  if (input.color !== undefined) updates.color = input.color
  if (input.worldEntryId !== undefined) updates.world_entry_id = input.worldEntryId
  if (input.x !== undefined) updates.x = requireCoordinate(input.x)
  if (input.y !== undefined) updates.y = requireCoordinate(input.y)
  if (input.polygon !== undefined) updates.polygon_json = requirePolygon(input.polygon)
  await db.update(WorldMapFeatureTable).set(updates).where(eq(WorldMapFeatureTable.id, feature.id)).run()
  return db.select().from(WorldMapFeatureTable).where(eq(WorldMapFeatureTable.id, feature.id)).get()!
}

export async function deleteWorldMapFeature(novelId: string, mapId: string, featureId: string, directory?: string | null) {
  requireOwnedMap(novelId, mapId, directory)
  await getDb(directory)
    .delete(WorldMapFeatureTable)
    .where(and(eq(WorldMapFeatureTable.id, featureId), eq(WorldMapFeatureTable.map_id, mapId)))
    .run()
}

export async function createCharacterMapPin(
  novelId: string,
  mapId: string,
  input: { characterId: string; featureId?: string | null; x: number; y: number },
  directory?: string | null,
): Promise<typeof CharacterMapPinTable.$inferSelect> {
  const db = getDb(directory)
  const map = requireOwnedMap(novelId, mapId, directory)
  const character = await db
    .select({ id: CharacterTable.id })
    .from(CharacterTable)
    .where(and(eq(CharacterTable.id, input.characterId), eq(CharacterTable.novel_id, novelId)))
    .get()
  if (!character) throw new WorldMapStoreError("parent_not_found", `角色不存在：${input.characterId}`)
  if (input.featureId) {
    const feature = await db
      .select({ id: WorldMapFeatureTable.id })
      .from(WorldMapFeatureTable)
      .where(and(eq(WorldMapFeatureTable.id, input.featureId), eq(WorldMapFeatureTable.map_id, map.id)))
      .get()
    if (!feature) throw new WorldMapStoreError("feature_not_found", `地图要素不存在：${input.featureId}`)
  }
  const duplicate = await db
    .select({ id: CharacterMapPinTable.id })
    .from(CharacterMapPinTable)
    .where(and(eq(CharacterMapPinTable.map_id, map.id), eq(CharacterMapPinTable.character_id, input.characterId)))
    .get()
  if (duplicate) throw new WorldMapStoreError("conflict", "同一角色在同一张地图上只能有一个图钉")
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(CharacterMapPinTable)
    .values({
      id,
      map_id: map.id,
      novel_id: novelId,
      character_id: input.characterId,
      feature_id: input.featureId ?? null,
      x: requireCoordinate(input.x),
      y: requireCoordinate(input.y),
      created_at: now,
      updated_at: now,
    })
    .run()
  return db.select().from(CharacterMapPinTable).where(eq(CharacterMapPinTable.id, id)).get()!
}

export async function updateCharacterMapPin(
  novelId: string,
  mapId: string,
  pinId: string,
  input: { featureId?: string | null; x?: number; y?: number },
  directory?: string | null,
): Promise<typeof CharacterMapPinTable.$inferSelect> {
  const db = getDb(directory)
  const map = requireOwnedMap(novelId, mapId, directory)
  const pin = await db
    .select()
    .from(CharacterMapPinTable)
    .where(and(eq(CharacterMapPinTable.id, pinId), eq(CharacterMapPinTable.map_id, map.id)))
    .get()
  if (!pin) throw new WorldMapStoreError("map_not_found", `角色图钉不存在：${pinId}`)
  if (input.featureId) {
    const feature = await db
      .select({ id: WorldMapFeatureTable.id })
      .from(WorldMapFeatureTable)
      .where(and(eq(WorldMapFeatureTable.id, input.featureId), eq(WorldMapFeatureTable.map_id, map.id)))
      .get()
    if (!feature) throw new WorldMapStoreError("feature_not_found", `地图要素不存在：${input.featureId}`)
  }
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (input.featureId !== undefined) updates.feature_id = input.featureId
  if (input.x !== undefined) updates.x = requireCoordinate(input.x)
  if (input.y !== undefined) updates.y = requireCoordinate(input.y)
  await db.update(CharacterMapPinTable).set(updates).where(eq(CharacterMapPinTable.id, pin.id)).run()
  return db.select().from(CharacterMapPinTable).where(eq(CharacterMapPinTable.id, pin.id)).get()!
}

export async function deleteCharacterMapPin(novelId: string, mapId: string, pinId: string, directory?: string | null) {
  requireOwnedMap(novelId, mapId, directory)
  await getDb(directory)
    .delete(CharacterMapPinTable)
    .where(and(eq(CharacterMapPinTable.id, pinId), eq(CharacterMapPinTable.map_id, mapId)))
    .run()
}

// ─── 设定图片（画廊） ───

export const SETTING_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const SETTING_IMAGE_MAX_PER_OWNER = 20
export const SETTING_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const
export type SettingImageOwnerType = "world_entry" | "character"

const SETTING_IMAGE_EXTENSIONS: Record<(typeof SETTING_IMAGE_MIME_TYPES)[number], string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
}

/** 魔数 sniff：mime 只信 data URL 头不够，解码后对二进制头再做一次校验，防谎报与半截文件。 */
const SETTING_IMAGE_MAGIC: Array<{
  mime: (typeof SETTING_IMAGE_MIME_TYPES)[number]
  test: (bytes: Uint8Array) => boolean
}> = [
  { mime: "image/png", test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/gif", test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  {
    mime: "image/webp",
    test: (b) =>
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50,
  },
]

export type SettingImageStoreErrorCode =
  | "invalid_data_url"
  | "invalid_mime"
  | "too_large"
  | "too_many"
  | "owner_not_found"
  | "image_not_found"
  | "reorder_mismatch"

export class SettingImageStoreError extends Error {
  constructor(
    readonly code: SettingImageStoreErrorCode,
    message: string,
  ) {
    super(message)
  }
}

function imagesDir(novelId: string, directory?: string | null) {
  return join(getDbPath(directory), "..", "images", novelId)
}

function imageExtension(mime: string) {
  // upload 校验保证库内 mime 恒在白名单内，查不到只可能是外部直写数据库
  return SETTING_IMAGE_EXTENSIONS[mime as keyof typeof SETTING_IMAGE_EXTENSIONS]
}

function imageFilePath(image: typeof SettingImageTable.$inferSelect, directory?: string | null) {
  return join(imagesDir(image.novel_id, directory), `${image.id}.${imageExtension(image.mime)}`)
}

function decodeDataUrl(dataUrl: string) {
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl.trim().replace(/\s+/g, ""))
  if (!match) throw new SettingImageStoreError("invalid_data_url", "图片 data URL 格式不合法")
  const mime = match[1]
  if (!SETTING_IMAGE_MIME_TYPES.includes(mime as (typeof SETTING_IMAGE_MIME_TYPES)[number])) {
    throw new SettingImageStoreError("invalid_mime", `不支持的图片类型：${mime}`)
  }
  const buffer = Buffer.from(match[2], "base64")
  if (buffer.length === 0) throw new SettingImageStoreError("invalid_data_url", "图片内容解码后为空")
  if (buffer.length > SETTING_IMAGE_MAX_BYTES) {
    throw new SettingImageStoreError("too_large", `图片解码后 ${buffer.length} 字节，超过上限 ${SETTING_IMAGE_MAX_BYTES}`)
  }
  // Buffer.from 对非法 base64 静默丢弃字符而不是报错，解码有效性靠魔数兜底
  const magic = SETTING_IMAGE_MAGIC.find((entry) => entry.test(buffer))
  if (!magic || magic.mime !== mime) {
    throw new SettingImageStoreError("invalid_mime", "图片内容与声明的 MIME 不符")
  }
  return { mime, buffer }
}

async function requireOwner(
  novelId: string,
  ownerType: SettingImageOwnerType,
  ownerId: string,
  db: Db,
) {
  const table = ownerType === "world_entry" ? WorldEntryTable : CharacterTable
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, ownerId), eq(table.novel_id, novelId)))
    .limit(1)
    .all()
  if (!row) throw new SettingImageStoreError("owner_not_found", `图片归属实体不存在：${ownerType} ${ownerId}`)
}

async function requireImage(novelId: string, imageId: string, directory?: string | null) {
  const [image] = await getDb(directory)
    .select()
    .from(SettingImageTable)
    .where(and(eq(SettingImageTable.id, imageId), eq(SettingImageTable.novel_id, novelId)))
    .limit(1)
    .all()
  if (!image) throw new SettingImageStoreError("image_not_found", `图片不存在：${imageId}`)
  return image
}

export type SettingImage = typeof SettingImageTable.$inferSelect

export async function uploadSettingImage(
  novelId: string,
  input: { ownerType: SettingImageOwnerType; ownerId: string; filename?: string; dataUrl: string },
  directory?: string | null,
): Promise<SettingImage> {
  const db = getDb(directory)
  await requireOwner(novelId, input.ownerType, input.ownerId, db)
  const { mime, buffer } = decodeDataUrl(input.dataUrl)
  const existing = await db
    .select({ id: SettingImageTable.id, sort_order: SettingImageTable.sort_order })
    .from(SettingImageTable)
    .where(
      and(
        eq(SettingImageTable.novel_id, novelId),
        eq(SettingImageTable.owner_type, input.ownerType),
        eq(SettingImageTable.owner_id, input.ownerId),
      ),
    )
    .all()
  if (existing.length >= SETTING_IMAGE_MAX_PER_OWNER) {
    throw new SettingImageStoreError("too_many", `每个归属实体最多 ${SETTING_IMAGE_MAX_PER_OWNER} 张图片`)
  }
  const lastOrder = Math.max(-1, ...existing.map((row) => row.sort_order))
  const id = crypto.randomUUID()
  const dir = imagesDir(novelId, directory)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.${SETTING_IMAGE_EXTENSIONS[mime]}`), buffer)
  await db
    .insert(SettingImageTable)
    .values({
      id,
      novel_id: novelId,
      owner_type: input.ownerType,
      owner_id: input.ownerId,
      filename: input.filename ?? "",
      mime,
      bytes: buffer.length,
      source: "user",
      sort_order: lastOrder + 1,
      note: "",
      created_at: Date.now(),
    })
    .run()
  return db.select().from(SettingImageTable).where(eq(SettingImageTable.id, id)).get()!
}

export async function listSettingImages(
  novelId: string,
  ownerType: SettingImageOwnerType,
  ownerId: string,
  directory?: string | null,
): Promise<SettingImage[]> {
  const db = getDb(directory)
  await requireOwner(novelId, ownerType, ownerId, db)
  return db
    .select()
    .from(SettingImageTable)
    .where(
      and(
        eq(SettingImageTable.novel_id, novelId),
        eq(SettingImageTable.owner_type, ownerType),
        eq(SettingImageTable.owner_id, ownerId),
      ),
    )
    .orderBy(asc(SettingImageTable.sort_order), asc(SettingImageTable.created_at))
    .all()
}

export async function readSettingImage(
  novelId: string,
  imageId: string,
  directory?: string | null,
): Promise<{ dataUrl: string }> {
  const image = await requireImage(novelId, imageId, directory)
  const filePath = imageFilePath(image, directory)
  if (!existsSync(filePath)) throw new SettingImageStoreError("image_not_found", "图片文件已丢失")
  const buffer = readFileSync(filePath)
  return { dataUrl: `data:${image.mime};base64,${buffer.toString("base64")}` }
}

export async function updateSettingImageNote(
  novelId: string,
  imageId: string,
  note: string,
  directory?: string | null,
): Promise<SettingImage> {
  const image = await requireImage(novelId, imageId, directory)
  const db = getDb(directory)
  await db.update(SettingImageTable).set({ note }).where(eq(SettingImageTable.id, image.id)).run()
  return db.select().from(SettingImageTable).where(eq(SettingImageTable.id, image.id)).get()!
}

export async function deleteSettingImage(novelId: string, imageId: string, directory?: string | null): Promise<void> {
  const image = await requireImage(novelId, imageId, directory)
  const filePath = imageFilePath(image, directory)
  if (existsSync(filePath)) unlinkSync(filePath)
  await getDb(directory).delete(SettingImageTable).where(eq(SettingImageTable.id, image.id)).run()
}

export async function reorderSettingImages(
  novelId: string,
  ownerType: SettingImageOwnerType,
  ownerId: string,
  orderedIds: readonly string[],
  directory?: string | null,
): Promise<void> {
  const db = getDb(directory)
  await requireOwner(novelId, ownerType, ownerId, db)
  const current = await db
    .select({ id: SettingImageTable.id })
    .from(SettingImageTable)
    .where(
      and(
        eq(SettingImageTable.novel_id, novelId),
        eq(SettingImageTable.owner_type, ownerType),
        eq(SettingImageTable.owner_id, ownerId),
      ),
    )
    .all()
  const currentIds = current.map((row) => row.id).sort()
  const incoming = [...orderedIds].sort()
  if (orderedIds.length !== currentIds.length || incoming.some((id, i) => id !== currentIds[i])) {
    throw new SettingImageStoreError("reorder_mismatch", "重排列表与当前图片集不一致")
  }
  // 多条 sort_order 更新是单次多步写：经统一事务入口整体提交，语句同步执行（bun:sqlite 语句 .run() 同步落库）
  withTransaction(db, (tx) => {
    for (const [index, id] of orderedIds.entries()) {
      tx.update(SettingImageTable).set({ sort_order: index }).where(eq(SettingImageTable.id, id)).run()
    }
  })
}

/** owner（条目/角色）删除时的级联清理：先删文件再删行，文件缺失视为成功。 */
export async function deleteSettingImagesForOwner(
  ownerType: SettingImageOwnerType,
  ownerId: string,
  directory?: string | null,
): Promise<void> {
  const db = getDb(directory)
  const rows = await db
    .select()
    .from(SettingImageTable)
    .where(and(eq(SettingImageTable.owner_type, ownerType), eq(SettingImageTable.owner_id, ownerId)))
    .all()
  for (const image of rows) {
    const filePath = imageFilePath(image, directory)
    if (existsSync(filePath)) unlinkSync(filePath)
  }
  if (rows.length > 0) {
    await db
      .delete(SettingImageTable)
      .where(and(eq(SettingImageTable.owner_type, ownerType), eq(SettingImageTable.owner_id, ownerId)))
      .run()
  }
}

// ─── 章节评审（审批详情） ───

export type ChapterReviewDimension = {
  dimension: string
  status: "PASS" | "WARN" | "FAIL"
  detail: string
  evidence?: string
}

/**
 * 写入一条章节评审记录。round 自动推导：内容在上次评审之后发生过变更
 * （chapter.updated_at > 最近评审 created_at）则开启新一轮，否则并入当前轮。
 */
export async function createChapterReview(
  chapterId: string,
  input: {
    source: "deterministic" | "auditor" | "human"
    overall: "PASS" | "WARN" | "FAIL"
    dimensions?: ChapterReviewDimension[]
    summary?: string
    sessionId?: string
  },
  directory?: string | null,
): Promise<typeof ChapterReviewTable.$inferSelect> {
  const db = getDb(directory)
  const [chapter] = await db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).all()
  if (!chapter) throw new Error(`未找到章节 ${chapterId}`)
  const latest = await db
    .select()
    .from(ChapterReviewTable)
    .where(eq(ChapterReviewTable.chapter_id, chapterId))
    .orderBy(desc(ChapterReviewTable.created_at))
    .limit(1)
    .get()
  const round = !latest ? 1 : chapter.updated_at > latest.created_at ? latest.round + 1 : latest.round
  const dimensions = input.dimensions ?? []
  const id = crypto.randomUUID()
  await db
    .insert(ChapterReviewTable)
    .values({
      id,
      chapter_id: chapterId,
      round,
      source: input.source,
      overall: input.overall,
      pass_count: dimensions.filter((d) => d.status === "PASS").length,
      warn_count: dimensions.filter((d) => d.status === "WARN").length,
      fail_count: dimensions.filter((d) => d.status === "FAIL").length,
      dimensions: JSON.stringify(dimensions),
      summary: input.summary ?? "",
      session_id: input.sessionId ?? null,
    })
    .run()
  return db.select().from(ChapterReviewTable).where(eq(ChapterReviewTable.id, id)).get()!
}

export async function listChapterReviews(
  chapterId: string,
  directory?: string | null,
): Promise<(typeof ChapterReviewTable.$inferSelect)[]> {
  const db = getDb(directory)
  return db
    .select()
    .from(ChapterReviewTable)
    .where(eq(ChapterReviewTable.chapter_id, chapterId))
    .orderBy(desc(ChapterReviewTable.created_at))
    .all()
}


// ─── B/C 阶段 CRUD ───

export async function createStoryArc(
  novelId: string,
  input: {
    arcType: string
    title: string
    summary?: string
    status?: string
    targetCharacterId?: string | null
    plannedStartChapter?: number | null
    plannedEndChapter?: number | null
  },
  directory?: string | null,
): Promise<typeof StoryArcTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(StoryArcTable)
    .values({
      id,
      novel_id: novelId,
      arc_type: input.arcType,
      title: input.title,
      summary: input.summary ?? "",
      status: input.status ?? "planned",
      target_character_id: input.targetCharacterId ?? null,
      planned_start_chapter: input.plannedStartChapter ?? null,
      planned_end_chapter: input.plannedEndChapter ?? null,
      created_at: now,
      updated_at: now,
    })
    .run()
  return db.select().from(StoryArcTable).where(eq(StoryArcTable.id, id)).get()!
}

export async function updateStoryArc(
  arcId: string,
  fields: {
    title?: string
    summary?: string
    status?: string
    arcType?: string
    targetCharacterId?: string | null
    plannedStartChapter?: number | null
    plannedEndChapter?: number | null
    actualStartChapter?: number | null
    actualEndChapter?: number | null
  },
  directory?: string | null,
): Promise<typeof StoryArcTable.$inferSelect | null> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (fields.title !== undefined) updates.title = fields.title
  if (fields.summary !== undefined) updates.summary = fields.summary
  if (fields.status !== undefined) updates.status = fields.status
  if (fields.arcType !== undefined) updates.arc_type = fields.arcType
  if (fields.targetCharacterId !== undefined) updates.target_character_id = fields.targetCharacterId
  if (fields.plannedStartChapter !== undefined) updates.planned_start_chapter = fields.plannedStartChapter
  if (fields.plannedEndChapter !== undefined) updates.planned_end_chapter = fields.plannedEndChapter
  if (fields.actualStartChapter !== undefined) updates.actual_start_chapter = fields.actualStartChapter
  if (fields.actualEndChapter !== undefined) updates.actual_end_chapter = fields.actualEndChapter
  await db.update(StoryArcTable).set(updates).where(eq(StoryArcTable.id, arcId)).run()
  return db.select().from(StoryArcTable).where(eq(StoryArcTable.id, arcId)).get() ?? null
}

export async function deleteStoryArc(arcId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(ArcBeatTable).where(eq(ArcBeatTable.arc_id, arcId)).run()
  await db.delete(StoryArcTable).where(eq(StoryArcTable.id, arcId)).run()
}

export async function listStoryArcs(
  novelId: string,
  directory?: string | null,
): Promise<(typeof StoryArcTable.$inferSelect)[]> {
  const db = getDb(directory)
  return db
    .select()
    .from(StoryArcTable)
    .where(eq(StoryArcTable.novel_id, novelId))
    .orderBy(asc(StoryArcTable.created_at))
    .all()
}

export async function createArcBeat(
  arcId: string,
  input: {
    chapterId?: string | null
    chapterOrder?: number | null
    label: string
    kind?: string
    summary?: string
    status?: string
    novelId?: string
  },
  directory?: string | null,
): Promise<typeof ArcBeatTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  const arc = await db.select().from(StoryArcTable).where(eq(StoryArcTable.id, arcId)).get()
  if (!arc) throw new Error(`Story arc not found: ${arcId}`)
  await db
    .insert(ArcBeatTable)
    .values({
      id,
      novel_id: input.novelId ?? arc.novel_id,
      arc_id: arcId,
      chapter_id: input.chapterId ?? null,
      chapter_order: input.chapterOrder ?? null,
      label: input.label,
      kind: input.kind ?? "note",
      summary: input.summary ?? "",
      status: input.status ?? "planned",
      created_at: now,
      updated_at: now,
    })
    .run()
  return db.select().from(ArcBeatTable).where(eq(ArcBeatTable.id, id)).get()!
}

export async function updateArcBeat(
  beatId: string,
  fields: {
    label?: string
    kind?: string
    summary?: string
    status?: string
    chapterId?: string | null
    chapterOrder?: number | null
  },
  directory?: string | null,
): Promise<typeof ArcBeatTable.$inferSelect | null> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (fields.label !== undefined) updates.label = fields.label
  if (fields.kind !== undefined) updates.kind = fields.kind
  if (fields.summary !== undefined) updates.summary = fields.summary
  if (fields.status !== undefined) updates.status = fields.status
  if (fields.chapterId !== undefined) updates.chapter_id = fields.chapterId
  if (fields.chapterOrder !== undefined) updates.chapter_order = fields.chapterOrder
  await db.update(ArcBeatTable).set(updates).where(eq(ArcBeatTable.id, beatId)).run()
  return db.select().from(ArcBeatTable).where(eq(ArcBeatTable.id, beatId)).get() ?? null
}

export async function deleteArcBeat(beatId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(ArcBeatTable).where(eq(ArcBeatTable.id, beatId)).run()
}

export async function listArcBeats(
  arcId: string,
  directory?: string | null,
): Promise<(typeof ArcBeatTable.$inferSelect)[]> {
  const db = getDb(directory)
  return db
    .select()
    .from(ArcBeatTable)
    .where(eq(ArcBeatTable.arc_id, arcId))
    .orderBy(asc(ArcBeatTable.chapter_order), asc(ArcBeatTable.created_at))
    .all()
}

export async function createVolumeReview(
  volumeId: string,
  input: {
    novelId?: string
    overall?: string
    score?: number | null
    strengths?: string[]
    weaknesses?: string[]
    structure?: Record<string, unknown>
    characterArcs?: Array<Record<string, unknown>>
    openThreads?: string[]
    recommendations?: string[]
  },
  directory?: string | null,
): Promise<typeof VolumeReviewTable.$inferSelect> {
  const db = getDb(directory)
  const volume = await db.select().from(VolumeTable).where(eq(VolumeTable.id, volumeId)).get()
  if (!volume) throw new Error(`Volume not found: ${volumeId}`)
  const latest = await db
    .select()
    .from(VolumeReviewTable)
    .where(eq(VolumeReviewTable.volume_id, volumeId))
    .orderBy(desc(VolumeReviewTable.round))
    .limit(1)
    .get()
  const round = latest ? latest.round + 1 : 1
  const id = crypto.randomUUID()
  await db
    .insert(VolumeReviewTable)
    .values({
      id,
      novel_id: input.novelId ?? volume.novel_id,
      volume_id: volumeId,
      round,
      overall: input.overall ?? "",
      score: input.score ?? null,
      strengths_json: JSON.stringify(input.strengths ?? []),
      weaknesses_json: JSON.stringify(input.weaknesses ?? []),
      structure_json: JSON.stringify(input.structure ?? {}),
      character_arcs_json: JSON.stringify(input.characterArcs ?? []),
      open_threads_json: JSON.stringify(input.openThreads ?? []),
      recommendations_json: JSON.stringify(input.recommendations ?? []),
      created_at: Date.now(),
    })
    .run()
  return db.select().from(VolumeReviewTable).where(eq(VolumeReviewTable.id, id)).get()!
}

export async function listVolumeReviews(
  volumeId: string,
  directory?: string | null,
): Promise<(typeof VolumeReviewTable.$inferSelect)[]> {
  const db = getDb(directory)
  return db
    .select()
    .from(VolumeReviewTable)
    .where(eq(VolumeReviewTable.volume_id, volumeId))
    .orderBy(desc(VolumeReviewTable.round))
    .all()
}

export async function createEditorialReport(
  novelId: string,
  input: {
    scopeType?: string
    scopeId?: string | null
    summary?: string
    risks?: Array<Record<string, unknown>>
    recommendations?: string[]
  },
  directory?: string | null,
): Promise<typeof EditorialReportTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  await db
    .insert(EditorialReportTable)
    .values({
      id,
      novel_id: novelId,
      scope_type: input.scopeType ?? "book",
      scope_id: input.scopeId ?? null,
      summary: input.summary ?? "",
      risks_json: JSON.stringify(input.risks ?? []),
      recommendations_json: JSON.stringify(input.recommendations ?? []),
      created_at: Date.now(),
    })
    .run()
  return db.select().from(EditorialReportTable).where(eq(EditorialReportTable.id, id)).get()!
}

export async function listEditorialReports(
  novelId: string,
  directory?: string | null,
): Promise<(typeof EditorialReportTable.$inferSelect)[]> {
  const db = getDb(directory)
  return db
    .select()
    .from(EditorialReportTable)
    .where(eq(EditorialReportTable.novel_id, novelId))
    .orderBy(desc(EditorialReportTable.created_at))
    .all()
}

export async function createAnnotation(
  input: {
    novelId: string
    targetType: string
    targetId: string
    field: string
    parentId?: string | null
    source?: string
    anchorType?: string
    paragraphIndex?: number | null
    startOffset?: number | null
    endOffset?: number | null
    endParagraphIndex?: number | null
    quote?: string
    comment?: string
    suggestedReplacement?: string | null
    authorSessionId?: string | null
  },
  directory?: string | null,
): Promise<typeof AnnotationTable.$inferSelect> {
  const db = getDb(directory)
  const id = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(AnnotationTable)
    .values({
      id,
      novel_id: input.novelId,
      parent_id: input.parentId ?? null,
      target_type: input.targetType,
      target_id: input.targetId,
      field: input.field,
      source: input.source ?? "user",
      anchor_type: input.anchorType ?? "paragraph",
      paragraph_index: input.paragraphIndex ?? null,
      start_offset: input.startOffset ?? null,
      end_offset: input.endOffset ?? null,
      end_paragraph_index: input.endParagraphIndex ?? null,
      quote: input.quote ?? "",
      comment: input.comment ?? "",
      suggested_replacement: input.suggestedReplacement ?? null,
      status: "open",
      author_session_id: input.authorSessionId ?? null,
      created_at: now,
      updated_at: now,
    })
    .run()
  return db.select().from(AnnotationTable).where(eq(AnnotationTable.id, id)).get()!
}

export async function getAnnotation(
  annotationId: string,
  directory?: string | null,
): Promise<typeof AnnotationTable.$inferSelect | undefined> {
  const db = getDb(directory)
  return db.select().from(AnnotationTable).where(eq(AnnotationTable.id, annotationId)).get()
}

export async function updateAnnotation(
  annotationId: string,
  fields: {
    comment?: string
    status?: string
    suggestedReplacement?: string | null
    quote?: string
    executionRoundId?: string | null
  },
  directory?: string | null,
): Promise<typeof AnnotationTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = { updated_at: Date.now() }
  if (fields.comment !== undefined) updates.comment = fields.comment
  if (fields.status !== undefined) updates.status = fields.status
  if (fields.suggestedReplacement !== undefined) updates.suggested_replacement = fields.suggestedReplacement
  if (fields.quote !== undefined) updates.quote = fields.quote
  if (fields.executionRoundId !== undefined) updates.execution_round_id = fields.executionRoundId
  await db.update(AnnotationTable).set(updates).where(eq(AnnotationTable.id, annotationId)).run()
  return db.select().from(AnnotationTable).where(eq(AnnotationTable.id, annotationId)).get()!
}

export async function deleteAnnotation(annotationId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.delete(AnnotationTable).where(eq(AnnotationTable.id, annotationId)).run()
}

export async function listAnnotations(
  target: { targetType: string; targetId: string },
  directory?: string | null,
  filter?: { status?: string },
): Promise<(typeof AnnotationTable.$inferSelect)[]> {
  const db = getDb(directory)
  const conditions = [eq(AnnotationTable.target_type, target.targetType), eq(AnnotationTable.target_id, target.targetId)]
  if (filter?.status) conditions.push(eq(AnnotationTable.status, filter.status))
  return db
    .select()
    .from(AnnotationTable)
    .where(and(...conditions))
    .orderBy(asc(AnnotationTable.paragraph_index), desc(AnnotationTable.created_at))
    .all()
}

export async function createAnnotationRound(
  input: {
    novelId: string
    targetType: string
    targetId: string
    promptSnapshot: string
    status?: string
    annotationsSnapshot: string
    resultSummary?: string
  },
  directory?: string | null,
): Promise<typeof AnnotationRoundTable.$inferSelect> {
  const db = getDb(directory)
  const id = `ar_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  await db
    .insert(AnnotationRoundTable)
    .values({
      id,
      novel_id: input.novelId,
      target_type: input.targetType,
      target_id: input.targetId,
      prompt_snapshot: input.promptSnapshot,
      status: input.status ?? "running",
      annotations_snapshot: input.annotationsSnapshot,
      result_summary: input.resultSummary ?? "",
      created_at: Date.now(),
    })
    .run()
  return db.select().from(AnnotationRoundTable).where(eq(AnnotationRoundTable.id, id)).get()!
}

export async function getAnnotationRound(
  roundId: string,
  directory?: string | null,
): Promise<typeof AnnotationRoundTable.$inferSelect | undefined> {
  const db = getDb(directory)
  return db.select().from(AnnotationRoundTable).where(eq(AnnotationRoundTable.id, roundId)).get()
}

export async function listAnnotationRounds(
  target: { targetType: string; targetId: string },
  directory?: string | null,
): Promise<(typeof AnnotationRoundTable.$inferSelect)[]> {
  const db = getDb(directory)
  return db
    .select()
    .from(AnnotationRoundTable)
    .where(and(eq(AnnotationRoundTable.target_type, target.targetType), eq(AnnotationRoundTable.target_id, target.targetId)))
    .orderBy(desc(AnnotationRoundTable.created_at))
    .all()
}

export async function updateAnnotationRound(
  roundId: string,
  input: {
    status?: string
    resultSummary?: string
    resultRefId?: string | null
    promptSnapshot?: string
  },
  directory?: string | null,
): Promise<typeof AnnotationRoundTable.$inferSelect> {
  const db = getDb(directory)
  const updates: Record<string, unknown> = {}
  if (input.status !== undefined) updates.status = input.status
  if (input.resultSummary !== undefined) updates.result_summary = input.resultSummary
  if (input.resultRefId !== undefined) updates.result_ref_id = input.resultRefId
  if (input.promptSnapshot !== undefined) updates.prompt_snapshot = input.promptSnapshot
  await db.update(AnnotationRoundTable).set(updates).where(eq(AnnotationRoundTable.id, roundId)).run()
  return db.select().from(AnnotationRoundTable).where(eq(AnnotationRoundTable.id, roundId)).get()!
}

export async function getOutlineCanvasLayout(
  novelId: string,
  directory?: string | null,
): Promise<typeof OutlineCanvasLayoutTable.$inferSelect | undefined> {
  const db = getDb(directory)
  return db.select().from(OutlineCanvasLayoutTable).where(eq(OutlineCanvasLayoutTable.novel_id, novelId)).get()
}

export async function upsertOutlineCanvasLayout(
  novelId: string,
  layout: Record<string, unknown>,
  directory?: string | null,
): Promise<typeof OutlineCanvasLayoutTable.$inferSelect> {
  const db = getDb(directory)
  const existing = await db
    .select()
    .from(OutlineCanvasLayoutTable)
    .where(eq(OutlineCanvasLayoutTable.novel_id, novelId))
    .get()
  if (!existing) {
    await db
      .insert(OutlineCanvasLayoutTable)
      .values({ novel_id: novelId, layout_json: layout, updated_at: Date.now() })
      .run()
  } else {
    await db
      .update(OutlineCanvasLayoutTable)
      .set({ layout_json: layout, updated_at: Date.now() })
      .where(eq(OutlineCanvasLayoutTable.novel_id, novelId))
      .run()
  }
  return db.select().from(OutlineCanvasLayoutTable).where(eq(OutlineCanvasLayoutTable.novel_id, novelId)).get()!
}

export async function listStructureForEditor(
  novelId: string,
  directory?: string | null,
): Promise<{
  volumes: (typeof VolumeTable.$inferSelect)[]
  chapters: (typeof ChapterTable.$inferSelect)[]
  arcs: (typeof StoryArcTable.$inferSelect)[]
  beats: (typeof ArcBeatTable.$inferSelect)[]
  threads: (typeof PlotThreadTable.$inferSelect)[]
  foreshadowing: (typeof ForeshadowingTable.$inferSelect)[]
  characters: (typeof CharacterTable.$inferSelect)[]
}> {
  const db = getDb(directory)
  const [volumes, chapters, arcs, beats, threads, foreshadowing, characters] = await Promise.all([
    db.select().from(VolumeTable).where(eq(VolumeTable.novel_id, novelId)).orderBy(asc(VolumeTable.order)).all(),
    db
      .select()
      .from(ChapterTable)
      .where(eq(ChapterTable.novel_id, novelId))
      .orderBy(asc(ChapterTable.order))
      .all(),
    db.select().from(StoryArcTable).where(eq(StoryArcTable.novel_id, novelId)).orderBy(asc(StoryArcTable.created_at)).all(),
    db
      .select()
      .from(ArcBeatTable)
      .where(eq(ArcBeatTable.novel_id, novelId))
      .orderBy(asc(ArcBeatTable.chapter_order), asc(ArcBeatTable.created_at))
      .all(),
    db.select().from(PlotThreadTable).where(eq(PlotThreadTable.novel_id, novelId)).all(),
    db.select().from(ForeshadowingTable).where(eq(ForeshadowingTable.novel_id, novelId)).all(),
    db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelId)).all(),
  ])
  return { volumes, chapters, arcs, beats, threads, foreshadowing, characters }
}

export const ManualEditSyncQueueTable = sqliteTable(
  "manual_edit_sync_queue",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    entity: text().notNull(),
    entity_id: text(),
    field: text()
      .notNull()
      .default(""),
    category: text()
      .notNull()
      .default("creative_fact"),
    status: text().notNull().default("pending"),
    source_fingerprint: text(),
    failure_reason: text(),
    source: text()
      .notNull()
      .default("manual"),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("manual_edit_sync_queue_novel_status_idx").on(table.novel_id, table.status),
    index("manual_edit_sync_queue_source_idx").on(table.novel_id, table.source),
    index("manual_edit_sync_queue_fingerprint_idx").on(table.novel_id, table.entity, table.entity_id, table.source_fingerprint),
  ],
)

/** 升级运行（upgrade-reliability）：升级的唯一事实源，取代 upgrade_state 闸门。 */
export const UpgradeRunTable = sqliteTable(
  "upgrade_run",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    status: text()
      .notNull()
      .default("active"),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
    activated_at: integer(),
    paused_at: integer(),
  },
  (table) => [index("upgrade_run_novel_status_idx").on(table.novel_id, table.status)],
)

/** 升级运行章节状态机（upgrade-reliability）：每章的显式状态跟踪。 */
export const UpgradeRunChapterTable = sqliteTable(
  "upgrade_run_chapter",
  {
    id: text().primaryKey(),
    run_id: text().notNull(),
    chapter_id: text().notNull(),
    status: text()
      .notNull()
      .default("pending"),
    attempts: integer()
      .notNull()
      .default(0),
    started_at: integer(),
    completed_at: integer(),
    resume_at: integer(),
    failure_class: text(),
    failure_message: text(),
    failure_action: text(),
    failure_detail: text(),
    queue_entry_id: text(),
  },
  (table) => [
    index("upgrade_run_chapter_run_idx").on(table.run_id, table.status),
    index("upgrade_run_chapter_chapter_idx").on(table.chapter_id),
  ],
)

/** 升级消费闸门状态（derived-data-upgrade）：open 正常消费 upgrade 任务，paused 暂停。 */
export const UpgradeStateTable = sqliteTable("upgrade_state", {
  novel_id: text()
    .notNull()
    .primaryKey(),
  gate: text()
    .notNull()
    .default("open"),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

export const StorySpineEntryTable = sqliteTable(
  "story_spine_entries",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    chapter_id: text(),
    chapter_order: integer(),
    content: text().notNull(),
    kind: text()
      .notNull()
      .default("chapter"),
    source_fingerprint: text(),
    status: text()
      .notNull()
      .default("pending"),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("story_spine_entries_novel_idx").on(table.novel_id),
    index("story_spine_entries_chapter_idx").on(table.novel_id, table.chapter_id),
  ],
)

/** 写作批量任务（agent-background-job-recovery）：一本书同时至多一个批量写作任务的持久化进度指针。 */
export const WritingBatchTable = sqliteTable("writing_batch", {
  novel_id: text().primaryKey(),
  session_id: text().notNull(),
  start_chapter: integer().notNull(),
  total: integer().notNull(),
  last_completed_chapter: integer(),
  status: text().notNull().default("running"),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

// ─── 写作批量任务 ───

export type WritingBatch = typeof WritingBatchTable.$inferSelect

/** 已完成章数（派生自单调完成指针；中断判定在 server 层按会话活跃性派生，不落库）。 */
export function writingBatchCompleted(batch: WritingBatch): number {
  if (batch.last_completed_chapter === null) return 0
  return Math.min(batch.last_completed_chapter - batch.start_chapter + 1, batch.total)
}

export async function getWritingBatch(
  novelId: string,
  directory?: string | null,
): Promise<WritingBatch | undefined> {
  return getDb(directory).select().from(WritingBatchTable).where(eq(WritingBatchTable.novel_id, novelId)).get()
}

/** 开启批量写作（组合形态）：同书新批量整体替换旧记录（含 completed/cancelled 终态）。 */
export function beginWritingBatchTx(
  tx: Tx,
  input: { novelId: string; sessionId: string; startChapter: number; total: number },
): void {
  const now = Date.now()
  tx.insert(WritingBatchTable)
    .values({
      novel_id: input.novelId,
      session_id: input.sessionId,
      start_chapter: input.startChapter,
      total: input.total,
      status: "running",
      created_at: now,
      updated_at: now,
    })
    .onConflictDoUpdate({
      target: WritingBatchTable.novel_id,
      set: {
        session_id: input.sessionId,
        start_chapter: input.startChapter,
        total: input.total,
        last_completed_chapter: null,
        status: "running",
        updated_at: now,
      },
    })
    .run()
}

/** 开启批量写作（自包形态）。 */
export async function beginWritingBatch(
  input: { novelId: string; sessionId: string; startChapter: number; total: number },
  directory?: string | null,
): Promise<void> {
  withTransaction(getDb(directory), (tx) => beginWritingBatchTx(tx, input))
}

/** 章节完成推进（组合形态）：单调 max 更新完成指针，末章到达即转 completed。 */
export function advanceWritingBatchTx(tx: Tx, novelId: string, chapterNumber: number): void {
  const batch = tx.select().from(WritingBatchTable).where(eq(WritingBatchTable.novel_id, novelId)).get()
  // 单章写作同样走 advance_chapter：无 running 批量时静默跳过
  if (!batch || batch.status !== "running") return
  // 批量区间外的章节完成不推进指针（如批量进行中另起单章写区间外章节）
  if (chapterNumber < batch.start_chapter || chapterNumber > batch.start_chapter + batch.total - 1) return
  const last = Math.max(batch.last_completed_chapter ?? batch.start_chapter - 1, chapterNumber)
  tx.update(WritingBatchTable)
    .set({
      last_completed_chapter: last,
      status: last >= batch.start_chapter + batch.total - 1 ? "completed" : "running",
      updated_at: Date.now(),
    })
    .where(eq(WritingBatchTable.novel_id, novelId))
    .run()
}

/** 章节完成推进（自包形态）。 */
export async function advanceWritingBatch(
  novelId: string,
  chapterNumber: number,
  directory?: string | null,
): Promise<void> {
  withTransaction(getDb(directory), (tx) => advanceWritingBatchTx(tx, novelId, chapterNumber))
}

/** 放弃批量（组合形态）：仅 running 可取消，终态不可逆。 */
export function cancelWritingBatchTx(tx: Tx, novelId: string): void {
  tx.update(WritingBatchTable)
    .set({ status: "cancelled", updated_at: Date.now() })
    .where(and(eq(WritingBatchTable.novel_id, novelId), eq(WritingBatchTable.status, "running")))
    .run()
}

/** 放弃批量（自包形态）。 */
export async function cancelWritingBatch(novelId: string, directory?: string | null): Promise<void> {
  withTransaction(getDb(directory), (tx) => cancelWritingBatchTx(tx, novelId))
}

/** 书级待审聚合（import-quality-visibility）：同库两源 pending 按书合并，书架角标一次取全。 */
export function aggregatePendingSummary(
  directory?: string | null,
): Array<{ novelId: string; inboxPending: number; cleanupPending: number; total: number }> {
  const db = getDb(directory)
  const inbox = db
    .select({ novel_id: PendingSettingTable.novel_id, n: sql<number>`count(*)` })
    .from(PendingSettingTable)
    .where(eq(PendingSettingTable.status, "pending"))
    .groupBy(PendingSettingTable.novel_id)
    .all()
  const cleanup = db
    .select({ novel_id: ChapterCleanupProposalTable.novel_id, n: sql<number>`count(*)` })
    .from(ChapterCleanupProposalTable)
    .where(eq(ChapterCleanupProposalTable.status, "pending"))
    .groupBy(ChapterCleanupProposalTable.novel_id)
    .all()
  const merged = new Map<string, { novelId: string; inboxPending: number; cleanupPending: number }>()
  for (const row of inbox) {
    merged.set(row.novel_id, { novelId: row.novel_id, inboxPending: Number(row.n), cleanupPending: 0 })
  }
  for (const row of cleanup) {
    const existing = merged.get(row.novel_id) ?? { novelId: row.novel_id, inboxPending: 0, cleanupPending: 0 }
    existing.cleanupPending = Number(row.n)
    merged.set(row.novel_id, existing)
  }
  return [...merged.values()].map((item) => ({ ...item, total: item.inboxPending + item.cleanupPending }))
}

/** 章节清理修订提案（chapter-cleanup-review）：导入整理纠错建议的可审批落库实体。 */
export const ChapterCleanupProposalTable = sqliteTable(
  "chapter_cleanup_proposals",
  {
    id: text().primaryKey(),
    novel_id: text().notNull(),
    chapter_id: text().notNull(),
    /** typo_replace | noise_remove | duplicate_remove | format_clean */
    kind: text().notNull(),
    paragraph_index: integer().notNull(),
    start_offset: integer().notNull(),
    end_offset: integer().notNull(),
    quote: text().notNull(),
    replacement: text().notNull().default(""),
    reason: text().notNull().default(""),
    confidence: real().notNull().default(1),
    /** pending | applied | rejected | failed | reverted */
    status: text().notNull().default("pending"),
    fail_reason: text(),
    applied_from_version_id: text(),
    applied_to_version_id: text(),
    source_run_id: text(),
    created_at: integer()
      .notNull()
      .$default(() => Date.now()),
    updated_at: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("chapter_cleanup_proposals_novel_status_idx").on(table.novel_id, table.status),
    index("chapter_cleanup_proposals_chapter_idx").on(table.chapter_id, table.status),
  ],
)

export type ChapterCleanupProposal = typeof ChapterCleanupProposalTable.$inferSelect

export * from "./cleanup-proposals.js"
export * from "./manual-edit-sync.js"
export * from "./segment-rollup.js"
export * from "./entity-refs.js"
export * from "./memory-injection.js"
export * from "./memory-lifecycle.js"
export * from "./chapter-sequence.js"
export * from "./conflict-impact.js"
export * from "./upgrade.js"
export * from "./sync-error-classifier.js"
export * from "./style-rules.js"
export { deleteTechniqueFtsRow, replaceTechniqueFtsRow } from "./technique-fts.js"

// ─── 统一事务入口 ───
// 事务纪律（机制唯一性 / 双形态选用 / 同步回调强制 / 嵌套检测）见 AGENTS.md 与 tx.ts 头注释。
export { withTransaction, detectInTransaction } from "./tx.js"
export type { Tx } from "./tx.js"
