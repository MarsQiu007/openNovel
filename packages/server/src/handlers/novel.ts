import { Location } from "@opennovel-ai/core/location"
import { Effect, Option, Schema } from "effect"
import type { ExportFormat } from "@opennovel-ai/schema/novel"
import { countWords } from "@opennovel-ai/schema/schema"
import { buildNovelExport } from "./novel-export"
import { analyzeImport, applyImport } from "./novel-import/orchestrate"
import { SettingOrganization } from "../setting-organization"
import { SettingReviewInbox, type ReviewInboxListQuery } from "../setting-review-inbox"
import {
  approveMemoryFact,
  createMemoryFact,
  editMemoryFact,
  listMemoryFacts,
  memoryFactCounts,
  memoryMaintenance,
  retireMemoryFact,
  unmergeMemoryFact,
} from "../memory-facts"
import { resolveAnnotationTarget, resolveAnnotationTargetType, type AnnotationTargetField } from "../annotation-targets"
import type {
  SaveBookMetaInput,
  ManualEditSyncRetryInput,
  SettingOrganizationAnalyzeInput,
  SettingOrganizationApplyInput,
  SettingOrganizationDryRunInput,
  ReviewInboxCandidateAcceptInput,
  ReviewInboxCandidateMergeInput,
  ReviewInboxConflictResolveInput,
  ReviewInboxStagedAcceptInput,
  ReviewInboxBatchInput,
  CreateAnnotationInput,
  UpdateAnnotationInput,
  CreateAnnotationRoundInput,
  UpdateAnnotationRoundInput,
  WorldMapPoint,
  CreateWorldMapInput,
  UpdateWorldMapInput,
  CreateWorldMapFeatureInput,
  UpdateWorldMapFeatureInput,
  CreateCharacterMapPinInput,
  UpdateCharacterMapPinInput,
  SettingImageUploadInput,
  SettingImageReorderInput,
  SettingImageNoteUpdateInput,
  CleanupProposal,
  CleanupProposalCounts,
  CleanupProposalBatchAcceptInput,
} from "@opennovel-ai/schema/novel"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { Api } from "../api"
import { NovelNotFoundError, ChapterNotFoundError, NovelValidationError, WorldMapValidationError, ServiceUnavailableError, SettingImageNotFoundError, SettingImageValidationError } from "@opennovel-ai/protocol/groups/novel"
import {
  saveBookMeta as storeSaveBookMeta,
  querySyncStatus as storeQuerySyncStatus,
  retryManualEditSync as storeRetryManualEditSync,
  computeFingerprint,
  markDerivedStale,
  enqueueManualEditSync,
  enqueueManualEditSyncTx,
  ManualEditSyncQueueTable,
  BOOK_BASELINE_ENTITY,
  BOOK_BASELINE_FIELD,
  TECHNIQUE_SCOPE_FIELD,
  listPendingUpgradeTasks,
  estimateUpgradeCost,
  runDeterministicUpgrade,
  getUpgradeGate,
  setUpgradeGate,
  createUpgradeRunTx,
  getActiveUpgradeRun,
  UpgradeRunTable,
  UpgradeRunChapterTable,
  normalizeStyleRules,
  parseCharacterProfile,
  type CharacterProfile,
  listCleanupProposals,
  countCleanupProposals,
  applyCleanupProposals,
  rejectCleanupProposal,
  revertCleanupProposal,
  isLowRiskCleanup,
  aggregatePendingSummary,
  ChapterCleanupProposalTable,
  type ChapterCleanupProposal,
} from "@opennovel-ai/novel-store"
import {
  getDb,
  getDbPath,
  tagNovelSession,
  getNovelForSession,
  listSessionNovelBindings,
  handleApproval,
  NovelTable,
  VolumeTable,
  ChapterTable,
  ChapterVersionTable,
  ChapterReviewTable,
  CharacterTable,
  CharacterStateTable,
  RelationshipTable,
  PlotThreadTable,
  ForeshadowingTable,
  WorldEntryTable,
  StyleGuideTable,
  SoulTable,
  TensionLogTable,
  ChapterSummaryTable,
  StorySpineEntryTable,
  HookRotationTable,
  VolumeSummaryTable,
  SegmentSummaryTable,
  createChapter as storeCreateChapter,
  updateNovel as storeUpdateNovel,
  deleteNovel as storeDeleteNovel,
  getNovelArchive,
  createCharacter as storeCreateCharacter,
  updateCharacter as storeUpdateCharacter,
  deleteCharacter as storeDeleteCharacter,
  createTensionPoint as storeCreateTensionPoint,
  updateTensionPoint as storeUpdateTensionPoint,
  deleteTensionPoint as storeDeleteTensionPoint,
  createPlotThread as storeCreatePlotThread,
  updatePlotThread as storeUpdatePlotThread,
  deletePlotThread as storeDeletePlotThread,
  createForeshadowing as storeCreateForeshadowing,
  updateForeshadowing as storeUpdateForeshadowing,
  deleteForeshadowing as storeDeleteForeshadowing,
  createWorldEntry as storeCreateWorldEntry,
  updateWorldEntry as storeUpdateWorldEntry,
  deleteWorldEntry as storeDeleteWorldEntry,
  createWorldMap as storeCreateWorldMap,
  getWorldMapAggregate as storeGetWorldMapAggregate,
  updateWorldMap as storeUpdateWorldMap,
  deleteWorldMap as storeDeleteWorldMap,
  promoteWorldMapDraft as storePromoteWorldMapDraft,
  createWorldMapFeature as storeCreateWorldMapFeature,
  updateWorldMapFeature as storeUpdateWorldMapFeature,
  deleteWorldMapFeature as storeDeleteWorldMapFeature,
  createCharacterMapPin as storeCreateCharacterMapPin,
  updateCharacterMapPin as storeUpdateCharacterMapPin,
  deleteCharacterMapPin as storeDeleteCharacterMapPin,
  WorldMapStoreError,
  WorldMapTable,
  WorldMapFeatureTable,
  CharacterMapPinTable,
  SettingImageStoreError,
  SettingImageTable,
  deleteSettingImage,
  listSettingImages,
  readSettingImage,
  reorderSettingImages,
  updateSettingImageNote,
  uploadSettingImage,
  type SettingImageOwnerType,
  deleteChapter as storeDeleteChapter,
  createVolume as storeCreateVolume,
  updateVolume as storeUpdateVolume,
  deleteVolume as storeDeleteVolume,
  updateChapter as storeUpdateChapter,
  moveChapter as storeMoveChapter,
  createRelationship as storeCreateRelationship,
  updateRelationship as storeUpdateRelationship,
  deleteRelationship as storeDeleteRelationship,
  createCharacterState as storeCreateCharacterState,
  updateCharacterState as storeUpdateCharacterState,
  deleteCharacterState as storeDeleteCharacterState,
  upsertStyleGuide as storeUpsertStyleGuide,
  upsertSoul as storeUpsertSoul,
  listChapterReviews as storeListChapterReviews,
  createChapterReview as storeCreateChapterReview,
  StoryArcTable,
  ArcBeatTable,
  VolumeReviewTable,
  EditorialReportTable,
  createStoryArc as storeCreateStoryArc,
  updateStoryArc as storeUpdateStoryArc,
  deleteStoryArc as storeDeleteStoryArc,
  listStoryArcs as storeListStoryArcs,
  createArcBeat as storeCreateArcBeat,
  updateArcBeat as storeUpdateArcBeat,
  deleteArcBeat as storeDeleteArcBeat,
  listArcBeats as storeListArcBeats,
  createVolumeReview as storeCreateVolumeReview,
  listVolumeReviews as storeListVolumeReviews,
  createEditorialReport as storeCreateEditorialReport,
  listEditorialReports as storeListEditorialReports,
  AnnotationTable,
  AnnotationRoundTable,
  createAnnotation as storeCreateAnnotation,
  updateAnnotation as storeUpdateAnnotation,
  deleteAnnotation as storeDeleteAnnotation,
  listAnnotations as storeListAnnotations,
  createAnnotationRound as storeCreateAnnotationRound,
  listAnnotationRounds as storeListAnnotationRounds,
  updateAnnotationRound as storeUpdateAnnotationRound,
  getOutlineCanvasLayout as storeGetOutlineCanvasLayout,
  upsertOutlineCanvasLayout as storeUpsertOutlineCanvasLayout,
  listStructureForEditor as storeListStructureForEditor,
  resolveChapterOutline,
  resolveMasterOutline,
  resolveVolumeOutline,
  getWritingBatch,
  advanceWritingBatch,
  cancelWritingBatch,
  writingBatchCompleted,
  WritingBatchTable,
  withTransaction,
  invalidateChapterFactsByQuote,
  markChapterFactsReviewed,
  consolidateChapterFacts,
  rebuildNextChapterSnapshot,
} from "@opennovel-ai/novel-store"
import { SessionV2 } from "@opennovel-ai/core/session"
import { and, eq, asc, desc, isNull, isNotNull, like, or, inArray, ne } from "drizzle-orm"
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from "fs"
import { rm } from "fs/promises"
import { join, dirname } from "path"

const VALID_GENRES = new Set(["玄幻", "都市", "仙侠", "历史", "科幻", "悬疑", "言情", "游戏"])

type Genre = "玄幻" | "都市" | "仙侠" | "历史" | "科幻" | "悬疑" | "言情" | "游戏"

// ─── DB-to-DTO mappers ───

type NovelRow = typeof NovelTable.$inferSelect
type VolumeRow = typeof VolumeTable.$inferSelect
type ChapterRow = typeof ChapterTable.$inferSelect
type ChapterVersionRow = typeof ChapterVersionTable.$inferSelect
type ChapterReviewRow = typeof ChapterReviewTable.$inferSelect
type CharacterRow = typeof CharacterTable.$inferSelect
type PlotThreadRow = typeof PlotThreadTable.$inferSelect
type ForeshadowingRow = typeof ForeshadowingTable.$inferSelect
type WorldEntryRow = typeof WorldEntryTable.$inferSelect
type StyleGuideRow = typeof StyleGuideTable.$inferSelect
type SoulRow = typeof SoulTable.$inferSelect
type TensionRow = typeof TensionLogTable.$inferSelect
type RelationshipRow = typeof RelationshipTable.$inferSelect
type CharacterStateRow = typeof CharacterStateTable.$inferSelect

function toNovel(row: NovelRow) {
  return {
    id: row.id,
    title: row.title,
    genre: row.genre as Genre,
    synopsis: row.synopsis,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contentNature: row.content_nature,
  }
}

function toVolume(row: VolumeRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    title: row.title,
    summary: row.summary,
    order: row.order,
    createdAt: row.created_at,
  }
}

function parseSplitCleaningPending(raw: string | null) {
  if (raw === null) return undefined
  const json = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)(raw)
  const decoded = Option.flatMap(json, (value) =>
    Schema.decodeUnknownOption(
      Schema.Struct({
        reason: Schema.String,
        raw_word_count: Schema.Number,
        cleaned_word_count: Schema.optional(Schema.Number),
        fallback_hash: Schema.String,
        created_at: Schema.Number,
      }),
    )(value),
  )
  if (Option.isNone(decoded)) return undefined
  return {
    reason: decoded.value.reason,
    rawWordCount: decoded.value.raw_word_count,
    ...(decoded.value.cleaned_word_count === undefined ? {} : { cleanedWordCount: decoded.value.cleaned_word_count }),
    fallbackHash: decoded.value.fallback_hash,
    createdAt: decoded.value.created_at,
  }
}

function toChapter(row: ChapterRow) {
  const splitCleaningPending = row.split_cleaning_pending === null ? undefined : parseSplitCleaningPending(row.split_cleaning_pending)
  return {
    id: row.id,
    novelId: row.novel_id,
    volumeId: row.volume_id ?? undefined,
    title: row.title,
    order: row.order,
    status: row.status,
    wordCount: row.word_count,
    ...(splitCleaningPending === undefined ? {} : { splitCleaningPending }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toChapterDetail(row: ChapterRow) {
  return {
    ...toChapter(row),
    content: row.content,
  }
}

function toChapterVersion(row: ChapterVersionRow) {
  return {
    id: row.id,
    chapterId: row.chapter_id,
    version: row.version,
    content: row.content,
    wordCount: row.word_count,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }
}

function toChapterReview(row: ChapterReviewRow) {
  return {
    id: row.id,
    chapterId: row.chapter_id,
    round: row.round,
    source: row.source as "deterministic" | "auditor" | "human",
    overall: row.overall as "PASS" | "WARN" | "FAIL",
    passCount: row.pass_count,
    warnCount: row.warn_count,
    failCount: row.fail_count,
    dimensions: JSON.parse(row.dimensions) as {
      dimension: string
      status: "PASS" | "WARN" | "FAIL"
      detail: string
      evidence?: string
    }[],
    summary: row.summary,
    sessionId: row.session_id ?? undefined,
    createdAt: row.created_at,
  }
}

function toCharacter(row: CharacterRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    name: row.name,
    role: row.role,
    description: row.description,
    status: row.status,
    // DB 存 JSON 字符串（空串=未建档），响应层还原为结构化对象（空对象）
    profile: parseCharacterProfile(row.profile),
    createdAt: row.created_at,
  }
}

function toPlotThread(row: PlotThreadRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    description: row.description,
    createdAt: row.created_at,
    closedAt: row.closed_at ?? undefined,
  }
}

function toForeshadowing(row: ForeshadowingRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    plantedChapterId: row.planted_chapter_id ?? undefined,
    resolvedChapterId: row.resolved_chapter_id ?? undefined,
    content: row.content,
    state: row.state,
    createdAt: row.created_at,
  }
}

function toWorldEntry(row: WorldEntryRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    category: row.category,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
  }
}

function toStyleGuide(row: StyleGuideRow) {
  const rules = normalizeStyleRules(row.rules).rules
  return {
    id: row.id,
    novelId: row.novel_id,
    rules,
    tone: row.tone,
    pov: row.pov,
    tense: row.tense,
  }
}

function toSoul(row: SoulRow) {
  return { id: row.id, novelId: row.novel_id, content: row.content, updatedAt: row.updated_at }
}

function toRelationship(row: RelationshipRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    charAId: row.char_a_id,
    charBId: row.char_b_id,
    type: row.type,
    description: row.description,
  }
}

function toCharacterState(row: CharacterStateRow) {
  return {
    id: row.id,
    characterId: row.character_id,
    chapterId: row.chapter_id,
    active: row.active,
    location: row.location || undefined,
    mood: row.mood || undefined,
    summary: row.summary || undefined,
  }
}

function toTensionPoint(row: TensionRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    chapterNumber: row.chapter_number,
    level: row.level,
    createdAt: row.created_at,
  }
}

// ─── Error helpers ───

function novelNotFound(novelId: string): NovelNotFoundError {
  return new NovelNotFoundError({
    name: "NovelNotFoundError",
    data: { message: `Novel not found: ${novelId}`, novelId },
  })
}

function chapterNotFound(chapterId: string, novelId?: string): ChapterNotFoundError {
  return new ChapterNotFoundError({
    name: "ChapterNotFoundError",
    data: { message: `Chapter not found: ${chapterId}`, novelId, chapterId },
  })
}

function toWorldMapPointList(value: unknown): WorldMapPoint[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return []
    const point = item as Record<string, unknown>
    if (typeof point.x !== "number" || typeof point.y !== "number") return []
    return [{ x: point.x, y: point.y }]
  })
}

function mapStoreError(error: unknown, _novelId: string) {
  const message = error instanceof Error ? error.message : String(error)
  return new WorldMapValidationError({
    name: "WorldMapValidationError",
    data: { message },
  })
}

function runWorldMap<T>(novelId: string, operation: () => Promise<T>) {
  return Effect.tryPromise({ try: operation, catch: (error) => mapStoreError(error, novelId) })
}

function mapSettingImageError(error: unknown) {
  if (error instanceof SettingImageStoreError) {
    if (error.code === "image_not_found" || error.code === "owner_not_found") {
      return new SettingImageNotFoundError({
        name: "SettingImageNotFoundError",
        data: { message: error.message },
      })
    }
    return new SettingImageValidationError({
      name: "SettingImageValidationError",
      data: { message: error.message, code: error.code },
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new SettingImageValidationError({
    name: "SettingImageValidationError",
    data: { message },
  })
}

function runSettingImage<T>(operation: () => Promise<T>) {
  return Effect.tryPromise({ try: operation, catch: mapSettingImageError })
}

function toSettingImage(row: typeof SettingImageTable.$inferSelect) {
  return {
    id: row.id,
    novelId: row.novel_id,
    ownerType: row.owner_type as SettingImageOwnerType,
    ownerId: row.owner_id,
    filename: row.filename,
    mime: row.mime,
    bytes: row.bytes,
    source: row.source,
    sortOrder: row.sort_order,
    note: row.note,
    createdAt: row.created_at,
  }
}

function mapWorldMapStatus(value: string): "draft" | "active" {
  return value === "active" ? "active" : "draft"
}

function toWorldMap(row: typeof WorldMapTable.$inferSelect) {
  return {
    id: row.id,
    novelId: row.novel_id,
    title: row.title,
    description: row.description,
    status: mapWorldMapStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toWorldMapFeature(row: typeof WorldMapFeatureTable.$inferSelect) {
  return {
    id: row.id,
    mapId: row.map_id,
    novelId: row.novel_id,
    worldEntryId: row.world_entry_id ?? undefined,
    kind: row.kind as "region" | "place",
    name: row.name,
    description: row.description,
    color: row.color,
    x: row.x ?? undefined,
    y: row.y ?? undefined,
    polygon: toWorldMapPointList(row.polygon_json),
  }
}

function toCharacterMapPin(row: typeof CharacterMapPinTable.$inferSelect) {
  return {
    id: row.id,
    mapId: row.map_id,
    novelId: row.novel_id,
    characterId: row.character_id,
    featureId: row.feature_id ?? undefined,
    x: row.x,
    y: row.y,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function invalidGenre(genre: string): NovelValidationError {
  return new NovelValidationError({
    name: "NovelValidationError",
    data: {
      message: `Invalid genre: ${genre}. Must be one of: ${[...VALID_GENRES].join(", ")}`,
      field: "genre",
    },
  })
}

// ─── Per-endpoint Effect logic (directory-scoped, testable) ───
function requireSettingOrganizationNovel(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const novel = getDb(directory).select({ id: NovelTable.id }).from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const service = yield* Effect.serviceOption(SettingOrganization)
    if (Option.isNone(service)) {
      return yield* Effect.fail(
        new ServiceUnavailableError({
          message: "设定整理服务未在当前 Server 组合中安装",
          service: "setting-organization",
        }),
      )
    }
    return service.value
  })
}

export function settingOrganizationAnalyze(novelID: string, directory: string, input: SettingOrganizationAnalyzeInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingOrganizationNovel(novelID, directory)
    return yield* Effect.promise(() => service.analyze(novelID, directory, input))
  })
}

export function settingOrganizationDryRun(novelID: string, directory: string, input: SettingOrganizationDryRunInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingOrganizationNovel(novelID, directory)
    return yield* Effect.promise(() => service.dryRun(novelID, directory, input))
  })
}

export function settingOrganizationApply(novelID: string, directory: string, input: SettingOrganizationApplyInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingOrganizationNovel(novelID, directory)
    return yield* Effect.promise(() => service.apply(novelID, directory, input))
  })
}

// ─── 收件箱审阅（setting-review-hub）───
function requireSettingReviewInboxNovel(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const novel = getDb(directory).select({ id: NovelTable.id }).from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const service = yield* Effect.serviceOption(SettingReviewInbox)
    if (Option.isNone(service)) {
      return yield* Effect.fail(
        new ServiceUnavailableError({
          message: "收件箱审阅服务未在当前 Server 组合中安装",
          service: "setting-review-inbox",
        }),
      )
    }
    return service.value
  })
}

export function reviewInboxList(novelID: string, directory: string, query: ReviewInboxListQuery) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.list(novelID, directory, query))
  })
}

export function reviewInboxCounts(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.counts(novelID, directory))
  })
}

export function reviewInboxAcceptCandidate(novelID: string, directory: string, candidateID: string, input: ReviewInboxCandidateAcceptInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.acceptCandidate(novelID, directory, candidateID, input))
  })
}

export function reviewInboxRejectCandidate(novelID: string, directory: string, candidateID: string) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.rejectCandidate(novelID, directory, candidateID))
  })
}

export function reviewInboxMergeCandidates(novelID: string, directory: string, input: ReviewInboxCandidateMergeInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.mergeCandidates(novelID, directory, input))
  })
}

export function reviewInboxResolveConflict(novelID: string, directory: string, conflictID: string, input: ReviewInboxConflictResolveInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.resolveConflict(novelID, directory, conflictID, input))
  })
}

export function reviewInboxAcceptStaged(novelID: string, directory: string, stagedID: string, input: ReviewInboxStagedAcceptInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.acceptStaged(novelID, directory, stagedID, input))
  })
}

export function reviewInboxRejectStaged(novelID: string, directory: string, stagedID: string) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.rejectStaged(novelID, directory, stagedID))
  })
}

export function reviewInboxBatch(novelID: string, directory: string, input: ReviewInboxBatchInput) {
  return Effect.gen(function* () {
    const service = yield* requireSettingReviewInboxNovel(novelID, directory)
    return yield* Effect.promise(() => service.batch(novelID, directory, input))
  })
}

// ─── 章节清理修订提案（chapter-cleanup-review）───

function toCleanupProposal(row: ChapterCleanupProposal): CleanupProposal {
  return {
    id: row.id,
    novelId: row.novel_id,
    chapterId: row.chapter_id,
    kind: row.kind,
    paragraphIndex: row.paragraph_index,
    startOffset: row.start_offset,
    endOffset: row.end_offset,
    quote: row.quote,
    replacement: row.replacement,
    reason: row.reason,
    confidence: row.confidence,
    status: row.status,
    failReason: row.fail_reason,
    appliedFromVersionId: row.applied_from_version_id,
    appliedToVersionId: row.applied_to_version_id,
    sourceRunId: row.source_run_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function requireCleanupNovel(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const novel = getDb(directory).select({ id: NovelTable.id }).from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
  })
}

export function cleanupProposalsList(novelID: string, directory: string, query: { status?: string; chapterID?: string }) {
  return Effect.gen(function* () {
    yield* requireCleanupNovel(novelID, directory)
    const rows = listCleanupProposals(novelID, { status: query.status, chapterId: query.chapterID }, directory)
    const countRows = countCleanupProposals(novelID, directory)
    const counts: CleanupProposalCounts = {
      pending: countRows["pending"] ?? 0,
      applied: countRows["applied"] ?? 0,
      rejected: countRows["rejected"] ?? 0,
      failed: countRows["failed"] ?? 0,
      reverted: countRows["reverted"] ?? 0,
      total: Object.values(countRows).reduce((sum, n) => sum + n, 0),
    }
    return { items: rows.map(toCleanupProposal), total: rows.length, counts }
  })
}

export function cleanupProposalsCounts(novelID: string, directory: string) {
  return Effect.gen(function* () {
    yield* requireCleanupNovel(novelID, directory)
    const countRows = countCleanupProposals(novelID, directory)
    return {
      pending: countRows["pending"] ?? 0,
      applied: countRows["applied"] ?? 0,
      rejected: countRows["rejected"] ?? 0,
      failed: countRows["failed"] ?? 0,
      reverted: countRows["reverted"] ?? 0,
      total: Object.values(countRows).reduce((sum, n) => sum + n, 0),
    } satisfies CleanupProposalCounts
  })
}

export function cleanupProposalAccept(novelID: string, directory: string, proposalID: string) {
  return Effect.gen(function* () {
    yield* requireCleanupNovel(novelID, directory)
    const existing = getDb(directory)
      .select({ status: ChapterCleanupProposalTable.status })
      .from(ChapterCleanupProposalTable)
      .where(eq(ChapterCleanupProposalTable.id, proposalID))
      .get()
    if (!existing || existing.status !== "pending") {
      return { ok: false, accepted: [], failed: [], skipped: [], error: "提案不存在或不是待审状态" }
    }
    const result = applyCleanupProposals([proposalID], directory)
    return {
      ok: result.failed.length === 0,
      accepted: result.applied,
      failed: result.failed.map((f) => ({ id: f.id, reason: f.reason })),
      skipped: [],
    }
  })
}

export function cleanupProposalsAcceptBatch(novelID: string, directory: string, input: CleanupProposalBatchAcceptInput) {
  return Effect.gen(function* () {
    yield* requireCleanupNovel(novelID, directory)
    const skipped: Array<{ id: string; reason: string }> = []
    const eligible: string[] = []
    const db = getDb(directory)
    for (const id of input.proposalIds) {
      const row = db
        .select()
        .from(ChapterCleanupProposalTable)
        .where(eq(ChapterCleanupProposalTable.id, id))
        .get()
      if (!row || row.novel_id !== novelID || row.status !== "pending") {
        skipped.push({ id, reason: "状态已非待审" })
        continue
      }
      if (!isLowRiskCleanup(row.kind, row.confidence)) {
        skipped.push({ id, reason: "未达低风险标准（类型或置信度）" })
        continue
      }
      eligible.push(id)
    }
    const result = eligible.length > 0 ? applyCleanupProposals(eligible, directory) : { applied: [], failed: [] }
    return {
      ok: result.failed.length === 0,
      accepted: result.applied,
      failed: result.failed.map((f) => ({ id: f.id, reason: f.reason })),
      skipped,
    }
  })
}

export function cleanupProposalReject(novelID: string, directory: string, proposalID: string) {
  return Effect.gen(function* () {
    yield* requireCleanupNovel(novelID, directory)
    try {
      rejectCleanupProposal(proposalID, directory)
      return { ok: true, accepted: [], failed: [], skipped: [] }
    } catch (error) {
      return { ok: false, accepted: [], failed: [], skipped: [], error: error instanceof Error ? error.message : String(error) }
    }
  })
}

export function cleanupProposalRevert(novelID: string, directory: string, proposalID: string) {
  return Effect.gen(function* () {
    yield* requireCleanupNovel(novelID, directory)
    try {
      revertCleanupProposal(proposalID, directory)
      return { ok: true, accepted: [], failed: [], skipped: [] }
    } catch (error) {
      return { ok: false, accepted: [], failed: [], skipped: [], error: error instanceof Error ? error.message : String(error) }
    }
  })
}

/** 书级待审聚合（import-quality-visibility）：同库两源 pending 按书合并，书架角标一次取全。 */
export function pendingSummary(directory: string) {
  return Effect.gen(function* () {
    const rows = aggregatePendingSummary(directory)
    return {
      items: rows.map((row) => ({
        novelId: row.novelId,
        inboxPending: row.inboxPending,
        cleanupPending: row.cleanupPending,
        total: row.total,
      })),
    }
  })
}

// ─── 设定图片（画廊，setting-entry-gallery）───

export function settingImagesList(novelID: string, directory: string, ownerType: SettingImageOwnerType, ownerID: string) {
  return Effect.gen(function* () {
    const rows = yield* runSettingImage(() => listSettingImages(novelID, ownerType, ownerID, directory))
    return { images: rows.map(toSettingImage) }
  })
}

export function settingImagesUpload(novelID: string, directory: string, input: SettingImageUploadInput) {
  return Effect.gen(function* () {
    const row = yield* runSettingImage(() =>
      uploadSettingImage(
        novelID,
        { ownerType: input.ownerType, ownerId: input.ownerId, filename: input.filename, dataUrl: input.dataUrl },
        directory,
      ),
    )
    return toSettingImage(row)
  })
}

export function settingImagesRead(novelID: string, directory: string, imageID: string) {
  return runSettingImage(() => readSettingImage(novelID, imageID, directory))
}

export function settingImagesUpdateNote(novelID: string, directory: string, imageID: string, input: SettingImageNoteUpdateInput) {
  return Effect.gen(function* () {
    const row = yield* runSettingImage(() => updateSettingImageNote(novelID, imageID, input.note, directory))
    return toSettingImage(row)
  })
}

export function settingImagesReorder(novelID: string, directory: string, input: SettingImageReorderInput) {
  return Effect.gen(function* () {
    yield* runSettingImage(() =>
      reorderSettingImages(novelID, input.ownerType, input.ownerId, input.orderedIds, directory),
    )
    const rows = yield* runSettingImage(() => listSettingImages(novelID, input.ownerType, input.ownerId, directory))
    return { images: rows.map(toSettingImage) }
  })
}

export function settingImagesDelete(novelID: string, directory: string, imageID: string) {
  return Effect.gen(function* () {
    yield* runSettingImage(() => deleteSettingImage(novelID, imageID, directory))
    return { deleted: true }
  })
}


type CreateNovelInput = { title: string; genre: string; synopsis: string; contentNature?: "general" | "adult" }
type UpdateChapterContentInput = { content: string }
type ApprovalInput = { action: "approve" | "reject"; comment?: string }
type BindSessionInput = { sessionID: string }
type CreateChapterInput = { title: string; volumeId?: string; order?: number }
type UpdateNovelInput = { title?: string; synopsis?: string; genre?: string; contentNature?: "general" | "adult" }
type CreateCharacterInput = { name: string; role?: string; description?: string; profile?: CharacterProfile }
type UpdateCharacterInput = { name?: string; role?: string; description?: string; status?: string; profile?: CharacterProfile }
type CreateTensionPointInput = { chapterNumber: number; level: number }
type UpdateTensionPointInput = { level?: number }
type CreatePlotThreadInput = { title: string; priority?: string; description?: string }
type UpdatePlotThreadInput = { title?: string; status?: string; priority?: string; description?: string }
type CreateForeshadowingInput = { content: string; plantedChapterId?: string }
type UpdateForeshadowingInput = { content?: string; state?: string; resolvedChapterId?: string }
type CreateWorldEntryInput = { category: string; title: string; content?: string }
type UpdateWorldEntryInput = { category?: string; title?: string; content?: string }
type CreateVolumeInput = { title: string; summary?: string }
type UpdateVolumeInput = { title?: string; summary?: string }
type RestoreVersionInput = { version: number }
type MoveChapterInput = { action: "up" | "down" | "to-volume"; volumeId?: string }
type UpdateChapterInput = { title?: string; status?: string }
type CreateRelationshipInput = { charAId: string; charBId: string; type: string; description?: string }
type UpdateRelationshipInput = { type?: string; description?: string }
type CreateCharacterStateInput = { chapterId: string; place?: string; mood?: string; summary?: string }
type UpdateCharacterStateInput = { active?: number; place?: string; mood?: string; summary?: string }
type UpdateStyleGuideInput = { tone?: string; pov?: string; tense?: string; rules?: Record<string, string> }
type UpdateSoulInput = { content: string }

export function listNovels(directory: string) {
  return Effect.sync(() => {
    const db = getDb(directory)
    return db.select().from(NovelTable).all().map(toNovel)
  })
}

export function createNovel(directory: string, input: CreateNovelInput) {
  return Effect.gen(function* () {
    if (!VALID_GENRES.has(input.genre)) {
      yield* Effect.fail(invalidGenre(input.genre))
    }
    const db = getDb(directory)
    const id = crypto.randomUUID()
    const now = Date.now()
    yield* Effect.sync(() => {
      db.insert(NovelTable)
        .values({
          id,
          title: input.title,
          genre: input.genre,
          synopsis: input.synopsis,
          created_at: now,
          updated_at: now,
          status: "draft",
          content_nature: input.contentNature ?? "general",
        })
        .run()
    })
    return {
      id,
      title: input.title,
      genre: input.genre as Genre,
      synopsis: input.synopsis,
      status: "draft",
      createdAt: now,
      updatedAt: now,
      contentNature: input.contentNature ?? "general",
    }
  })
}

export function novelForSession(sessionID: string, directory: string) {
  return Effect.gen(function* () {
    const novelId = yield* Effect.promise(() => getNovelForSession(sessionID, directory))
    if (!novelId) {
      yield* Effect.fail(
        new NovelNotFoundError({
          name: "NovelNotFoundError",
          data: { message: `No novel bound to session: ${sessionID}` },
        }),
      )
    }
    const db = getDb(directory)
    const row = db.select().from(NovelTable).where(eq(NovelTable.id, novelId!)).get()
    if (!row) yield* Effect.fail(novelNotFound(novelId!))
    return toNovel(row!)
  })
}

export function listSessionBindings(directory: string) {
  return Effect.promise(() => listSessionNovelBindings(directory))
}

// ─── 批量写作任务（agent-background-job-recovery D6）───

function toWritingBatch(row: typeof WritingBatchTable.$inferSelect, interrupted: boolean) {
  return {
    novelId: row.novel_id,
    sessionId: row.session_id,
    startChapter: row.start_chapter,
    total: row.total,
    completed: writingBatchCompleted(row),
    status: row.status as "running" | "completed" | "cancelled",
    interrupted,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** interrupted 查询期派生：running 且发起会话不在活跃集合（不落库，避免启动扫描）。 */
export function writingBatchProgress(novelID: string, directory: string, activeSessions: ReadonlySet<string>) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select({ id: NovelTable.id }).from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const batch = yield* Effect.promise(() => getWritingBatch(novelID, directory))
    if (!batch) return null
    // 批量完成指针会包含刚进入待审批的章；判断等待审批时看最后一个完成章，
    // 而不是下一个尚未写的章。审批通过后若用户尚未说继续，仍可提示为可恢复。
    const waitingOrder = batch.last_completed_chapter ?? batch.start_chapter
    const waitingChapter = db
      .select({ status: ChapterTable.status })
      .from(ChapterTable)
      .where(and(eq(ChapterTable.novel_id, novelID), eq(ChapterTable.order, waitingOrder)))
      .get()
    const waitingForUser = waitingChapter?.status === "pending_review"
    return toWritingBatch(
      batch,
      batch.status === "running" && !activeSessions.has(batch.session_id) && !waitingForUser,
    )
  })
}

export function cancelWritingBatchEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select({ id: NovelTable.id }).from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const batch = yield* Effect.promise(() => getWritingBatch(novelID, directory))
    if (!batch || batch.status !== "running") {
      yield* Effect.fail(
        new NovelNotFoundError({
          name: "NovelNotFoundError",
          data: { message: `No running writing batch for novel: ${novelID}`, novelId: novelID },
        }),
      )
    }
    yield* Effect.promise(() => cancelWritingBatch(novelID, directory))
    const updated = yield* Effect.promise(() => getWritingBatch(novelID, directory))
    return toWritingBatch(updated!, false)
  })
}

export function novelDetail(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const styleRow = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelID)).get()
    const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, novelID)).all()
    const volumes = db.select().from(VolumeTable).where(eq(VolumeTable.novel_id, novelID)).all()
    const characters = db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelID)).all()
    const wordCount = chapters.reduce((sum, c) => sum + c.word_count, 0)
    const styleGuide = styleRow
      ? toStyleGuide(styleRow)
      : { id: "", novelId: novelID, rules: {}, tone: "", pov: "", tense: "" }
    return {
      ...toNovel(novel!),
      styleGuide,
      stats: {
        chapterCount: chapters.length,
        volumeCount: volumes.length,
        characterCount: characters.length,
        wordCount,
      },
    }
  })
}

export function listVolumes(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db
      .select()
      .from(VolumeTable)
      .where(eq(VolumeTable.novel_id, novelID))
      .orderBy(asc(VolumeTable.order))
      .all()
      .map(toVolume)
  })
}

export function listChapters(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db
      .select()
      .from(ChapterTable)
      .where(eq(ChapterTable.novel_id, novelID))
      .orderBy(asc(ChapterTable.order))
      .all()
      .map(toChapter)
  })
}

export function exportNovel(novelID: string, directory: string, format: ExportFormat = "markdown") {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const volumes = db
      .select()
      .from(VolumeTable)
      .where(eq(VolumeTable.novel_id, novelID))
      .orderBy(asc(VolumeTable.order))
      .all()
    const chapters = db
      .select()
      .from(ChapterTable)
      .where(eq(ChapterTable.novel_id, novelID))
      .orderBy(asc(ChapterTable.order))
      .all()

    return yield* Effect.promise(() => buildNovelExport({ novel: novel!, volumes, chapters }, format))
  })
}

export function getChapter(novelID: string, chapterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const row = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!row || row.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    return toChapterDetail(row!)
  })
}

export function listChapterVersions(novelID: string, chapterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const row = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!row || row.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    return db
      .select()
      .from(ChapterVersionTable)
      .where(eq(ChapterVersionTable.chapter_id, chapterID))
      .orderBy(desc(ChapterVersionTable.version))
      .all()
      .map(toChapterVersion)
  })
}

export function listChapterReviews(novelID: string, chapterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const row = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!row || row.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const reviews = yield* Effect.promise(() => storeListChapterReviews(chapterID, directory))
    return reviews.map(toChapterReview)
  })
}

export function rollbackChapter(novelID: string, chapterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const versions = db
      .select()
      .from(ChapterVersionTable)
      .where(eq(ChapterVersionTable.chapter_id, chapterID))
      .orderBy(desc(ChapterVersionTable.version))
      .all()
    if (versions.length === 0) {
      yield* Effect.fail(
        new ChapterNotFoundError({
          name: "ChapterNotFoundError",
          data: {
            message: `No version history for chapter: ${chapterID}`,
            chapterId: chapterID,
            novelId: novelID,
          },
        }),
      )
    }
    const current = chapter!
    const latest = versions[0]!
    yield* Effect.sync(() => {
      db.insert(ChapterVersionTable)
        .values({
          id: crypto.randomUUID(),
          chapter_id: chapterID,
          version: latest.version + 1,
          content: current.content,
          word_count: current.word_count,
          created_at: Date.now(),
          created_by: "rollback",
        })
        .run()
    })
    const previous = versions[1] ?? latest
    yield* Effect.sync(() => {
      db.update(ChapterTable)
        .set({ content: previous.content, word_count: previous.word_count, updated_at: Date.now() })
        .where(eq(ChapterTable.id, chapterID))
        .run()
    })
    yield* Effect.promise(() =>
      markDerivedStale(novelID, chapterID, computeFingerprint(previous.content), directory),
    )
    yield* Effect.sync(() => invalidateChapterFactsByQuote(db, novelID, chapterID, previous.content))
    const updated = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    return toChapter(updated!)
  })
}

export function updateChapterContent(
  novelID: string,
  chapterID: string,
  input: UpdateChapterContentInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const versions = db
      .select()
      .from(ChapterVersionTable)
      .where(eq(ChapterVersionTable.chapter_id, chapterID))
      .orderBy(desc(ChapterVersionTable.version))
      .all()
    const nextVersion = versions.length === 0 ? 1 : versions[0]!.version + 1
    const current = chapter!
    yield* Effect.sync(() => {
      db.insert(ChapterVersionTable)
        .values({
          id: crypto.randomUUID(),
          chapter_id: chapterID,
          version: nextVersion,
          content: current.content,
          word_count: current.word_count,
          created_at: Date.now(),
          created_by: "update-content",
        })
        .run()
    })
    yield* Effect.sync(() => {
      db.update(ChapterTable)
        .set({ content: input.content, word_count: countWords(input.content), updated_at: Date.now() })
        .where(eq(ChapterTable.id, chapterID))
        .run()
    })
    // 手动正文修订：标记派生数据过期并入队同步任务
    yield* Effect.promise(() =>
      markDerivedStale(novelID, chapterID, computeFingerprint(input.content), directory),
    )
    // 记忆生命周期（agent-memory-system §3）：编辑器保存后，引句已不在正文中的事实 → stale
    yield* Effect.sync(() => invalidateChapterFactsByQuote(db, novelID, chapterID, input.content))
    const updated = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    return toChapter(updated!)
  })
}

export function submitApproval(novelID: string, chapterID: string, input: ApprovalInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    yield* Effect.promise(() => handleApproval(chapterID, input.action === "approve" ? "APPROVE" : "REJECT", directory))
    yield* Effect.promise(() =>
      storeCreateChapterReview(
        chapterID,
        {
          source: "human",
          overall: input.action === "approve" ? "PASS" : "FAIL",
          summary: input.comment ?? "",
        },
        directory,
      ),
    )
    // 记忆生命周期（agent-memory-system §2.4/§3/§6）：审批通过 → 本章未决事实 reviewed +
    // 本章相关卡去重合并（自动可撤销，retired_into 留痕）+ 为下一章预计算注入快照
    // （下一章不存在时 no-op）；整理先于快照重建，保证注入包反映合并结果
    if (input.action === "approve") {
      yield* Effect.promise(() => advanceWritingBatch(novelID, chapter!.order, directory))
      yield* Effect.sync(() => markChapterFactsReviewed(db, novelID, chapterID))
      yield* Effect.sync(() => consolidateChapterFacts(db, novelID, chapterID))
      yield* Effect.promise(() => rebuildNextChapterSnapshot(db, novelID, chapterID))
    }
    const updated = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    return toChapter(updated!)
  })
}

export function listCharacters(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelID)).all().map(toCharacter)
  })
}

export function listPlotThreads(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db.select().from(PlotThreadTable).where(eq(PlotThreadTable.novel_id, novelID)).all().map(toPlotThread)
  })
}

export function listForeshadowing(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db
      .select()
      .from(ForeshadowingTable)
      .where(eq(ForeshadowingTable.novel_id, novelID))
      .all()
      .map(toForeshadowing)
  })
}

export function listWorldEntries(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db.select().from(WorldEntryTable).where(eq(WorldEntryTable.novel_id, novelID)).all().map(toWorldEntry)
  })
}

export function listTensionPoints(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db
      .select()
      .from(TensionLogTable)
      .where(eq(TensionLogTable.novel_id, novelID))
      .orderBy(asc(TensionLogTable.chapter_number))
      .all()
      .map(toTensionPoint)
  })
}

function toAiStringArray(value: unknown) {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string")
  if (typeof value !== "string") return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function toAiHookWarning(records: { hookType: string }[]) {
  const labels: Record<string, string> = {
    foreshadow_plant: "埋设伏笔",
    face_slap: "打脸反转",
    power_up: "能力升级",
    emotional_peak: "情感高潮",
  }
  let consecutiveType: string | null = null
  let consecutiveCount = 0
  for (const record of records) {
    if (consecutiveType === null) {
      consecutiveType = record.hookType
      consecutiveCount = 1
      continue
    }
    if (record.hookType !== consecutiveType) break
    consecutiveCount += 1
    if (consecutiveCount > 3) {
      const label = labels[record.hookType] ?? record.hookType
      return `钩子类型过于单一：已连续使用 ${consecutiveCount} 次「${label}」，建议轮换其他类型以保持节奏变化`
    }
  }
  return ""
}

export function listAiArtifacts(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))

    const chapterSummaries = db
      .select({
        chapterId: ChapterSummaryTable.chapter_id,
        chapterOrder: ChapterTable.order,
        title: ChapterTable.title,
        summary: ChapterSummaryTable.summary,
        keyEvents: ChapterSummaryTable.key_events,
      })
      .from(ChapterSummaryTable)
      .innerJoin(ChapterTable, eq(ChapterTable.id, ChapterSummaryTable.chapter_id))
      .where(eq(ChapterTable.novel_id, novelID))
      .orderBy(asc(ChapterTable.order))
      .all()
      .map((row) => ({ ...row, keyEvents: toAiStringArray(row.keyEvents) }))

    const hookRecords = db
      .select({
        id: HookRotationTable.id,
        hookType: HookRotationTable.hook_type,
        chapterId: HookRotationTable.chapter_id,
        chapterOrder: ChapterTable.order,
        createdAt: HookRotationTable.created_at,
      })
      .from(HookRotationTable)
      .leftJoin(ChapterTable, eq(ChapterTable.id, HookRotationTable.chapter_id))
      .where(eq(HookRotationTable.novel_id, novelID))
      .orderBy(desc(HookRotationTable.created_at))
      .all()

    const hookTypes = [...new Set(hookRecords.map((record) => record.hookType))]
    const hookCounts = Object.fromEntries(
      hookTypes.map((hookType) => [hookType, hookRecords.filter((record) => record.hookType === hookType).length]),
    )

    const volumeSummaries = db
      .select({
        volumeId: VolumeSummaryTable.volume_id,
        volumeOrder: VolumeTable.order,
        volumeTitle: VolumeTable.title,
        summary: VolumeSummaryTable.summary,
        charActive: VolumeSummaryTable.char_active,
        charDormant: VolumeSummaryTable.char_dormant,
        threadsOpen: VolumeSummaryTable.threads_open,
        threadsClosed: VolumeSummaryTable.threads_closed,
      })
      .from(VolumeSummaryTable)
      .innerJoin(VolumeTable, eq(VolumeTable.id, VolumeSummaryTable.volume_id))
      .where(eq(VolumeTable.novel_id, novelID))
      .orderBy(asc(VolumeTable.order))
      .all()
      .map((row) => ({
        volumeId: row.volumeId,
        volumeOrder: row.volumeOrder,
        volumeTitle: row.volumeTitle,
        summary: row.summary,
        charActive: toAiStringArray(row.charActive),
        charDormant: toAiStringArray(row.charDormant),
        threadsOpen: toAiStringArray(row.threadsOpen),
        threadsClosed: toAiStringArray(row.threadsClosed),
      }))

    const segmentSummaries = db
      .select({
        startChapter: SegmentSummaryTable.start_chapter,
        endChapter: SegmentSummaryTable.end_chapter,
        summary: SegmentSummaryTable.summary,
      })
      .from(SegmentSummaryTable)
      .where(eq(SegmentSummaryTable.novel_id, novelID))
      .orderBy(asc(SegmentSummaryTable.start_chapter))
      .all()

    return {
      chapterSummaries,
      hookRotation: {
        records: hookRecords,
        counts: hookCounts,
        warning: toAiHookWarning(hookRecords),
      },
      volumeSummaries,
      segmentSummaries,
    }
  })
}

export function getOutlineBundle(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))

    const masterResolved = yield* Effect.promise(() => resolveMasterOutline(novelID, directory))
    const master = masterResolved.outline ?? ""

    const volumeRows = db
      .select({ id: VolumeTable.id, order: VolumeTable.order, outline: VolumeTable.outline })
      .from(VolumeTable)
      .where(eq(VolumeTable.novel_id, novelID))
      .orderBy(asc(VolumeTable.order))
      .all()
    const volumes: Array<{ volumeId: string; markdown: string }> = []
    for (const row of volumeRows) {
      const resolved = yield* Effect.promise(() => resolveVolumeOutline(novelID, row.order, directory))
      if (resolved.outline) {
        volumes.push({ volumeId: String(row.order), markdown: resolved.outline })
      }
    }

    const chapterRows = db
      .select({ "order": ChapterTable.order, outline: ChapterTable.outline })
      .from(ChapterTable)
      .where(eq(ChapterTable.novel_id, novelID))
      .orderBy(asc(ChapterTable.order))
      .all()
    const chapters: Array<{ chapterId: string; markdown: string }> = []
    for (const row of chapterRows) {
      if (row.outline) {
        chapters.push({ chapterId: String(row.order), markdown: row.outline })
        continue
      }
      const resolved = yield* Effect.promise(() => resolveChapterOutline(novelID, row.order, directory))
      if (resolved.outline) {
        chapters.push({ chapterId: String(row.order), markdown: resolved.outline })
      }
    }

    return { master, volumes, chapters }
  })
}

export function updateOutline(
  novelID: string,
  input: { section: string; id?: string; markdown: string },
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))

    if (input.section === "master") {
      db
        .update(NovelTable)
        .set({ master_outline: input.markdown, updated_at: Date.now() })
        .where(eq(NovelTable.id, novelID))
        .run()
    } else if (input.section === "volume" && input.id) {
      const volumeOrder = Number(input.id)
      const volume =
        Number.isInteger(volumeOrder) && volumeOrder > 0
          ? db.select().from(VolumeTable).where(and(eq(VolumeTable.novel_id, novelID), eq(VolumeTable.order, volumeOrder))).get()
          : undefined
      if (volume) {
        db.update(VolumeTable).set({ outline: input.markdown }).where(eq(VolumeTable.id, volume.id)).run()
      }
    } else if (input.section === "chapter" && input.id) {
      const chapterNumber = Number(input.id)
      const chapter =
        Number.isInteger(chapterNumber) && chapterNumber > 0
          ? db.select().from(ChapterTable).where(eq(ChapterTable.order, chapterNumber)).get()
          : undefined
      if (chapter?.novel_id === novelID) {
        db
          .update(ChapterTable)
          .set({ outline: input.markdown, updated_at: Date.now() })
          .where(eq(ChapterTable.id, chapter.id))
          .run()
      }
    }
    return yield* getOutlineBundle(novelID, directory)
  })
}
export function bindSession(novelID: string, input: BindSessionInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => tagNovelSession(input.sessionID, novelID, directory))
    const refreshed = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    return toNovel(refreshed!)
  })
}

export function createChapterEndpoint(novelID: string, input: CreateChapterInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateChapter(novelID, input.title, input.order, input.volumeId, directory),
    )
    return toChapter(row)
  })
}

export function deleteChapterEndpoint(novelID: string, chapterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    yield* Effect.promise(() => storeDeleteChapter(chapterID, directory))
    return { deleted: true }
  })
}

export function createVolumeEndpoint(novelID: string, input: CreateVolumeInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeCreateVolume(novelID, input.title, input.summary, directory))
    return toVolume(row)
  })
}

export function updateVolumeEndpoint(novelID: string, volumeID: string, input: UpdateVolumeInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const volume = db.select().from(VolumeTable).where(eq(VolumeTable.id, volumeID)).get()
    if (!volume || volume.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpdateVolume(volumeID, input, directory))
    return toVolume(row)
  })
}

export function deleteVolumeEndpoint(novelID: string, volumeID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const volume = db.select().from(VolumeTable).where(eq(VolumeTable.id, volumeID)).get()
    if (!volume || volume.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteVolume(volumeID, directory))
    return { deleted: true }
  })
}

export function restoreChapterVersion(
  novelID: string,
  chapterID: string,
  input: RestoreVersionInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const versions = db
      .select()
      .from(ChapterVersionTable)
      .where(eq(ChapterVersionTable.chapter_id, chapterID))
      .orderBy(desc(ChapterVersionTable.version))
      .all()
    const target = versions.find((v) => v.version === input.version)
    if (!target) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const current = chapter!
    const latest = versions[0]
    yield* Effect.sync(() => {
      db.insert(ChapterVersionTable)
        .values({
          id: crypto.randomUUID(),
          chapter_id: chapterID,
          version: (latest?.version ?? 0) + 1,
          content: current.content,
          word_count: current.word_count,
          created_at: Date.now(),
          created_by: "restore",
        })
        .run()
      db.update(ChapterTable)
        .set({ content: target!.content, word_count: target!.word_count, updated_at: Date.now() })
        .where(eq(ChapterTable.id, chapterID))
        .run()
    })
    // 版本恢复：恢复后正文可能不同，标记派生数据过期
    yield* Effect.promise(() =>
      markDerivedStale(novelID, chapterID, computeFingerprint(target!.content), directory),
    )
    const updated = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    return toChapter(updated!)
  })
}

export function moveChapterEndpoint(novelID: string, chapterID: string, input: MoveChapterInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const row = yield* Effect.promise(() => storeMoveChapter(chapterID, input.action, input.volumeId, directory))
    return toChapter(row)
  })
}

export function updateChapterEndpoint(
  novelID: string,
  chapterID: string,
  input: UpdateChapterInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterID)).get()
    if (!chapter || chapter.novel_id !== novelID) yield* Effect.fail(chapterNotFound(chapterID, novelID))
    const row = yield* Effect.promise(() => storeUpdateChapter(chapterID, input, directory))
    return toChapter(row)
  })
}

export function listRelationships(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    return db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, novelID)).all().map(toRelationship)
  })
}

export function createRelationshipEndpoint(novelID: string, input: CreateRelationshipInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateRelationship(novelID, input.charAId, input.charBId, input.type, input.description, directory),
    )
    return toRelationship(row)
  })
}

export function updateRelationshipEndpoint(
  novelID: string,
  relationshipID: string,
  input: UpdateRelationshipInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const row = db.select().from(RelationshipTable).where(eq(RelationshipTable.id, relationshipID)).get()
    if (!row || row.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    const updated = yield* Effect.promise(() => storeUpdateRelationship(relationshipID, input, directory))
    return toRelationship(updated)
  })
}

export function deleteRelationshipEndpoint(novelID: string, relationshipID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const row = db.select().from(RelationshipTable).where(eq(RelationshipTable.id, relationshipID)).get()
    if (!row || row.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteRelationship(relationshipID, directory))
    return { deleted: true }
  })
}

export function listCharacterStates(novelID: string, characterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const character = db.select().from(CharacterTable).where(eq(CharacterTable.id, characterID)).get()
    if (!character || character.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    return db
      .select()
      .from(CharacterStateTable)
      .where(eq(CharacterStateTable.character_id, characterID))
      .all()
      .map(toCharacterState)
  })
}

export function listAllCharacterStates(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const characterIds = db
      .select({ id: CharacterTable.id })
      .from(CharacterTable)
      .where(eq(CharacterTable.novel_id, novelID))
      .all()
      .map((row) => row.id)
    if (characterIds.length === 0) return []
    return db
      .select()
      .from(CharacterStateTable)
      .where(inArray(CharacterStateTable.character_id, characterIds))
      .all()
      .map(toCharacterState)
  })
}

export function createCharacterStateEndpoint(
  novelID: string,
  characterID: string,
  input: CreateCharacterStateInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const character = db.select().from(CharacterTable).where(eq(CharacterTable.id, characterID)).get()
    if (!character || character.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateCharacterState(
        characterID,
        { chapterId: input.chapterId, location: input.place, mood: input.mood, summary: input.summary },
        directory,
      ),
    )
    return toCharacterState(row)
  })
}

export function updateCharacterStateEndpoint(
  novelID: string,
  stateID: string,
  input: UpdateCharacterStateInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const state = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.id, stateID)).get()
    if (!state) yield* Effect.fail(novelNotFound(novelID))
    const character = db.select().from(CharacterTable).where(eq(CharacterTable.id, state!.character_id)).get()
    if (!character || character.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    const updated = yield* Effect.promise(() =>
      storeUpdateCharacterState(
        stateID,
        { active: input.active, location: input.place, mood: input.mood, summary: input.summary },
        directory,
      ),
    )
    return toCharacterState(updated)
  })
}

export function deleteCharacterStateEndpoint(novelID: string, stateID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const state = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.id, stateID)).get()
    if (!state) yield* Effect.fail(novelNotFound(novelID))
    const character = db.select().from(CharacterTable).where(eq(CharacterTable.id, state!.character_id)).get()
    if (!character || character.novel_id !== novelID) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteCharacterState(stateID, directory))
    return { deleted: true }
  })
}

export function getStyleGuideEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelID)).get()
    return row ? toStyleGuide(row) : { id: "", novelId: novelID, rules: {}, tone: "", pov: "", tense: "" }
  })
}

export function searchNovel(novelID: string, q: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const needle = q.trim()
    if (!needle) return []
    const pattern = `%${needle}%`
    const rows = db
      .select()
      .from(ChapterTable)
      .where(or(like(ChapterTable.title, pattern), like(ChapterTable.content, pattern)))
      .all()
      .filter((c) => c.novel_id === novelID)
    return rows.map((c) => {
      const idx = c.content.indexOf(needle)
      const snippet =
        idx >= 0 ? c.content.slice(Math.max(0, idx - 40), idx + needle.length + 40).replace(/\n+/g, " ") : c.title
      return {
        chapterId: c.id,
        title: c.title,
        order: c.order,
        volumeId: c.volume_id ?? undefined,
        snippet,
      }
    })
  })
}

export function updateStyleGuideEndpoint(novelID: string, input: UpdateStyleGuideInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpsertStyleGuide(novelID, input, directory))
    return toStyleGuide(row)
  })
}

export function getSoulEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = db.select().from(SoulTable).where(eq(SoulTable.novel_id, novelID)).get()
    return row ? toSoul(row) : { id: "", novelId: novelID, content: "", updatedAt: 0 }
  })
}

export function updateSoulEndpoint(novelID: string, input: UpdateSoulInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpsertSoul(novelID, input.content, directory))
    return toSoul(row)
  })
}

export function updateNovel(novelID: string, input: UpdateNovelInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // 协议 camelCase → store snake_case：store 层字段集为 { title?, synopsis?, genre?, content_nature? }
    const row = yield* Effect.promise(() =>
      storeUpdateNovel(novelID, { ...input, content_nature: input.contentNature }, directory),
    )
    return toNovel(row)
  })
}

export function deleteNovel(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // 原文存档文件随书删除（narrative-unit-split）：行由 FK 级联清理，文件此处尽力删除
    const archive = yield* Effect.promise(() => getNovelArchive(novelID, directory))
    yield* Effect.promise(() => storeDeleteNovel(novelID, directory))
    if (archive !== undefined && archive.file_path.length > 0) {
      const archivePath = join(directory, archive.file_path)
      if (existsSync(archivePath)) {
        yield* Effect.promise(async () => {
          try {
            await rm(archivePath, { force: true })
          } catch (error) {
            // 文件清理失败不阻塞删除结果
            console.warn("[novel] archive cleanup failed:", error instanceof Error ? error.message : error)
          }
        })
      }
    }
    // 大纲 Markdown 文件按项目目录共享存放（volume-N.md / chapter-N.md 不按书籍隔离），
    // 多书共存时无法安全归属到某本书，仅当目录下已无任何书籍时整体清理
    const remaining = db.select({ id: NovelTable.id }).from(NovelTable).limit(1).get()
    if (!remaining) {
      const outlinesDir = join(dirname(getDbPath(directory)), "outlines")
      if (existsSync(outlinesDir)) {
        yield* Effect.promise(async () => {
          try {
            await rm(outlinesDir, { recursive: true, force: true })
          } catch (error) {
            // 文件清理失败不阻塞删除结果
            console.warn("[novel] outlines cleanup failed:", error instanceof Error ? error.message : error)
          }
        })
      }
    }
    return { deleted: true }
  })
}

export function createCharacter(novelID: string, input: CreateCharacterInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateCharacter(novelID, input.name, input.role, input.description, input.profile, directory),
    )
    return toCharacter(row)
  })
}

export function updateCharacter(novelID: string, characterID: string, input: UpdateCharacterInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpdateCharacter(characterID, input, directory))
    return toCharacter(row)
  })
}

export function deleteCharacter(novelID: string, characterID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteCharacter(characterID, directory))
    return { deleted: true }
  })
}

export function createTensionPoint(novelID: string, input: CreateTensionPointInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateTensionPoint(novelID, input.chapterNumber, input.level, directory),
    )
    return toTensionPoint(row)
  })
}

export function updateTensionPoint(
  novelID: string,
  pointID: string,
  input: UpdateTensionPointInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const level = input.level
    if (level === undefined) {
      const row = db.select().from(TensionLogTable).where(eq(TensionLogTable.id, pointID)).get()
      if (!row) yield* Effect.fail(novelNotFound(novelID))
      return toTensionPoint(row!)
    }
    const row = yield* Effect.promise(() => storeUpdateTensionPoint(pointID, level, directory))
    return toTensionPoint(row)
  })
}

export function deleteTensionPoint(novelID: string, pointID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteTensionPoint(pointID, directory))
    return { deleted: true }
  })
}

export function createPlotThread(novelID: string, input: CreatePlotThreadInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreatePlotThread(novelID, input.title, input.priority, input.description, directory),
    )
    return toPlotThread(row)
  })
}

export function updatePlotThread(novelID: string, threadID: string, input: UpdatePlotThreadInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpdatePlotThread(threadID, input, directory))
    return toPlotThread(row)
  })
}

export function deletePlotThread(novelID: string, threadID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeletePlotThread(threadID, directory))
    return { deleted: true }
  })
}

export function createForeshadowing(novelID: string, input: CreateForeshadowingInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateForeshadowing(novelID, input.content, input.plantedChapterId, directory),
    )
    return toForeshadowing(row)
  })
}

export function updateForeshadowing(
  novelID: string,
  entryID: string,
  input: UpdateForeshadowingInput,
  directory: string,
) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpdateForeshadowing(entryID, input, directory))
    if (!row) return yield* Effect.fail(novelNotFound(entryID))
    return toForeshadowing(row)
  })
}

export function deleteForeshadowing(novelID: string, entryID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteForeshadowing(entryID, directory))
    return { deleted: true }
  })
}

export function createWorldEntry(novelID: string, input: CreateWorldEntryInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() =>
      storeCreateWorldEntry(novelID, input.category, input.title, input.content, directory),
    )
    return toWorldEntry(row)
  })
}

export function updateWorldEntry(novelID: string, entryID: string, input: UpdateWorldEntryInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const row = yield* Effect.promise(() => storeUpdateWorldEntry(entryID, input, directory))
    return toWorldEntry(row)
  })
}

export function deleteWorldEntry(novelID: string, entryID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    yield* Effect.promise(() => storeDeleteWorldEntry(entryID, directory))
    return { deleted: true }
  })
}

// ─── HttpApiBuilder group (wires endpoints to per-endpoint functions) ───


type StoryArcRow = typeof StoryArcTable.$inferSelect
type ArcBeatRow = typeof ArcBeatTable.$inferSelect
type VolumeReviewRow = typeof VolumeReviewTable.$inferSelect
type EditorialReportRow = typeof EditorialReportTable.$inferSelect

function toStoryArc(row: StoryArcRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    arcType: row.arc_type as "narrative" | "character" | "subplot",
    title: row.title,
    summary: row.summary,
    status: row.status as "planned" | "active" | "completed" | "abandoned",
    targetCharacterId: row.target_character_id ?? undefined,
    plannedStartChapter: row.planned_start_chapter ?? undefined,
    plannedEndChapter: row.planned_end_chapter ?? undefined,
    actualStartChapter: row.actual_start_chapter ?? undefined,
    actualEndChapter: row.actual_end_chapter ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toArcBeat(row: ArcBeatRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    arcId: row.arc_id,
    chapterId: row.chapter_id ?? undefined,
    chapterOrder: row.chapter_order ?? undefined,
    label: row.label,
    kind: row.kind as "setup" | "rising" | "turn" | "midpoint" | "crisis" | "climax" | "resolution" | "note",
    summary: row.summary,
    status: row.status as "planned" | "drafted" | "reviewed",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toVolumeReview(row: VolumeReviewRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    volumeId: row.volume_id,
    round: row.round,
    overall: row.overall,
    score: row.score,
    strengths: JSON.parse(row.strengths_json) as string[],
    weaknesses: JSON.parse(row.weaknesses_json) as string[],
    structure: JSON.parse(row.structure_json) as Record<string, unknown>,
    characterArcs: JSON.parse(row.character_arcs_json) as Array<Record<string, unknown>>,
    openThreads: JSON.parse(row.open_threads_json) as string[],
    recommendations: JSON.parse(row.recommendations_json) as string[],
    createdAt: row.created_at,
  }
}

function toEditorialReport(row: EditorialReportRow) {
  return {
    id: row.id,
    novelId: row.novel_id,
    scopeType: row.scope_type,
    scopeId: row.scope_id ?? undefined,
    summary: row.summary,
    risks: JSON.parse(row.risks_json) as Array<Record<string, unknown>>,
    recommendations: JSON.parse(row.recommendations_json) as string[],
    createdAt: row.created_at,
  }
}

function toAnnotation(row: typeof AnnotationTable.$inferSelect) {
  return {
    id: row.id,
    novelId: row.novel_id,
    targetType: row.target_type as "chapter" | "world_entry",
    targetId: row.target_id ?? "",
    field: row.field,
    parentId: row.parent_id ?? undefined,
    source: row.source as "user" | "ai",
    anchorType: row.anchor_type as "paragraph" | "range" | "chapter",
    paragraphIndex: row.paragraph_index ?? undefined,
    startOffset: row.start_offset ?? undefined,
    endOffset: row.end_offset ?? undefined,
    endParagraphIndex: row.end_paragraph_index ?? undefined,
    quote: row.quote,
    comment: row.comment,
    suggestedReplacement: row.suggested_replacement ?? undefined,
    status: row.status as "open" | "resolved" | "wontfix" | "applied",
    authorSessionId: row.author_session_id ?? undefined,
    executionRoundId: row.execution_round_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toAnnotationRound(row: typeof AnnotationRoundTable.$inferSelect) {
  return {
    id: row.id,
    novelId: row.novel_id,
    targetType: row.target_type as "chapter" | "world_entry",
    targetId: row.target_id ?? "",
    promptSnapshot: row.prompt_snapshot,
    status: executionRoundStatus(row.status),
    annotationsSnapshot: parseAnnotationsSnapshot(row.annotations_snapshot),
    resultSummary: row.result_summary,
    resultRefId: row.result_ref_id ?? undefined,
    createdAt: row.created_at,
  }
}

/**
 * 校验"段落索引 + 段内偏移"锚点（含跨段）。
 * 单段严格比较 quote；跨段只做结构与边界校验，quote 去空白宽松比较
 * （浏览器 selection.toString() 的段间分隔符不统一，严格 slice 比较不可行）。
 */
function validateParagraphRangeAnchor(
  paragraphs: readonly string[],
  paragraphIndex: number,
  startOffset: number,
  endOffset: number,
  endParagraphIndex: number | undefined,
  quote: string,
  scopeLabel: string,
): string | null {
  const paragraph = paragraphs[paragraphIndex]
  if (!paragraph || paragraphIndex < 0) return `段落索引超出${scopeLabel}内容范围`
  const endIndex = endParagraphIndex ?? paragraphIndex
  if (endIndex === paragraphIndex) {
    if (startOffset < 0 || endOffset <= startOffset || endOffset > paragraph.length) {
      return "批注偏移量超出段落范围"
    }
    if (paragraph.slice(startOffset, endOffset) !== quote) return `批注引用与${scopeLabel}内容不一致`
    return null
  }
  if (endIndex < paragraphIndex) return "结束段落索引不得小于起始段落索引"
  const endParagraph = paragraphs[endIndex]
  if (!endParagraph) return `结束段落索引超出${scopeLabel}内容范围`
  if (startOffset < 0 || startOffset > paragraph.length) return "批注起始偏移量超出段落范围"
  if (endOffset < 0 || endOffset > endParagraph.length) return "批注结束偏移量超出段落范围"
  const expected = [
    paragraph.slice(startOffset),
    ...paragraphs.slice(paragraphIndex + 1, endIndex),
    endParagraph.slice(0, endOffset),
  ].join("\n")
  if (quote.replace(/\s+/g, "") !== expected.replace(/\s+/g, "")) return `批注引用与${scopeLabel}内容不一致`
  return null
}

/**
 * 统一锚点校验：整章批注仅 chapter 目标放行且无需锚点；
 * 其余必须带引用文本与段落区间，按目标注册表的分段规则校验。
 */
function validateAnnotationAnchor(
  target: AnnotationTargetField,
  targetType: string,
  content: string,
  input: {
    anchorType?: string
    paragraphIndex?: number
    startOffset?: number
    endOffset?: number
    endParagraphIndex?: number
    quote?: string
    comment: string
  },
): string | null {
  if (!input.comment.trim()) return "批注评论不能为空"
  const anchorType = input.anchorType ?? "paragraph"
  if (anchorType === "chapter") {
    if (targetType !== "chapter") return "整章批注仅支持章节目标"
    return null
  }
  if (!input.quote?.trim()) return "批注引用文本不能为空"
  if (input.paragraphIndex === undefined || input.startOffset === undefined || input.endOffset === undefined) {
    return "段落批注必须提供段落索引和偏移量"
  }
  return validateParagraphRangeAnchor(
    target.splitParagraphs(content),
    input.paragraphIndex,
    input.startOffset,
    input.endOffset,
    input.endParagraphIndex,
    input.quote,
    target.scopeLabel,
  )
}

export function createAnnotationEndpoint(novelId: string, input: CreateAnnotationInput, directory: string) {
  return Effect.gen(function* () {
    const target = resolveAnnotationTarget(input.targetType, input.field)
    if (!target) {
      return yield* Effect.fail(
        new NovelNotFoundError({
          name: "NovelNotFoundError",
          data: { message: `不支持的批注目标: ${input.targetType}.${input.field}` },
        }),
      )
    }
    const content = target.loadContent(novelId, input.targetId, directory)
    if (content === null) return yield* Effect.fail(novelNotFound(input.targetId))
    const anchorError = validateAnnotationAnchor(target, input.targetType, content, input)
    if (anchorError) {
      return yield* Effect.fail(new NovelNotFoundError({ name: "NovelNotFoundError", data: { message: anchorError } }))
    }
    const annotation = yield* Effect.promise(() =>
      storeCreateAnnotation(
        {
          novelId,
          targetType: input.targetType,
          targetId: input.targetId,
          field: input.field,
          parentId: input.parentId ?? null,
          source: input.source ?? "user",
          anchorType: input.anchorType ?? "paragraph",
          paragraphIndex: input.paragraphIndex ?? null,
          startOffset: input.startOffset ?? null,
          endOffset: input.endOffset ?? null,
          endParagraphIndex: input.endParagraphIndex ?? null,
          quote: input.quote ?? "",
          comment: input.comment,
          suggestedReplacement: input.suggestedReplacement ?? null,
          authorSessionId: input.authorSessionId ?? null,
        },
        directory,
      ),
    )
    return toAnnotation(annotation)
  })
}

function listAnnotationsEndpoint(novelId: string, targetType: string, targetId: string, directory: string) {
  return Effect.gen(function* () {
    const annotations = yield* Effect.promise(() => storeListAnnotations({ targetType, targetId }, directory))
    return annotations.filter((annotation) => annotation.novel_id === novelId).map(toAnnotation)
  })
}

function updateAnnotationEndpoint(novelId: string, annotationId: string, input: UpdateAnnotationInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const annotation = db.select().from(AnnotationTable).where(eq(AnnotationTable.id, annotationId)).get()
    if (!annotation || annotation.novel_id !== novelId) return yield* Effect.fail(novelNotFound(annotationId))
    const updated = yield* Effect.promise(() =>
      storeUpdateAnnotation(
        annotationId,
        {
          comment: input.comment,
          status: input.status,
          suggestedReplacement: input.suggestedReplacement,
          quote: input.quote,
          executionRoundId: input.executionRoundId,
        },
        directory,
      ),
    )
    return toAnnotation(updated)
  })
}

function deleteAnnotationEndpoint(novelId: string, annotationId: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const annotation = db.select().from(AnnotationTable).where(eq(AnnotationTable.id, annotationId)).get()
    if (!annotation || annotation.novel_id !== novelId) return yield* Effect.fail(novelNotFound(annotationId))
    yield* Effect.promise(() => storeDeleteAnnotation(annotationId, directory))
    return { deleted: true as const }
  })
}

export function createAnnotationRoundEndpoint(novelId: string, input: CreateAnnotationRoundInput, directory: string) {
  return Effect.gen(function* () {
    const target = resolveAnnotationTargetType(input.targetType)
    if (!target) {
      return yield* Effect.fail(
        new NovelNotFoundError({
          name: "NovelNotFoundError",
          data: { message: `不支持的批注目标: ${input.targetType}` },
        }),
      )
    }
    const content = target.loadContent(novelId, input.targetId, directory)
    if (content === null) return yield* Effect.fail(novelNotFound(input.targetId))
    const round = yield* Effect.promise(() =>
      storeCreateAnnotationRound(
        {
          novelId,
          targetType: input.targetType,
          targetId: input.targetId,
          promptSnapshot: input.promptSnapshot ?? "",
          status: input.status ?? "running",
          annotationsSnapshot: JSON.stringify(input.annotationsSnapshot),
          resultSummary: input.resultSummary ?? "",
        },
        directory,
      ),
    )
    return toAnnotationRound(round)
  })
}

function listAnnotationRoundsEndpoint(novelId: string, targetType: string, targetId: string, directory: string) {
  return Effect.gen(function* () {
    const rounds = yield* Effect.promise(() => storeListAnnotationRounds({ targetType, targetId }, directory))
    return rounds.filter((round) => round.novel_id === novelId).map(toAnnotationRound)
  })
}

function updateAnnotationRoundEndpoint(novelId: string, roundId: string, input: UpdateAnnotationRoundInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const round = db.select().from(AnnotationRoundTable).where(eq(AnnotationRoundTable.id, roundId)).get()
    if (!round || round.novel_id !== novelId) return yield* Effect.fail(novelNotFound(roundId))
    const updated = yield* Effect.promise(() =>
      storeUpdateAnnotationRound(
        roundId,
        {
          status: input.status,
          resultSummary: input.resultSummary,
          resultRefId: input.resultRefId,
          promptSnapshot: input.promptSnapshot,
        },
        directory,
      ),
    )
    return toAnnotationRound(updated)
  })
}

function listStructureEditor(novelId: string, directory: string) {
  return Effect.gen(function* () {
    const data = yield* Effect.promise(() => storeListStructureForEditor(novelId, directory))
    return {
      volumes: data.volumes.map(toVolume),
      chapters: data.chapters.map(toChapter),
      arcs: data.arcs.map(toStoryArc),
      beats: data.beats.map(toArcBeat),
      threads: data.threads.map(toPlotThread),
      foreshadowing: data.foreshadowing.map(toForeshadowing),
      characters: data.characters.map(toCharacter),
    }
  })
}

function createArc(novelId: string, input: {
  arcType: string; title: string; summary?: string; status?: string
  targetCharacterId?: string; plannedStartChapter?: number; plannedEndChapter?: number
}, directory: string) {
  return Effect.gen(function* () {
    const arc = yield* Effect.promise(() => storeCreateStoryArc(novelId, {
      arcType: input.arcType, title: input.title, summary: input.summary,
      status: input.status, targetCharacterId: input.targetCharacterId ?? null,
      plannedStartChapter: input.plannedStartChapter ?? null,
      plannedEndChapter: input.plannedEndChapter ?? null,
    }, directory))
    return toStoryArc(arc)
  })
}

function updateArc(arcId: string, input: Record<string, unknown>, directory: string) {
  return Effect.gen(function* () {
    const arc = yield* Effect.promise(() => storeUpdateStoryArc(arcId, {
      title: input.title as string | undefined,
      summary: input.summary as string | undefined,
      status: input.status as "planned" | "active" | "completed" | "abandoned" | undefined,
      arcType: input.arcType as "narrative" | "character" | "subplot" | undefined,
      targetCharacterId: input.targetCharacterId as string | null | undefined,
      plannedStartChapter: input.plannedStartChapter as number | null | undefined,
      plannedEndChapter: input.plannedEndChapter as number | null | undefined,
      actualStartChapter: input.actualStartChapter as number | null | undefined,
      actualEndChapter: input.actualEndChapter as number | null | undefined,
    }, directory))
    if (!arc) return yield* Effect.fail(novelNotFound(arcId))
    return toStoryArc(arc)
  })
}

function deleteArc(arcId: string, directory: string) {
  return Effect.gen(function* () {
    yield* Effect.promise(() => storeDeleteStoryArc(arcId, directory))
    return { deleted: true as const }
  })
}

function createBeat(novelId: string, input: {
  arcId: string; chapterId?: string; chapterOrder?: number
  label: string; kind?: string; summary?: string
}, directory: string) {
  return Effect.gen(function* () {
    const beat = yield* Effect.promise(() => storeCreateArcBeat(input.arcId, {
      chapterId: input.chapterId ?? null, chapterOrder: input.chapterOrder ?? null,
      label: input.label, kind: input.kind, summary: input.summary, novelId,
    }, directory))
    return toArcBeat(beat)
  })
}

function updateBeat(beatId: string, input: Record<string, unknown>, directory: string) {
  return Effect.gen(function* () {
    const beat = yield* Effect.promise(() => storeUpdateArcBeat(beatId, {
      label: input.label as string | undefined,
      kind: input.kind as string | undefined,
      summary: input.summary as string | undefined,
      status: input.status as "planned" | "drafted" | "reviewed" | undefined,
      chapterId: input.chapterId as string | null | undefined,
      chapterOrder: input.chapterOrder as number | null | undefined,
    }, directory))
    if (!beat) return yield* Effect.fail(novelNotFound(beatId))
    return toArcBeat(beat)
  })
}

function deleteBeat(beatId: string, directory: string) {
  return Effect.gen(function* () {
    yield* Effect.promise(() => storeDeleteArcBeat(beatId, directory))
    return { deleted: true as const }
  })
}

function listArcs(novelId: string, directory: string) {
  return Effect.gen(function* () {
    const arcs = yield* Effect.promise(() => storeListStoryArcs(novelId, directory))
    return arcs.map(toStoryArc)
  })
}

function listBeats(arcId: string, directory: string) {
  return Effect.gen(function* () {
    const beats = yield* Effect.promise(() => storeListArcBeats(arcId, directory))
    return beats.map(toArcBeat)
  })
}

function listVolumeReviews(volumeId: string, directory: string) {
  return Effect.gen(function* () {
    const reviews = yield* Effect.promise(() => storeListVolumeReviews(volumeId, directory))
    return reviews.map(toVolumeReview)
  })
}

function createVolumeReview(_novelId: string, volumeId: string, input: {
  overall: string; score?: number; strengths?: readonly string[]; weaknesses?: readonly string[]
  structure?: unknown; characterArcs?: readonly unknown[]
  openThreads?: readonly string[]; recommendations?: readonly string[]
}, directory: string) {
  return Effect.gen(function* () {
    const review = yield* Effect.promise(() => storeCreateVolumeReview(volumeId, {
      overall: input.overall, score: input.score ?? null,
      strengths: input.strengths ? [...input.strengths] : [],
      weaknesses: input.weaknesses ? [...input.weaknesses] : [],
      structure: input.structure && typeof input.structure === "object"
        ? (input.structure as Record<string, unknown>)
        : {},
      characterArcs: input.characterArcs
        ? input.characterArcs.filter((r): r is Record<string, unknown> => r !== null && typeof r === "object")
        : [],
      openThreads: input.openThreads ? [...input.openThreads] : [],
      recommendations: input.recommendations ? [...input.recommendations] : [],
    }, directory))
    return toVolumeReview(review)
  })
}

function listEditorialReports(novelId: string, directory: string) {
  return Effect.gen(function* () {
    const reports = yield* Effect.promise(() => storeListEditorialReports(novelId, directory))
    return reports.map(toEditorialReport)
  })
}

function createEditorialReport(novelId: string, input: {
  scopeType?: string; scopeId?: string; summary?: string
  risks?: readonly unknown[]; recommendations?: readonly string[]
}, directory: string) {
  return Effect.gen(function* () {
    const report = yield* Effect.promise(() => storeCreateEditorialReport(novelId, {
      scopeType: input.scopeType ?? "book", scopeId: input.scopeId ?? null,
      summary: input.summary ?? "",
      risks: input.risks
        ? input.risks.filter((r): r is Record<string, unknown> => r !== null && typeof r === "object")
        : [],
      recommendations: input.recommendations ? [...input.recommendations] : [],
    }, directory))
    return toEditorialReport(report)
  })
}

function executionRoundStatus(value: string): "running" | "completed" | "failed" | "interrupted" {
  if (value === "failed" || value === "interrupted") return value
  if (value === "completed") return "completed"
  return "running"
}

function parseAnnotationsSnapshot(value: string) {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function getCanvasLayout(novelId: string, directory: string) {
  return Effect.gen(function* () {
    const row = yield* Effect.promise(() => storeGetOutlineCanvasLayout(novelId, directory))
    if (!row) return null
    return typeof row.layout_json === "string" ? JSON.parse(row.layout_json) : row.layout_json
  })
}

function upsertCanvasLayout(novelId: string, layout: unknown, directory: string) {
  return Effect.gen(function* () {
    const row = yield* Effect.promise(() => storeUpsertOutlineCanvasLayout(novelId, layout as Record<string, unknown>, directory))
    return typeof row.layout_json === "string" ? JSON.parse(row.layout_json) : row.layout_json
  })
}

function getWorldMapAggregateEndpoint(novelId: string, status: "draft" | "active", directory: string) {
  return Effect.gen(function* () {
    const aggregate = yield* runWorldMap(novelId, () => storeGetWorldMapAggregate(novelId, status, directory))
    if (!aggregate) return null
    return {
      map: toWorldMap(aggregate.map),
      features: aggregate.features.map(toWorldMapFeature),
      pins: aggregate.pins.map(toCharacterMapPin),
    }
  })
}

export const NovelHandler = HttpApiBuilder.group(Api, "server.novel", (handlers) =>
  Effect.succeed(
    handlers
      .handle("novel.list", () =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listNovels(location.directory)
        }),
      )
      .handle("novel.create", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createNovel(location.directory, ctx.payload)
        }),
      )
      .handle("novel.for-session", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* novelForSession(ctx.params.sessionID, location.directory)
        }),
      )
      .handle("novel.session-bindings", () =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listSessionBindings(location.directory)
        }),
      )
      .handle("novel.writing-batch", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          const session = yield* SessionV2.Service
          const active = yield* session.active
          return yield* writingBatchProgress(ctx.params.novelID, location.directory, active)
        }),
      )
      .handle("novel.writing-batch-cancel", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cancelWritingBatchEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.detail", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* novelDetail(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.volumes", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listVolumes(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.chapters", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listChapters(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.chapter", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getChapter(ctx.params.novelID, ctx.params.chapterID, location.directory)
        }),
      )
      .handle("novel.chapter-versions", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listChapterVersions(ctx.params.novelID, ctx.params.chapterID, location.directory)
        }),
      )
      .handle("novel.chapter-reviews", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listChapterReviews(ctx.params.novelID, ctx.params.chapterID, location.directory)
        }),
      )
      .handle("novel.rollback", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* rollbackChapter(ctx.params.novelID, ctx.params.chapterID, location.directory)
        }),
      )
      .handle("novel.update-content", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateChapterContent(ctx.params.novelID, ctx.params.chapterID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.approval", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* submitApproval(ctx.params.novelID, ctx.params.chapterID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.characters", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listCharacters(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.plot-threads", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listPlotThreads(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.foreshadowing", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listForeshadowing(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.world-entries", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listWorldEntries(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.outline", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getOutlineBundle(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.update-outline", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateOutline(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.export", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* exportNovel(ctx.params.novelID, location.directory, ctx.query.format)
        }),
      )
      .handle("novel.delete-chapter", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteChapterEndpoint(ctx.params.novelID, ctx.params.chapterID, location.directory)
        }),
      )
      .handle("novel.create-volume", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createVolumeEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-volume", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateVolumeEndpoint(ctx.params.novelID, ctx.params.volumeID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-volume", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteVolumeEndpoint(ctx.params.novelID, ctx.params.volumeID, location.directory)
        }),
      )
      .handle("novel.restore-version", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* restoreChapterVersion(ctx.params.novelID, ctx.params.chapterID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.move-chapter", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* moveChapterEndpoint(ctx.params.novelID, ctx.params.chapterID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-chapter", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateChapterEndpoint(ctx.params.novelID, ctx.params.chapterID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.relationships", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listRelationships(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.create-relationship", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createRelationshipEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-relationship", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateRelationshipEndpoint(
            ctx.params.novelID,
            ctx.params.relationshipID,
            ctx.payload,
            location.directory,
          )
        }),
      )
      .handle("novel.delete-relationship", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteRelationshipEndpoint(ctx.params.novelID, ctx.params.relationshipID, location.directory)
        }),
      )
      .handle("novel.character-states", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listCharacterStates(ctx.params.novelID, ctx.params.characterID, location.directory)
        }),
      )
      .handle("novel.all-character-states", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listAllCharacterStates(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.create-character-state", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createCharacterStateEndpoint(
            ctx.params.novelID,
            ctx.params.characterID,
            ctx.payload,
            location.directory,
          )
        }),
      )
      .handle("novel.update-character-state", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateCharacterStateEndpoint(
            ctx.params.novelID,
            ctx.params.stateID,
            ctx.payload,
            location.directory,
          )
        }),
      )
      .handle("novel.delete-character-state", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteCharacterStateEndpoint(ctx.params.novelID, ctx.params.stateID, location.directory)
        }),
      )
      .handle("novel.style-guide", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getStyleGuideEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.update-style-guide", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateStyleGuideEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.soul", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getSoulEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.update-soul", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateSoulEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.search", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* searchNovel(ctx.params.novelID, ctx.query.q, location.directory)
        }),
      )
      .handle("novel.tension", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listTensionPoints(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.ai-artifacts", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listAiArtifacts(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.bind", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* bindSession(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.create-chapter", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createChapterEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateNovel(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteNovel(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.create-character", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createCharacter(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-character", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateCharacter(ctx.params.novelID, ctx.params.characterID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-character", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteCharacter(ctx.params.novelID, ctx.params.characterID, location.directory)
        }),
      )
      .handle("novel.create-tension", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createTensionPoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-tension", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateTensionPoint(ctx.params.novelID, ctx.params.pointID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-tension", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteTensionPoint(ctx.params.novelID, ctx.params.pointID, location.directory)
        }),
      )
      .handle("novel.create-plot-thread", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createPlotThread(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-plot-thread", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updatePlotThread(ctx.params.novelID, ctx.params.threadID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-plot-thread", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deletePlotThread(ctx.params.novelID, ctx.params.threadID, location.directory)
        }),
      )
      .handle("novel.create-foreshadowing", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createForeshadowing(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-foreshadowing", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateForeshadowing(ctx.params.novelID, ctx.params.entryID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-foreshadowing", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteForeshadowing(ctx.params.novelID, ctx.params.entryID, location.directory)
        }),
      )
      .handle("novel.create-world-entry", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createWorldEntry(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-world-entry", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateWorldEntry(ctx.params.novelID, ctx.params.entryID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-world-entry", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteWorldEntry(ctx.params.novelID, ctx.params.entryID, location.directory)
        }),
      )
      .handle("novel.structure", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listStructureEditor(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.arcs", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listArcs(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.create-arc", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createArc(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-arc", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateArc(ctx.params.arcID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-arc", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteArc(ctx.params.arcID, location.directory)
        }),
      )
      .handle("novel.arc-beats", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listBeats(ctx.params.arcID, location.directory)
        }),
      )
      .handle("novel.create-beat", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createBeat(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-beat", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateBeat(ctx.params.beatID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-beat", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteBeat(ctx.params.beatID, location.directory)
        }),
      )
      .handle("novel.volume-reviews", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listVolumeReviews(ctx.params.volumeID, location.directory)
        }),
      )
      .handle("novel.create-volume-review", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createVolumeReview(ctx.params.novelID, ctx.params.volumeID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.editorial-reports", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listEditorialReports(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.create-editorial-report", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createEditorialReport(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.annotations", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listAnnotationsEndpoint(ctx.params.novelID, ctx.query.targetType, ctx.query.targetId, location.directory)
        }),
      )
      .handle("novel.create-annotation", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createAnnotationEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.update-annotation", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateAnnotationEndpoint(ctx.params.novelID, ctx.params.annotationID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.delete-annotation", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* deleteAnnotationEndpoint(ctx.params.novelID, ctx.params.annotationID, location.directory)
        }),
      )
      .handle("novel.create-annotation-round", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createAnnotationRoundEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.annotation-rounds", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listAnnotationRoundsEndpoint(ctx.params.novelID, ctx.query.targetType, ctx.query.targetId, location.directory)
        }),
      )
      .handle("novel.update-annotation-round", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* updateAnnotationRoundEndpoint(ctx.params.novelID, ctx.params.roundID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.canvas-layout", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getCanvasLayout(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.upsert-canvas-layout", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* upsertCanvasLayout(ctx.params.novelID, ctx.payload.layout, location.directory)
        }),
      )
      .handle("novel.settings-organization.analyze", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingOrganizationAnalyze(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.settings-organization.dry-run", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingOrganizationDryRun(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.settings-organization.apply", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingOrganizationApply(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.import.analyze", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* analyzeImport(location.directory, ctx.payload)
        }),
      )
      .handle("novel.import.apply", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* applyImport(location.directory, ctx.payload)
        }),
      )
      .handle("novel.create-world-map", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toWorldMap(await storeCreateWorldMap(ctx.params.novelID, ctx.payload, location.directory)),
          )
        }),
      )
      .handle("novel.active-world-map", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getWorldMapAggregateEndpoint(ctx.params.novelID, "active", location.directory)
        }),
      )
      .handle("novel.draft-world-map", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* getWorldMapAggregateEndpoint(ctx.params.novelID, "draft", location.directory)
        }),
      )
      .handle("novel.update-world-map", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toWorldMap(await storeUpdateWorldMap(ctx.params.novelID, ctx.params.mapID, ctx.payload, location.directory)),
          )
        }),
      )
      .handle("novel.delete-world-map", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          yield* runWorldMap(ctx.params.novelID, () =>
            storeDeleteWorldMap(ctx.params.novelID, ctx.params.mapID, location.directory),
          )
          return { deleted: true }
        }),
      )
      .handle("novel.promote-world-map", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toWorldMap(await storePromoteWorldMapDraft(ctx.params.novelID, ctx.params.mapID, location.directory)),
          )
        }),
      )
      .handle("novel.create-world-map-feature", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toWorldMapFeature(await storeCreateWorldMapFeature(ctx.params.novelID, ctx.params.mapID, ctx.payload, location.directory)),
          )
        }),
      )
      .handle("novel.update-world-map-feature", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toWorldMapFeature(
              await storeUpdateWorldMapFeature(
                ctx.params.novelID,
                ctx.params.mapID,
                ctx.params.featureID,
                ctx.payload,
                location.directory,
              ),
            ),
          )
        }),
      )
      .handle("novel.delete-world-map-feature", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          yield* runWorldMap(ctx.params.novelID, () =>
            storeDeleteWorldMapFeature(ctx.params.novelID, ctx.params.mapID, ctx.params.featureID, location.directory),
          )
          return { deleted: true }
        }),
      )
      .handle("novel.create-character-map-pin", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toCharacterMapPin(await storeCreateCharacterMapPin(ctx.params.novelID, ctx.params.mapID, ctx.payload, location.directory)),
          )
        }),
      )
      .handle("novel.update-character-map-pin", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* runWorldMap(ctx.params.novelID, async () =>
            toCharacterMapPin(
              await storeUpdateCharacterMapPin(
                ctx.params.novelID,
                ctx.params.mapID,
                ctx.params.pinID,
                ctx.payload,
                location.directory,
              ),
            ),
          )
        }),
      )
      .handle("novel.delete-character-map-pin", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          yield* runWorldMap(ctx.params.novelID, () =>
            storeDeleteCharacterMapPin(ctx.params.novelID, ctx.params.mapID, ctx.params.pinID, location.directory),
          )
          return { deleted: true }
        }),
      )
      .handle("novel.save-book-meta", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* saveBookMetaEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.sync-status", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* syncStatusEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.sync-retry", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* syncRetryEndpoint(ctx.params.novelID, ctx.payload, location.directory)
        }),
      )
      .handle("novel.upgrade-status", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* upgradeStatusEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.upgrade-start", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* upgradeStartEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.upgrade-progress", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* upgradeProgressEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.upgrade-pause", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* upgradePauseEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.upgrade-resume", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* upgradeResumeEndpoint(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.review-inbox.items", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxList(ctx.params.novelID, location.directory, {
            source: ctx.query.source,
            limit: ctx.query.limit,
            offset: ctx.query.offset,
            showProcessed: ctx.query.showProcessed === "true",
          })
        }),
      )
      .handle("novel.review-inbox.counts", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxCounts(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.review-inbox.candidate-accept", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxAcceptCandidate(ctx.params.novelID, location.directory, ctx.params.candidateID, ctx.payload)
        }),
      )
      .handle("novel.review-inbox.candidate-reject", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxRejectCandidate(ctx.params.novelID, location.directory, ctx.params.candidateID)
        }),
      )
      .handle("novel.review-inbox.candidate-merge", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxMergeCandidates(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.review-inbox.conflict-resolve", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxResolveConflict(ctx.params.novelID, location.directory, ctx.params.conflictID, ctx.payload)
        }),
      )
      .handle("novel.review-inbox.staged-accept", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxAcceptStaged(ctx.params.novelID, location.directory, ctx.params.stagedID, ctx.payload)
        }),
      )
      .handle("novel.review-inbox.staged-reject", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxRejectStaged(ctx.params.novelID, location.directory, ctx.params.stagedID)
        }),
      )
      .handle("novel.review-inbox.batch", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* reviewInboxBatch(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.cleanup-proposals.proposal-list", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cleanupProposalsList(ctx.params.novelID, location.directory, {
            status: ctx.query.status,
            chapterID: ctx.query.chapterID,
          })
        }),
      )
      .handle("novel.cleanup-proposals.proposal-counts", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cleanupProposalsCounts(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.cleanup-proposals.proposal-accept", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cleanupProposalAccept(ctx.params.novelID, location.directory, ctx.params.proposalID)
        }),
      )
      .handle("novel.cleanup-proposals.proposal-accept-batch", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cleanupProposalsAcceptBatch(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.cleanup-proposals.proposal-reject", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cleanupProposalReject(ctx.params.novelID, location.directory, ctx.params.proposalID)
        }),
      )
      .handle("novel.cleanup-proposals.proposal-revert", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* cleanupProposalRevert(ctx.params.novelID, location.directory, ctx.params.proposalID)
        }),
      )
      .handle("novel.pending-summary", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* pendingSummary(location.directory)
        }),
      )
      .handle("novel.memory-facts.fact-list", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* listMemoryFacts(ctx.params.novelID, location.directory, {
            status: ctx.query.status,
            factType: ctx.query.factType,
            chapterId: ctx.query.chapterId,
            q: ctx.query.q,
            limit: ctx.query.limit,
            offset: ctx.query.offset,
          })
        }),
      )
      .handle("novel.memory-facts.fact-counts", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* memoryFactCounts(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.memory-maintenance", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* memoryMaintenance(ctx.params.novelID, location.directory)
        }),
      )
      .handle("novel.memory-facts.fact-create", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* createMemoryFact(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.memory-facts.fact-edit", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* editMemoryFact(ctx.params.novelID, location.directory, ctx.params.factID, ctx.payload)
        }),
      )
      .handle("novel.memory-facts.fact-approve", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* approveMemoryFact(ctx.params.novelID, location.directory, ctx.params.factID)
        }),
      )
      .handle("novel.memory-facts.fact-retire", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* retireMemoryFact(ctx.params.novelID, location.directory, ctx.params.factID)
        }),
      )
      .handle("novel.memory-facts.fact-unmerge", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* unmergeMemoryFact(ctx.params.novelID, location.directory, ctx.params.factID)
        }),
      )
      .handle("novel.setting-images.image-list", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingImagesList(
            ctx.params.novelID,
            location.directory,
            ctx.query.ownerType,
            ctx.query.ownerId,
          )
        }),
      )
      .handle("novel.setting-images.upload", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingImagesUpload(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.setting-images.read", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingImagesRead(ctx.params.novelID, location.directory, ctx.params.imageID)
        }),
      )
      .handle("novel.setting-images.update-note", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingImagesUpdateNote(ctx.params.novelID, location.directory, ctx.params.imageID, ctx.payload)
        }),
      )
      .handle("novel.setting-images.reorder", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingImagesReorder(ctx.params.novelID, location.directory, ctx.payload)
        }),
      )
      .handle("novel.setting-images.remove", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          return yield* settingImagesDelete(ctx.params.novelID, location.directory, ctx.params.imageID)
        }),
      )
  ),
)
export function saveBookMetaEndpoint(novelID: string, input: SaveBookMetaInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const result = yield* Effect.promise(() =>
      storeSaveBookMeta(novelID, {
        title: input.title,
        synopsis: input.synopsis,
        genre: input.genre,
        styleGuide: input.styleGuide,
      }, directory),
    )
    yield* Effect.promise(() =>
      enqueueManualEditSync(
        { novelId: novelID, entity: "novel", entityId: novelID, field: "meta", category: "creative_fact", sourceFingerprint: computeFingerprint(JSON.stringify(input)) },
        directory,
      ),
    )
    return toNovel(result.novel)
  })
}

export function syncStatusEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    const entries = yield* Effect.promise(() => storeQuerySyncStatus(novelID, undefined, directory))
    return {
      entries: entries.map((row) => ({
        id: row.id,
        novelId: row.novel_id,
        entity: row.entity,
        entityId: row.entity_id,
        field: row.field,
        category: row.category as "creative_fact" | "workflow_fact" | "ui_preference",
        status: row.status as "synced" | "pending" | "failed" | "skipped",
        sourceFingerprint: row.source_fingerprint,
        failureReason: row.failure_reason,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    }
  })
}

export function syncRetryEndpoint(novelID: string, input: ManualEditSyncRetryInput, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // 章节级与书籍级（如 Phase 3 续写基线）失败可混合重试：先重置 run 章节，再按 entryIds 重置队列条目；
    // 已由 retryChapters 重置为 pending 的同一队列条目会在 retryManualEditSync 中计为 unchanged，不重复计数。
    let retried = 0
    let unchanged = 0
    if (input.chapterIds && input.chapterIds.length > 0) {
      const chapterResult = yield* Effect.promise(() => retryChapters(novelID, [...input.chapterIds!], directory))
      retried += chapterResult.retried
      unchanged += chapterResult.unchanged
    }
    if (input.entryIds.length > 0) {
      const entryResult = yield* Effect.promise(() => storeRetryManualEditSync(novelID, input.entryIds, directory))
      retried += entryResult.retried
      unchanged += entryResult.unchanged
    }
    return { retried, unchanged }
  })
}

/**
 * 章节级重试（upgrade-reliability）。
 *
 * 在活跃 run 内找这些章节的状态：terminal / waiting_retry → pending（清失败字段、attempts 归零），
 * 同时重置对应队列条目；无活跃队列条目时入队新条目。synced → 跳过（幂等）。
 */
async function retryChapters(
  novelID: string,
  chapterIds: string[],
  directory: string,
): Promise<{ retried: number; unchanged: number }> {
  const db = getDb(directory)
  const activeRun = await getActiveUpgradeRun(novelID, directory)
  if (!activeRun) return { retried: 0, unchanged: chapterIds.length }

  let retried = 0
  let unchanged = 0

  withTransaction(db, (tx) => {
    for (const chapterId of chapterIds) {
      const runChapter = tx
        .select()
        .from(UpgradeRunChapterTable)
        .where(and(eq(UpgradeRunChapterTable.run_id, activeRun.id), eq(UpgradeRunChapterTable.chapter_id, chapterId)))
        .get()
      if (!runChapter) {
        unchanged++
        continue
      }
      if (runChapter.status === "synced") {
        unchanged++
        continue
      }
      if (runChapter.status !== "terminal" && runChapter.status !== "waiting_retry" && runChapter.status !== "pending") {
        unchanged++
        continue
      }
      // 重置 run_chapter 为 pending
      tx.update(UpgradeRunChapterTable)
        .set({
          status: "pending",
          attempts: 0,
          resume_at: null,
          failure_class: null,
          failure_message: null,
          failure_action: null,
          failure_detail: null,
        })
        .where(eq(UpgradeRunChapterTable.id, runChapter.id))
        .run()
      // 重置对应队列条目
      if (runChapter.queue_entry_id) {
        tx.update(ManualEditSyncQueueTable)
          .set({ status: "pending", failure_reason: null, updated_at: Date.now() })
          .where(and(eq(ManualEditSyncQueueTable.id, runChapter.queue_entry_id), ne(ManualEditSyncQueueTable.status, "skipped")))
          .run()
      }
      retried++
    }
  })

  // 无活跃队列条目的章节需要新入队
  for (const chapterId of chapterIds) {
    const hasPending = db
      .select()
      .from(ManualEditSyncQueueTable)
      .where(
        and(
          eq(ManualEditSyncQueueTable.novel_id, novelID),
          eq(ManualEditSyncQueueTable.entity, "chapter"),
          eq(ManualEditSyncQueueTable.entity_id, chapterId),
          eq(ManualEditSyncQueueTable.status, "pending"),
        ),
      )
      .get()
    if (!hasPending) {
      const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
      if (chapter) {
        await enqueueManualEditSync(
          {
            novelId: novelID,
            entity: "chapter",
            entityId: chapterId,
            field: "content",
            category: "creative_fact",
            sourceFingerprint: computeFingerprint(chapter.content),
            source: "upgrade",
          },
          directory,
        )
      }
    }
  }

  return { retried, unchanged }
}


export function upgradeStatusEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // upgrade-reliability：先触发对账（检测孤儿队列条目），再查询状态
    yield* Effect.promise(() => reconcileUpgradeState(db, novelID, directory))
    const [tasks, estimate] = yield* Effect.all([
      Effect.promise(() => Promise.resolve(listPendingUpgradeTasks(db, novelID))),
      Effect.promise(() => Promise.resolve(estimateUpgradeCost(db, novelID))),
    ])
    // gate 从活跃 run 状态派生（废弃 upgrade_state 表）
    const activeRun = yield* Effect.promise(() => getActiveUpgradeRun(novelID, directory))
    const gate = activeRun?.status === "paused" ? ("paused" as const) : ("open" as const)
    return { tasks, estimate, gate }
  })
}

/**
 * 存量数据对账（upgrade-reliability D6）。
 *
 * 打开书籍时检测孤儿队列条目（无活跃 run 归属的 pending / skipped / failed），
 * 按注册表与指纹判定重算每章真实状态：
 * - 已实际完成重建的章节（内容指纹与摘要指纹一致）收编为 synced；
 * - 未满足判定且有在途条目的章节纳入新建 run 的目标集合；
 * - 零 AI 调用、不伪造已同步。
 */
async function reconcileUpgradeState(
  db: ReturnType<typeof getDb>,
  novelID: string,
  directory: string,
): Promise<void> {
  const activeRun = await getActiveUpgradeRun(novelID, directory)

  if (activeRun) {
    // 有活跃 run 时也需自愈：检查 run_chapter 是否实际已完成（摘要指纹匹配当前内容指纹）
    // 解决时序竞争遗留：worker 在 run 创建前查询 activeRun，消费成功但 run_chapter 永远 pending
    const runChapters = db
      .select()
      .from(UpgradeRunChapterTable)
      .where(eq(UpgradeRunChapterTable.run_id, activeRun.id))
      .all()

    const staleChapters: string[] = []
    for (const rc of runChapters) {
      if (rc.status === "synced" || rc.status === "terminal") continue
      const chapter = db
        .select({ content: ChapterTable.content })
        .from(ChapterTable)
        .where(eq(ChapterTable.id, rc.chapter_id))
        .get()
      if (!chapter) continue
      const summary = db
        .select({ source_fingerprint: ChapterSummaryTable.source_fingerprint })
        .from(ChapterSummaryTable)
        .where(eq(ChapterSummaryTable.chapter_id, rc.chapter_id))
        .get()
      if (summary && summary.source_fingerprint === computeFingerprint(chapter.content)) {
        staleChapters.push(rc.id)
      }
    }

    if (staleChapters.length > 0) {
      withTransaction(db, (tx) => {
        const now = Date.now()
        for (const rcId of staleChapters) {
          tx.update(UpgradeRunChapterTable)
            .set({ status: "synced", completed_at: now })
            .where(eq(UpgradeRunChapterTable.id, rcId))
            .run()
        }
        // 若全部章节已 synced/terminal，标记 run 为 terminal
        const remaining = tx
          .select({ status: UpgradeRunChapterTable.status })
          .from(UpgradeRunChapterTable)
          .where(eq(UpgradeRunChapterTable.run_id, activeRun.id))
          .all()
        const allDone = remaining.every((c) => c.status === "synced" || c.status === "terminal")
        if (allDone) {
          tx.update(UpgradeRunTable)
            .set({ status: "terminal", updated_at: now })
            .where(eq(UpgradeRunTable.id, activeRun.id))
            .run()
        }
      })
    }

    // 反向脱节自愈：run_chapter 等待消费（pending/running）但队列没有 pending 条目
    // （failed 已消费终结、skipped 是被取代幽灵）→ run 记账与消费侧脱节，补入队恢复续跑。
    // terminal 章节不触碰（用户显式重试语义）；队列无消费中中间态，有 pending 即不触发，天然避开在跑条目
    const strandedChapterIds: string[] = []
    for (const rc of runChapters) {
      if (rc.status !== "pending" && rc.status !== "running") continue
      const pendingEntry = db
        .select({ id: ManualEditSyncQueueTable.id })
        .from(ManualEditSyncQueueTable)
        .where(
          and(
            eq(ManualEditSyncQueueTable.novel_id, novelID),
            eq(ManualEditSyncQueueTable.entity, "chapter"),
            eq(ManualEditSyncQueueTable.entity_id, rc.chapter_id),
            eq(ManualEditSyncQueueTable.status, "pending"),
          ),
        )
        .get()
      if (!pendingEntry) strandedChapterIds.push(rc.chapter_id)
    }

    if (strandedChapterIds.length > 0) {
      withTransaction(db, (tx) => {
        for (const chapterId of strandedChapterIds) {
          const chapter = tx
            .select({ content_fingerprint: ChapterTable.content_fingerprint })
            .from(ChapterTable)
            .where(eq(ChapterTable.id, chapterId))
            .get()
          if (!chapter) continue
          enqueueManualEditSyncTx(tx, {
            novelId: novelID,
            entity: "chapter",
            entityId: chapterId,
            field: "content",
            category: "creative_fact",
            sourceFingerprint: chapter.content_fingerprint,
            source: "upgrade",
          })
        }
      })
    }
    return
  }

  // 查所有非 synced 队列条目（不限 source）
  const orphanEntries = db
    .select()
    .from(ManualEditSyncQueueTable)
    .where(
      and(
        eq(ManualEditSyncQueueTable.novel_id, novelID),
        inArray(ManualEditSyncQueueTable.status, ["pending", "failed", "skipped"]),
      ),
    )
    .all()

  if (orphanEntries.length === 0) return

  // 按 chapter_id 分组
  const byChapter = new Map<string, typeof orphanEntries>()
  for (const entry of orphanEntries) {
    const chapterId = entry.entity_id
    if (!chapterId) continue
    if (!byChapter.has(chapterId)) byChapter.set(chapterId, [])
    byChapter.get(chapterId)!.push(entry)
  }

  // 判定每章状态
  const toAbsorb: string[] = [] // 收编为 synced
  const toPending: string[] = [] // 纳入新建 run
  for (const [chapterId, entries] of byChapter) {
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
    if (!chapter) continue
    const summary = db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, chapterId)).get()
    const currentFp = computeFingerprint(chapter.content)
    const isSynced = summary && summary.source_fingerprint === currentFp
    const hasPendingOrFailed = entries.some((e) => e.status === "pending" || e.status === "failed")

    if (isSynced) {
      toAbsorb.push(chapterId)
    } else if (hasPendingOrFailed) {
      toPending.push(chapterId)
    }
    // 只有 skipped 条目且指纹不一致：不吸收（真正的幽灵）
  }

  if (toAbsorb.length === 0 && toPending.length === 0) return

  withTransaction(db, (tx) => {
    if (toAbsorb.length > 0) {
      // 收编为已完成：创建 terminal run，章节状态为 synced
      const runId = createUpgradeRunTx(tx, novelID, [])
      tx.update(UpgradeRunTable)
        .set({ status: "terminal", updated_at: Date.now() })
        .where(eq(UpgradeRunTable.id, runId))
        .run()
      for (const chapterId of toAbsorb) {
        tx.insert(UpgradeRunChapterTable)
          .values({
            id: crypto.randomUUID(),
            run_id: runId,
            chapter_id: chapterId,
            status: "synced",
            completed_at: Date.now(),
          })
          .run()
        // 同步把对应章节的孤儿条目标记为 synced，防止下次对账重复收编
        tx.update(ManualEditSyncQueueTable)
          .set({ status: "synced", updated_at: Date.now() })
          .where(
            and(
              eq(ManualEditSyncQueueTable.novel_id, novelID),
              eq(ManualEditSyncQueueTable.entity_id, chapterId),
              inArray(ManualEditSyncQueueTable.status, ["pending", "failed", "skipped"]),
            ),
          )
          .run()
      }
    }
    if (toPending.length > 0) {
      createUpgradeRunTx(tx, novelID, toPending)
      // 同事务恢复队列消费（按来源指纹去重：同指纹 failed 重置 pending），
      // 使 run 目标章节与队列在途条目原子一致，避免 run 记账但 worker 无活可干的脱节卡死
      for (const chapterId of toPending) {
        const chapter = tx
          .select({ content_fingerprint: ChapterTable.content_fingerprint })
          .from(ChapterTable)
          .where(eq(ChapterTable.id, chapterId))
          .get()
        if (!chapter) continue
        enqueueManualEditSyncTx(tx, {
          novelId: novelID,
          entity: "chapter",
          entityId: chapterId,
          field: "content",
          category: "creative_fact",
          sourceFingerprint: chapter.content_fingerprint,
          source: "upgrade",
        })
      }
    }
  })
}

export function upgradeStartEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // Phase 1 + run 创建在同一事务（upgrade-reliability：run 是升级的唯一事实源）
    const phase1 = yield* Effect.promise(() => Promise.resolve(runDeterministicUpgrade(db, novelID)))
    // Phase 2 目标章节：缺指纹摘要的章节 + 有归属章的 legacy 主轴条目
    const staleSummaries = db
      .select({ chapter_id: ChapterTable.id })
      .from(ChapterTable)
      .leftJoin(ChapterSummaryTable, eq(ChapterTable.id, ChapterSummaryTable.chapter_id))
      .where(
        and(
          eq(ChapterTable.novel_id, novelID),
          or(ne(ChapterTable.content, ""), isNotNull(ChapterSummaryTable.id)),
          or(isNull(ChapterSummaryTable.id), isNull(ChapterSummaryTable.source_fingerprint)),
        ),
      )
      .all()
    const legacyEntries = db
      .select({ chapter_id: StorySpineEntryTable.chapter_id })
      .from(StorySpineEntryTable)
      .where(and(eq(StorySpineEntryTable.novel_id, novelID), eq(StorySpineEntryTable.status, "legacy")))
      .all()
    const chapterIdSet = new Set<string>()
    for (const row of staleSummaries) if (row.chapter_id) chapterIdSet.add(row.chapter_id)
    for (const row of legacyEntries) if (row.chapter_id) chapterIdSet.add(row.chapter_id)
    // 仅收编已有 Phase 1 基线指纹的章节
    const targetChapterIds: string[] = []
    for (const chapterId of chapterIdSet) {
      const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
      if (!chapter || !chapter.content_fingerprint) continue
      targetChapterIds.push(chapterId)
    }
    // 已有活跃 run 时并入目标集合，不创建第二个并发 run
    const existingRun = yield* Effect.promise(() => getActiveUpgradeRun(novelID, directory))
    if (existingRun) {
      const existingChapters = db
        .select({ chapter_id: UpgradeRunChapterTable.chapter_id })
        .from(UpgradeRunChapterTable)
        .where(eq(UpgradeRunChapterTable.run_id, existingRun.id))
        .all()
      const existingSet = new Set(existingChapters.map((r) => r.chapter_id))
      const newChapters = targetChapterIds.filter((id) => !existingSet.has(id))
      if (newChapters.length > 0) {
        withTransaction(db, (tx) => {
          for (const chapterId of newChapters) {
            tx.insert(UpgradeRunChapterTable)
              .values({ id: crypto.randomUUID(), run_id: existingRun.id, chapter_id: chapterId, status: "pending" })
              .run()
          }
        })
      }
    } else if (targetChapterIds.length > 0) {
      withTransaction(db, (tx) => {
        createUpgradeRunTx(tx, novelID, targetChapterIds)
      })
    }
    // Phase 2：批量入队 observer 重建
    let queuedChapters = 0
    for (const chapterId of targetChapterIds) {
      const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
      if (!chapter) continue
      const result = yield* Effect.promise(() =>
        Promise.resolve(enqueueManualEditSync(
          {
            novelId: novelID,
            entity: "chapter",
            entityId: chapterId,
            field: "content",
            category: "creative_fact",
            sourceFingerprint: chapter.content_fingerprint,
            source: "upgrade",
          },
          directory,
        )),
      )
      if (result.queued) queuedChapters++
    }
    // Phase 3：章节入队后追加书籍级续写基线蒸馏与技法性质重判（按入队顺序最后消费）
    const pendingTasks = yield* Effect.promise(() => listPendingUpgradeTasks(db, novelID))
    const needsBaseline = pendingTasks.some((t) => t.target === "continuation_baseline" || t.target === "technique_scope")
    let queuedBaseline = false
    if (needsBaseline) {
      const baselineResult = yield* Effect.promise(() =>
        Promise.resolve(
          enqueueManualEditSync(
            {
              novelId: novelID,
              entity: BOOK_BASELINE_ENTITY,
              entityId: novelID,
              field: BOOK_BASELINE_FIELD,
              category: "creative_fact",
              sourceFingerprint: computeFingerprint(targetChapterIds.join("|") + ":" + Date.now()),
              source: "upgrade",
            },
            directory,
          ),
        ),
      )
      queuedBaseline = baselineResult.queued
    }
    return { phase1, queuedChapters, queuedBaseline }
  })
}

export function upgradeProgressEndpoint(novelID: string, directory: string, deps?: { getWorkerLastPollAt?: () => number | null }) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // 优先从活跃 run 聚合（upgrade-reliability）
    const activeRun = yield* Effect.promise(() => getActiveUpgradeRun(novelID, directory))
    if (activeRun) {
      return yield* Effect.promise(() => aggregateProgressFromRun(db, activeRun.id, deps))
    }
    // 无活跃 run：回退旧逻辑（兼容尚未对账的存量书）
    const entries = yield* Effect.promise(() => Promise.resolve(storeQuerySyncStatus(novelID, { source: "upgrade", includeSynced: true }, directory)))
    let synced = 0
    let pending = 0
    let failed = 0
    const failures: Array<{ entryId: string; chapterId: string; reason: string }> = []
    for (const row of entries) {
      if (row.status === "synced") synced++
      else if (row.status === "failed") {
        failed++
        failures.push({ entryId: row.id, chapterId: row.entity_id ?? "", reason: row.failure_reason ?? "未知原因" })
      } else if (row.status === "pending") pending++
    }
    return { synced, pending, failed, total: entries.length, failures }
  })
}

/** 从活跃 run 的 run_chapter 聚合进度（upgrade-reliability D4）。 */
async function aggregateProgressFromRun(
  db: ReturnType<typeof getDb>,
  runId: string,
  deps?: { getWorkerLastPollAt?: () => number | null },
) {
  const runChapters = db
    .select()
    .from(UpgradeRunChapterTable)
    .where(eq(UpgradeRunChapterTable.run_id, runId))
    .all()

  let synced = 0
  let pending = 0
  let failed = 0
  let running = 0
  let waitingRetry = 0
  let currentChapterId: string | undefined
  let currentChapterStartedAt: number | undefined
  const failures: Array<{
    entryId: string
    chapterId: string
    reason: string
    failureClass?: string
    failureMessage?: string
    failureAction?: string
    failureDetail?: string
  }> = []
  const waitingRetryList: Array<{ chapterId: string; resumeAt: number }> = []

  for (const rc of runChapters) {
    if (rc.status === "synced") synced++
    else if (rc.status === "pending") pending++
    else if (rc.status === "running") {
      running++
      currentChapterId = rc.chapter_id
      currentChapterStartedAt = rc.started_at ?? undefined
    } else if (rc.status === "waiting_retry") {
      waitingRetry++
      if (rc.resume_at) waitingRetryList.push({ chapterId: rc.chapter_id, resumeAt: rc.resume_at })
    } else if (rc.status === "terminal") {
      failed++
      failures.push({
        entryId: rc.queue_entry_id ?? "",
        chapterId: rc.chapter_id,
        reason: rc.failure_message ?? "未知原因",
        failureClass: rc.failure_class ?? undefined,
        failureMessage: rc.failure_message ?? undefined,
        failureAction: rc.failure_action ?? undefined,
        failureDetail: rc.failure_detail ?? undefined,
      })
    }
  }

  // Phase 3 书籍级基线条目纳入进度：章节全部 synced 后若基线仍在途，横幅保持 running
  const novelId = runChapters[0]?.chapter_id
    ? db.select({ novel_id: ChapterTable.novel_id }).from(ChapterTable).where(eq(ChapterTable.id, runChapters[0].chapter_id)).get()?.novel_id
    : db.select({ novel_id: UpgradeRunTable.novel_id }).from(UpgradeRunTable).where(eq(UpgradeRunTable.id, runId)).get()?.novel_id
  const baselineEntry = novelId
    ? db
        .select()
        .from(ManualEditSyncQueueTable)
        .where(
          and(
            eq(ManualEditSyncQueueTable.novel_id, novelId),
            eq(ManualEditSyncQueueTable.entity, BOOK_BASELINE_ENTITY),
            inArray(ManualEditSyncQueueTable.field, [BOOK_BASELINE_FIELD, TECHNIQUE_SCOPE_FIELD]),
            eq(ManualEditSyncQueueTable.source, "upgrade"),
            ne(ManualEditSyncQueueTable.status, "skipped"),
          ),
        )
        .orderBy(desc(ManualEditSyncQueueTable.created_at))
        .limit(1)
        .get()
    : undefined
  const baselinePending = baselineEntry !== undefined && baselineEntry.status !== "synced"
  if (baselineEntry && baselinePending) {
    if (baselineEntry.status === "failed") {
      failed++
      failures.push({
        entryId: baselineEntry.id,
        chapterId: novelId ?? "",
        reason: baselineEntry.failure_reason ?? "续写基线蒸馏失败",
      })
    } else {
      pending++
    }
  }

  const total = runChapters.length + (baselinePending ? 1 : 0)
  // ETA：按已同步速率推算剩余时间
  let etaMs: number | undefined
  const run = db.select().from(UpgradeRunTable).where(eq(UpgradeRunTable.id, runId)).get()
  if (run && synced > 0 && run.activated_at) {
    const elapsed = Date.now() - run.activated_at
    const avgPerChapter = elapsed / synced
    const remaining = total - synced
    etaMs = Math.round(avgPerChapter * remaining)
  }

  // worker 活性信号：server 不能依赖 opennovel（依赖方向），通过可选注入获取
  const workerLastPollAt = deps?.getWorkerLastPollAt?.() ?? undefined

  return {
    synced,
    pending,
    failed,
    total,
    failures,
    running,
    waitingRetry,
    currentChapterId,
    currentChapterStartedAt,
    workerLastPollAt,
    etaMs,
    waitingRetryList,
    baselinePending,
  }
}

export function upgradePauseEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // upgrade-reliability：闸门语义并入 upgrade_run.status，废弃 upgrade_state
    const activeRun = yield* Effect.promise(() => getActiveUpgradeRun(novelID, directory))
    if (activeRun) {
      const now = Date.now()
      db.update(UpgradeRunTable)
        .set({ status: "paused", paused_at: now, updated_at: now })
        .where(eq(UpgradeRunTable.id, activeRun.id))
        .run()
    }
    return { gate: "paused" as const }
  })
}

export function upgradeResumeEndpoint(novelID: string, directory: string) {
  return Effect.gen(function* () {
    const db = getDb(directory)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelID)).get()
    if (!novel) yield* Effect.fail(novelNotFound(novelID))
    // 把 paused run 恢复为 active；无活跃 run 时 no-op
    const allRuns = db
      .select()
      .from(UpgradeRunTable)
      .where(eq(UpgradeRunTable.novel_id, novelID))
      .orderBy(UpgradeRunTable.created_at)
      .all()
    const pausedRun = allRuns.find((r) => r.status === "paused")
    if (pausedRun) {
      const now = Date.now()
      db.update(UpgradeRunTable)
        .set({ status: "active", activated_at: now, updated_at: now })
        .where(eq(UpgradeRunTable.id, pausedRun.id))
        .run()
    }
    return { gate: "open" as const }
  })
}
