import { Schema } from "effect"
import { optional } from "./schema"
import { NonNegativeInt, PositiveInt } from "./schema"

export const Genre = Schema.Literals(["玄幻", "都市", "仙侠", "历史", "科幻", "悬疑", "言情", "游戏"])
export type Genre = typeof Genre.Type

export const Novel = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  genre: Genre,
  synopsis: Schema.String,
  status: Schema.String,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
  contentNature: Schema.String,
}).annotate({ identifier: "Novel.Novel" })
export interface Novel extends Schema.Schema.Type<typeof Novel> {}

export const NovelStats = Schema.Struct({
  chapterCount: NonNegativeInt,
  volumeCount: NonNegativeInt,
  characterCount: NonNegativeInt,
  wordCount: NonNegativeInt,
}).annotate({ identifier: "Novel.NovelStats" })
export interface NovelStats extends Schema.Schema.Type<typeof NovelStats> {}

export const NovelDetail = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  genre: Genre,
  synopsis: Schema.String,
  status: Schema.String,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
  contentNature: Schema.String,
  styleGuide: Schema.suspend(() => StyleGuide),
  stats: NovelStats,
}).annotate({ identifier: "Novel.NovelDetail" })
export interface NovelDetail extends Schema.Schema.Type<typeof NovelDetail> {}

export const Volume = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  order: NonNegativeInt,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.Volume" })
export interface Volume extends Schema.Schema.Type<typeof Volume> {}

export const VolumeSummary = Schema.Struct({
  id: Schema.String,
  volumeId: Schema.String,
  summary: Schema.String,
  charActive: Schema.Array(Schema.String),
  charDormant: Schema.Array(Schema.String),
  threadsOpen: Schema.Array(Schema.String),
  threadsClosed: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.VolumeSummary" })
export interface VolumeSummary extends Schema.Schema.Type<typeof VolumeSummary> {}

/** AI 拆章清洗偏差超限回退后的待补清洗摘要（ai-split-draft-protocol D5） */
export const SplitCleaningPending = Schema.Struct({
  reason: Schema.String,
  rawWordCount: NonNegativeInt,
  cleanedWordCount: optional(NonNegativeInt),
  fallbackHash: Schema.String,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.SplitCleaningPending" })
export interface SplitCleaningPending extends Schema.Schema.Type<typeof SplitCleaningPending> {}

export const Chapter = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  volumeId: optional(Schema.String),
  title: Schema.String,
  order: NonNegativeInt,
  status: Schema.String,
  wordCount: NonNegativeInt,
  splitCleaningPending: optional(SplitCleaningPending),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.Chapter" })
export interface Chapter extends Schema.Schema.Type<typeof Chapter> {}

export const ChapterDetail = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  volumeId: optional(Schema.String),
  title: Schema.String,
  order: NonNegativeInt,
  status: Schema.String,
  wordCount: NonNegativeInt,
  splitCleaningPending: optional(SplitCleaningPending),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
  content: Schema.String,
}).annotate({ identifier: "Novel.ChapterDetail" })
export interface ChapterDetail extends Schema.Schema.Type<typeof ChapterDetail> {}

export const ChapterVersion = Schema.Struct({
  id: Schema.String,
  chapterId: Schema.String,
  version: PositiveInt,
  content: Schema.String,
  wordCount: NonNegativeInt,
  createdAt: Schema.Int,
  createdBy: Schema.String,
}).annotate({ identifier: "Novel.ChapterVersion" })
export interface ChapterVersion extends Schema.Schema.Type<typeof ChapterVersion> {}

export const ReviewDimension = Schema.Struct({
  dimension: Schema.String,
  status: Schema.Literals(["PASS", "WARN", "FAIL"]),
  detail: Schema.String,
  evidence: optional(Schema.String),
}).annotate({ identifier: "Novel.ReviewDimension" })
export interface ReviewDimension extends Schema.Schema.Type<typeof ReviewDimension> {}

export const ChapterReview = Schema.Struct({
  id: Schema.String,
  chapterId: Schema.String,
  round: PositiveInt,
  source: Schema.Literals(["deterministic", "auditor", "human"]),
  overall: Schema.Literals(["PASS", "WARN", "FAIL"]),
  passCount: NonNegativeInt,
  warnCount: NonNegativeInt,
  failCount: NonNegativeInt,
  dimensions: Schema.Array(ReviewDimension),
  summary: Schema.String,
  sessionId: optional(Schema.String),
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.ChapterReview" })
export interface ChapterReview extends Schema.Schema.Type<typeof ChapterReview> {}

/** 角色定制档案（character-profile）：结构化对象，空档案为空对象，杜绝双层 JSON 编码 */
export const CharacterProfile = Schema.Struct({
  appearance: optional(Schema.String),
  speech: optional(Schema.String),
  tone: optional(Schema.String),
  personality: optional(Schema.String),
  mannerism: optional(Schema.String),
  extensions: optional(Schema.Record(Schema.String, Schema.String)),
}).annotate({ identifier: "Novel.CharacterProfile" })
export interface CharacterProfile extends Schema.Schema.Type<typeof CharacterProfile> {}

export const Character = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  name: Schema.String,
  role: Schema.String,
  description: Schema.String,
  status: Schema.String,
  profile: CharacterProfile,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.Character" })
export interface Character extends Schema.Schema.Type<typeof Character> {}

export const CharacterState = Schema.Struct({
  id: Schema.String,
  characterId: Schema.String,
  chapterId: Schema.String,
  active: Schema.Int,
  location: optional(Schema.String),
  mood: optional(Schema.String),
  summary: optional(Schema.String),
}).annotate({ identifier: "Novel.CharacterState" })
export interface CharacterState extends Schema.Schema.Type<typeof CharacterState> {}

export const Relationship = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  charAId: Schema.String,
  charBId: Schema.String,
  type: Schema.String,
  description: Schema.String,
}).annotate({ identifier: "Novel.Relationship" })
export interface Relationship extends Schema.Schema.Type<typeof Relationship> {}

export const PlotThread = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.String,
  description: Schema.String,
  createdAt: Schema.Int,
  closedAt: optional(Schema.Int),
}).annotate({ identifier: "Novel.PlotThread" })
export interface PlotThread extends Schema.Schema.Type<typeof PlotThread> {}

export const Foreshadowing = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  plantedChapterId: optional(Schema.String),
  resolvedChapterId: optional(Schema.String),
  content: Schema.String,
  state: Schema.String,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.Foreshadowing" })
export interface Foreshadowing extends Schema.Schema.Type<typeof Foreshadowing> {}

export const WorldEntry = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  category: Schema.String,
  title: Schema.String,
  content: Schema.String,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.WorldEntry" })
export interface WorldEntry extends Schema.Schema.Type<typeof WorldEntry> {}

export const StyleGuide = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  rules: Schema.Record(Schema.String, Schema.String),
  tone: Schema.String,
  pov: Schema.String,
  tense: Schema.String,
}).annotate({ identifier: "Novel.StyleGuide" })
export interface StyleGuide extends Schema.Schema.Type<typeof StyleGuide> {}

export const Soul = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  content: Schema.String,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.Soul" })
export interface Soul extends Schema.Schema.Type<typeof Soul> {}

export const TensionPoint = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  chapterNumber: PositiveInt,
  level: Schema.Number,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.TensionPoint" })
export interface TensionPoint extends Schema.Schema.Type<typeof TensionPoint> {}

export const HookRotation = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  hookType: Schema.String,
  chapterId: optional(Schema.String),
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.HookRotation" })
export interface HookRotation extends Schema.Schema.Type<typeof HookRotation> {}

export const AiChapterSummary = Schema.Struct({
  chapterId: Schema.String,
  chapterOrder: NonNegativeInt,
  title: Schema.String,
  summary: Schema.String,
  keyEvents: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.AiChapterSummary" })
export interface AiChapterSummary extends Schema.Schema.Type<typeof AiChapterSummary> {}

export const AiHookRecord = Schema.Struct({
  id: Schema.String,
  hookType: Schema.String,
  chapterId: Schema.NullOr(Schema.String),
  chapterOrder: Schema.NullOr(NonNegativeInt),
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.AiHookRecord" })
export interface AiHookRecord extends Schema.Schema.Type<typeof AiHookRecord> {}

export const AiHookRotation = Schema.Struct({
  records: Schema.Array(AiHookRecord),
  counts: Schema.Record(Schema.String, NonNegativeInt),
  warning: Schema.String,
}).annotate({ identifier: "Novel.AiHookRotation" })
export interface AiHookRotation extends Schema.Schema.Type<typeof AiHookRotation> {}

export const AiVolumeSummary = Schema.Struct({
  volumeId: Schema.String,
  volumeOrder: NonNegativeInt,
  volumeTitle: Schema.String,
  summary: Schema.String,
  charActive: Schema.Array(Schema.String),
  charDormant: Schema.Array(Schema.String),
  threadsOpen: Schema.Array(Schema.String),
  threadsClosed: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.AiVolumeSummary" })
export interface AiVolumeSummary extends Schema.Schema.Type<typeof AiVolumeSummary> {}

export const AiSegmentSummary = Schema.Struct({
  startChapter: NonNegativeInt,
  endChapter: NonNegativeInt,
  summary: Schema.String,
}).annotate({ identifier: "Novel.AiSegmentSummary" })
export interface AiSegmentSummary extends Schema.Schema.Type<typeof AiSegmentSummary> {}

export const AiArtifacts = Schema.Struct({
  chapterSummaries: Schema.Array(AiChapterSummary),
  hookRotation: AiHookRotation,
  volumeSummaries: Schema.Array(AiVolumeSummary),
  segmentSummaries: Schema.Array(AiSegmentSummary),
}).annotate({ identifier: "Novel.AiArtifacts" })
export interface AiArtifacts extends Schema.Schema.Type<typeof AiArtifacts> {}

export interface _OutlineNode {
  readonly id: string
  readonly type: "master" | "volume" | "chapter"
  readonly title: string
  readonly content?: string
  readonly children: ReadonlyArray<_OutlineNode>
}

export const OutlineNode: Schema.Schema<_OutlineNode> = Schema.Struct({
  id: Schema.String,
  type: Schema.Literals(["master", "volume", "chapter"]),
  title: Schema.String,
  content: optional(Schema.String),
  children: Schema.Array(Schema.suspend(() => OutlineNode as any)),
}).annotate({ identifier: "Novel.OutlineNode" })
export interface OutlineNode extends Schema.Schema.Type<typeof OutlineNode> {}

export const OutlineBundle = Schema.Struct({
  master: Schema.String,
  volumes: Schema.Array(
    Schema.Struct({
      volumeId: Schema.String,
      markdown: Schema.String,
    }),
  ),
  chapters: Schema.Array(
    Schema.Struct({
      chapterId: Schema.String,
      markdown: Schema.String,
    }),
  ),
}).annotate({ identifier: "Novel.OutlineBundle" })
export interface OutlineBundle extends Schema.Schema.Type<typeof OutlineBundle> {}

export const OutlineUpdateInput = Schema.Struct({
  section: Schema.Literals(["master", "volume", "chapter"]),
  id: optional(Schema.String),
  markdown: Schema.String,
}).annotate({ identifier: "Novel.OutlineUpdateInput" })
export interface OutlineUpdateInput extends Schema.Schema.Type<typeof OutlineUpdateInput> {}

export const ExportFormat = Schema.Literals(["markdown", "epub", "txt"]).annotate({
  identifier: "Novel.ExportFormat",
})
export type ExportFormat = typeof ExportFormat.Type

export const ExportEncoding = Schema.Literals(["utf8", "base64"]).annotate({
  identifier: "Novel.ExportEncoding",
})
export type ExportEncoding = typeof ExportEncoding.Type

export const NovelExport = Schema.Struct({
  filename: Schema.String,
  content: Schema.String,
  encoding: optional(ExportEncoding),
}).annotate({ identifier: "Novel.NovelExport" })
export interface NovelExport extends Schema.Schema.Type<typeof NovelExport> {}

export const CreateVolumeInput = Schema.Struct({
  title: Schema.String,
  summary: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateVolumeInput" })
export interface CreateVolumeInput extends Schema.Schema.Type<typeof CreateVolumeInput> {}

export const UpdateVolumeInput = Schema.Struct({
  title: optional(Schema.String),
  summary: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateVolumeInput" })
export interface UpdateVolumeInput extends Schema.Schema.Type<typeof UpdateVolumeInput> {}

export const RestoreVersionInput = Schema.Struct({
  version: PositiveInt,
}).annotate({ identifier: "Novel.RestoreVersionInput" })
export interface RestoreVersionInput extends Schema.Schema.Type<typeof RestoreVersionInput> {}

export const MoveChapterInput = Schema.Struct({
  action: Schema.Literals(["up", "down", "to-volume"]),
  volumeId: optional(Schema.String),
}).annotate({ identifier: "Novel.MoveChapterInput" })
export interface MoveChapterInput extends Schema.Schema.Type<typeof MoveChapterInput> {}

export const UpdateChapterInput = Schema.Struct({
  title: optional(Schema.String),
  status: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateChapterInput" })
export interface UpdateChapterInput extends Schema.Schema.Type<typeof UpdateChapterInput> {}

export const CreateRelationshipInput = Schema.Struct({
  charAId: Schema.String,
  charBId: Schema.String,
  type: Schema.String,
  description: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateRelationshipInput" })
export interface CreateRelationshipInput extends Schema.Schema.Type<typeof CreateRelationshipInput> {}

export const UpdateRelationshipInput = Schema.Struct({
  type: optional(Schema.String),
  description: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateRelationshipInput" })
export interface UpdateRelationshipInput extends Schema.Schema.Type<typeof UpdateRelationshipInput> {}

export const CreateCharacterStateInput = Schema.Struct({
  chapterId: Schema.String,
  place: optional(Schema.String),
  mood: optional(Schema.String),
  summary: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateCharacterStateInput" })
export interface CreateCharacterStateInput extends Schema.Schema.Type<typeof CreateCharacterStateInput> {}

export const UpdateCharacterStateInput = Schema.Struct({
  active: optional(Schema.Int),
  place: optional(Schema.String),
  mood: optional(Schema.String),
  summary: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateCharacterStateInput" })
export interface UpdateCharacterStateInput extends Schema.Schema.Type<typeof UpdateCharacterStateInput> {}

export const UpdateStyleGuideInput = Schema.Struct({
  tone: optional(Schema.String),
  pov: optional(Schema.String),
  tense: optional(Schema.String),
  rules: optional(Schema.Record(Schema.String, Schema.String)),
}).annotate({ identifier: "Novel.UpdateStyleGuideInput" })
export interface UpdateStyleGuideInput extends Schema.Schema.Type<typeof UpdateStyleGuideInput> {}

export const UpdateSoulInput = Schema.Struct({
  content: Schema.String,
}).annotate({ identifier: "Novel.UpdateSoulInput" })
export interface UpdateSoulInput extends Schema.Schema.Type<typeof UpdateSoulInput> {}

export const NovelSearchResult = Schema.Struct({
  chapterId: Schema.String,
  title: Schema.String,
  order: Schema.Int,
  volumeId: optional(Schema.String),
  snippet: Schema.String,
}).annotate({ identifier: "Novel.NovelSearchResult" })
export interface NovelSearchResult extends Schema.Schema.Type<typeof NovelSearchResult> {}

export const CreateNovelInput = Schema.Struct({
  title: Schema.String,
  genre: Genre,
  synopsis: Schema.String,
  contentNature: optional(Schema.Literals(["general", "adult"])),
}).annotate({ identifier: "Novel.CreateNovelInput" })
export interface CreateNovelInput extends Schema.Schema.Type<typeof CreateNovelInput> {}

export const UpdateChapterContentInput = Schema.Struct({
  content: Schema.String,
}).annotate({ identifier: "Novel.UpdateChapterContentInput" })
export interface UpdateChapterContentInput extends Schema.Schema.Type<typeof UpdateChapterContentInput> {}

export const ApprovalInput = Schema.Struct({
  action: Schema.Literals(["approve", "reject"]),
  comment: optional(Schema.String),
}).annotate({ identifier: "Novel.ApprovalInput" })
export interface ApprovalInput extends Schema.Schema.Type<typeof ApprovalInput> {}

export const BindSessionInput = Schema.Struct({
  sessionID: Schema.String,
}).annotate({ identifier: "Novel.BindSessionInput" })
export interface BindSessionInput extends Schema.Schema.Type<typeof BindSessionInput> {}

export const SessionBinding = Schema.Struct({
  sessionID: Schema.String,
  novelID: Schema.String,
  novelTitle: Schema.String,
}).annotate({ identifier: "Novel.SessionBinding" })
export interface SessionBinding extends Schema.Schema.Type<typeof SessionBinding> {}

export const WritingBatch = Schema.Struct({
  novelId: Schema.String,
  sessionId: Schema.String,
  startChapter: PositiveInt,
  total: PositiveInt,
  completed: NonNegativeInt,
  status: Schema.Literals(["running", "completed", "cancelled"]),
  interrupted: Schema.Boolean,
  createdAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
}).annotate({ identifier: "Novel.WritingBatch" })
export interface WritingBatch extends Schema.Schema.Type<typeof WritingBatch> {}

export const CreateChapterInput = Schema.Struct({
  title: Schema.String,
  volumeId: optional(Schema.String),
  order: optional(NonNegativeInt),
}).annotate({ identifier: "Novel.CreateChapterInput" })
export interface CreateChapterInput extends Schema.Schema.Type<typeof CreateChapterInput> {}

export const UpdateNovelInput = Schema.Struct({
  title: optional(Schema.String),
  synopsis: optional(Schema.String),
  genre: optional(Genre),
  contentNature: optional(Schema.Literals(["general", "adult"])),
}).annotate({ identifier: "Novel.UpdateNovelInput" })
export interface UpdateNovelInput extends Schema.Schema.Type<typeof UpdateNovelInput> {}

export const CreateCharacterInput = Schema.Struct({
  name: Schema.String,
  role: optional(Schema.String),
  description: optional(Schema.String),
  profile: optional(CharacterProfile),
}).annotate({ identifier: "Novel.CreateCharacterInput" })
export interface CreateCharacterInput extends Schema.Schema.Type<typeof CreateCharacterInput> {}

export const UpdateCharacterInput = Schema.Struct({
  name: optional(Schema.String),
  role: optional(Schema.String),
  description: optional(Schema.String),
  status: optional(Schema.String),
  profile: optional(CharacterProfile),
}).annotate({ identifier: "Novel.UpdateCharacterInput" })
export interface UpdateCharacterInput extends Schema.Schema.Type<typeof UpdateCharacterInput> {}

export const CreateTensionPointInput = Schema.Struct({
  chapterNumber: PositiveInt,
  level: Schema.Number,
}).annotate({ identifier: "Novel.CreateTensionPointInput" })
export interface CreateTensionPointInput extends Schema.Schema.Type<typeof CreateTensionPointInput> {}

export const UpdateTensionPointInput = Schema.Struct({
  level: optional(Schema.Number),
}).annotate({ identifier: "Novel.UpdateTensionPointInput" })
export interface UpdateTensionPointInput extends Schema.Schema.Type<typeof UpdateTensionPointInput> {}

export const CreatePlotThreadInput = Schema.Struct({
  title: Schema.String,
  priority: optional(Schema.String),
  description: optional(Schema.String),
}).annotate({ identifier: "Novel.CreatePlotThreadInput" })
export interface CreatePlotThreadInput extends Schema.Schema.Type<typeof CreatePlotThreadInput> {}

export const UpdatePlotThreadInput = Schema.Struct({
  title: optional(Schema.String),
  status: optional(Schema.String),
  priority: optional(Schema.String),
  description: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdatePlotThreadInput" })
export interface UpdatePlotThreadInput extends Schema.Schema.Type<typeof UpdatePlotThreadInput> {}

export const CreateForeshadowingInput = Schema.Struct({
  content: Schema.String,
  plantedChapterId: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateForeshadowingInput" })
export interface CreateForeshadowingInput extends Schema.Schema.Type<typeof CreateForeshadowingInput> {}

export const UpdateForeshadowingInput = Schema.Struct({
  content: optional(Schema.String),
  state: optional(Schema.String),
  resolvedChapterId: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateForeshadowingInput" })
export interface UpdateForeshadowingInput extends Schema.Schema.Type<typeof UpdateForeshadowingInput> {}

export const CreateWorldEntryInput = Schema.Struct({
  category: Schema.String,
  title: Schema.String,
  content: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateWorldEntryInput" })
export interface CreateWorldEntryInput extends Schema.Schema.Type<typeof CreateWorldEntryInput> {}

export const UpdateWorldEntryInput = Schema.Struct({
  category: optional(Schema.String),
  title: optional(Schema.String),
  content: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateWorldEntryInput" })
export interface UpdateWorldEntryInput extends Schema.Schema.Type<typeof UpdateWorldEntryInput> {}

// ─── B/C 阶段：结构质量与协作体验 ───

export const StoryArc = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  arcType: Schema.Literals(["narrative", "character", "subplot"]),
  title: Schema.String,
  summary: Schema.String,
  status: Schema.Literals(["planned", "active", "completed", "abandoned"]),
  targetCharacterId: optional(Schema.String),
  plannedStartChapter: optional(Schema.NullOr(Schema.Int)),
  plannedEndChapter: optional(Schema.NullOr(Schema.Int)),
  actualStartChapter: optional(Schema.NullOr(Schema.Int)),
  actualEndChapter: optional(Schema.NullOr(Schema.Int)),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.StoryArc" })
export interface StoryArc extends Schema.Schema.Type<typeof StoryArc> {}

export const ArcBeat = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  arcId: Schema.String,
  chapterId: optional(Schema.NullOr(Schema.String)),
  chapterOrder: optional(Schema.NullOr(Schema.Int)),
  label: Schema.String,
  kind: Schema.Literals(["setup", "rising", "turn", "midpoint", "crisis", "climax", "resolution", "note"]),
  summary: Schema.String,
  status: Schema.Literals(["planned", "drafted", "reviewed"]),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.ArcBeat" })
export interface ArcBeat extends Schema.Schema.Type<typeof ArcBeat> {}

export const VolumeReview = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  volumeId: Schema.String,
  round: PositiveInt,
  overall: Schema.String,
  score: optional(Schema.NullOr(Schema.Number)),
  strengths: Schema.Array(Schema.String),
  weaknesses: Schema.Array(Schema.String),
  structure: Schema.Unknown,
  characterArcs: Schema.Array(Schema.Unknown),
  openThreads: Schema.Array(Schema.String),
  recommendations: Schema.Array(Schema.String),
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.VolumeReview" })
export interface VolumeReview extends Schema.Schema.Type<typeof VolumeReview> {}

export const EditorialReport = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  scopeType: Schema.String,
  scopeId: optional(Schema.NullOr(Schema.String)),
  summary: Schema.String,
  risks: Schema.Array(Schema.Unknown),
  recommendations: Schema.Array(Schema.String),
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.EditorialReport" })
export interface EditorialReport extends Schema.Schema.Type<typeof EditorialReport> {}

export const AnnotationTargetType = Schema.Literals(["chapter", "world_entry"])
export type AnnotationTargetType = typeof AnnotationTargetType.Type

export const Annotation = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  targetType: AnnotationTargetType,
  targetId: Schema.String,
  field: Schema.String,
  parentId: optional(Schema.NullOr(Schema.String)),
  source: Schema.Literals(["user", "ai"]),
  anchorType: Schema.Literals(["paragraph", "range", "chapter"]),
  paragraphIndex: optional(Schema.NullOr(Schema.Int)),
  startOffset: optional(Schema.NullOr(Schema.Int)),
  endOffset: optional(Schema.NullOr(Schema.Int)),
  endParagraphIndex: optional(Schema.NullOr(Schema.Int)),
  quote: Schema.String,
  comment: Schema.String,
  suggestedReplacement: optional(Schema.NullOr(Schema.String)),
  status: Schema.Literals(["open", "resolved", "wontfix", "applied"]),
  authorSessionId: optional(Schema.NullOr(Schema.String)),
  executionRoundId: optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.Annotation" })
export interface Annotation extends Schema.Schema.Type<typeof Annotation> {}

export const CanvasLayout = Schema.Struct({
  columns: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      x: Schema.Number,
      width: Schema.Number,
    }),
  ),
  cards: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      x: Schema.Number,
      y: Schema.Number,
      columnId: optional(Schema.NullOr(Schema.String)),
    }),
  ),
  viewport: optional(
    Schema.Struct({
      x: Schema.Number,
      y: Schema.Number,
      zoom: Schema.Number,
    }),
  ),
}).annotate({ identifier: "Novel.CanvasLayout" })
export interface CanvasLayout extends Schema.Schema.Type<typeof CanvasLayout> {}

export const StructureEditorData = Schema.Struct({
  volumes: Schema.Array(Volume),
  chapters: Schema.Array(Chapter),
  arcs: Schema.Array(StoryArc),
  beats: Schema.Array(ArcBeat),
  threads: Schema.Array(PlotThread),
  foreshadowing: Schema.Array(Foreshadowing),
  characters: Schema.Array(Character),
}).annotate({ identifier: "Novel.StructureEditorData" })
export interface StructureEditorData extends Schema.Schema.Type<typeof StructureEditorData> {}

// ─── Input types ───

export const CreateStoryArcInput = Schema.Struct({
  arcType: Schema.Literals(["narrative", "character", "subplot"]),
  title: Schema.String,
  summary: optional(Schema.String),
  status: optional(Schema.Literals(["planned", "active", "completed", "abandoned"])),
  targetCharacterId: optional(Schema.String),
  plannedStartChapter: optional(Schema.Int),
  plannedEndChapter: optional(Schema.Int),
}).annotate({ identifier: "Novel.CreateStoryArcInput" })
export interface CreateStoryArcInput extends Schema.Schema.Type<typeof CreateStoryArcInput> {}

export const UpdateStoryArcInput = Schema.Struct({
  title: optional(Schema.String),
  summary: optional(Schema.String),
  status: optional(Schema.Literals(["planned", "active", "completed", "abandoned"])),
  arcType: optional(Schema.Literals(["narrative", "character", "subplot"])),
  targetCharacterId: optional(Schema.String),
  plannedStartChapter: optional(Schema.Int),
  plannedEndChapter: optional(Schema.Int),
  actualStartChapter: optional(Schema.Int),
  actualEndChapter: optional(Schema.Int),
}).annotate({ identifier: "Novel.UpdateStoryArcInput" })
export interface UpdateStoryArcInput extends Schema.Schema.Type<typeof UpdateStoryArcInput> {}

export const CreateArcBeatInput = Schema.Struct({
  arcId: Schema.String,
  chapterId: optional(Schema.String),
  chapterOrder: optional(Schema.Int),
  label: Schema.String,
  kind: optional(Schema.Literals(["setup", "rising", "turn", "midpoint", "crisis", "climax", "resolution", "note"])),
  summary: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateArcBeatInput" })
export interface CreateArcBeatInput extends Schema.Schema.Type<typeof CreateArcBeatInput> {}

export const UpdateArcBeatInput = Schema.Struct({
  label: optional(Schema.String),
  kind: optional(Schema.Literals(["setup", "rising", "turn", "midpoint", "crisis", "climax", "resolution", "note"])),
  summary: optional(Schema.String),
  status: optional(Schema.Literals(["planned", "drafted", "reviewed"])),
  chapterId: optional(Schema.String),
  chapterOrder: optional(Schema.Int),
}).annotate({ identifier: "Novel.UpdateArcBeatInput" })
export interface UpdateArcBeatInput extends Schema.Schema.Type<typeof UpdateArcBeatInput> {}

export const CreateVolumeReviewInput = Schema.Struct({
  overall: Schema.String,
  score: optional(Schema.Number),
  strengths: optional(Schema.Array(Schema.String)),
  weaknesses: optional(Schema.Array(Schema.String)),
  structure: optional(Schema.Unknown),
  characterArcs: optional(Schema.Array(Schema.Unknown)),
  openThreads: optional(Schema.Array(Schema.String)),
  recommendations: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Novel.CreateVolumeReviewInput" })
export interface CreateVolumeReviewInput extends Schema.Schema.Type<typeof CreateVolumeReviewInput> {}

export const CreateEditorialReportInput = Schema.Struct({
  scopeType: optional(Schema.String),
  scopeId: optional(Schema.String),
  summary: optional(Schema.String),
  risks: optional(Schema.Array(Schema.Unknown)),
  recommendations: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Novel.CreateEditorialReportInput" })
export interface CreateEditorialReportInput extends Schema.Schema.Type<typeof CreateEditorialReportInput> {}

export const CreateAnnotationInput = Schema.Struct({
  targetType: AnnotationTargetType,
  targetId: Schema.String,
  field: Schema.String,
  parentId: optional(Schema.String),
  authorSessionId: optional(Schema.String),
  source: optional(Schema.Literals(["user", "ai"])),
  anchorType: optional(Schema.Literals(["paragraph", "range", "chapter"])),
  paragraphIndex: optional(Schema.Int),
  startOffset: optional(Schema.Int),
  endOffset: optional(Schema.Int),
  endParagraphIndex: optional(Schema.Int),
  quote: optional(Schema.String),
  comment: Schema.String,
  suggestedReplacement: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateAnnotationInput" })
export interface CreateAnnotationInput extends Schema.Schema.Type<typeof CreateAnnotationInput> {}

export const UpdateAnnotationInput = Schema.Struct({
  comment: optional(Schema.String),
  status: optional(Schema.Literals(["open", "resolved", "wontfix", "applied"])),
  suggestedReplacement: optional(Schema.String),
  quote: optional(Schema.String),
  executionRoundId: optional(Schema.NullOr(Schema.String)),
}).annotate({ identifier: "Novel.UpdateAnnotationInput" })
export interface UpdateAnnotationInput extends Schema.Schema.Type<typeof UpdateAnnotationInput> {}

export const ExecutionRoundStatus = Schema.Literals(["running", "completed", "failed", "interrupted"])
export type ExecutionRoundStatus = typeof ExecutionRoundStatus.Type

export const AnnotationExecutionSnapshot = Schema.Struct({
  id: Schema.String,
  paragraphIndex: optional(Schema.NullOr(Schema.Int)),
  startOffset: optional(Schema.NullOr(Schema.Int)),
  endOffset: optional(Schema.NullOr(Schema.Int)),
  endParagraphIndex: optional(Schema.NullOr(Schema.Int)),
  quote: Schema.String,
  status: Schema.Literals(["open", "resolved", "wontfix", "applied"]),
  comment: Schema.String,
  suggestedReplacement: optional(Schema.NullOr(Schema.String)),
}).annotate({ identifier: "Novel.AnnotationExecutionSnapshot" })
export interface AnnotationExecutionSnapshot extends Schema.Schema.Type<typeof AnnotationExecutionSnapshot> {}

export const AnnotationRound = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  targetType: AnnotationTargetType,
  targetId: Schema.String,
  promptSnapshot: Schema.String,
  status: ExecutionRoundStatus,
  annotationsSnapshot: Schema.Array(AnnotationExecutionSnapshot),
  resultSummary: Schema.String,
  resultRefId: optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.AnnotationRound" })
export interface AnnotationRound extends Schema.Schema.Type<typeof AnnotationRound> {}

export const CreateAnnotationRoundInput = Schema.Struct({
  targetType: AnnotationTargetType,
  targetId: Schema.String,
  promptSnapshot: optional(Schema.String),
  status: optional(ExecutionRoundStatus),
  annotationsSnapshot: Schema.Array(AnnotationExecutionSnapshot),
  resultSummary: optional(Schema.String),
}).annotate({ identifier: "Novel.CreateAnnotationRoundInput" })
export interface CreateAnnotationRoundInput extends Schema.Schema.Type<typeof CreateAnnotationRoundInput> {}

export const UpdateAnnotationRoundInput = Schema.Struct({
  status: optional(ExecutionRoundStatus),
  resultSummary: optional(Schema.String),
  resultRefId: optional(Schema.NullOr(Schema.String)),
  promptSnapshot: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateAnnotationRoundInput" })
export interface UpdateAnnotationRoundInput extends Schema.Schema.Type<typeof UpdateAnnotationRoundInput> {}

export const SettingOrganizationEntityType = Schema.Literals([
  "world_entry",
  "character",
  "relationship",
  "plot_thread",
  "foreshadowing",
])
export type SettingOrganizationEntityType = typeof SettingOrganizationEntityType.Type

export const SettingOrganizationIssueType = Schema.Literals([
  "nonstandard_category",
  "duplicate_title",
  "similar_title",
  "duplicate_identity",
  "empty_field",
  "long_single_paragraph",
  "markdown_syntax",
])
export type SettingOrganizationIssueType = typeof SettingOrganizationIssueType.Type

export const SettingOrganizationPlanFields = Schema.Struct({
  category: optional(Schema.String),
  title: optional(Schema.String),
  content: optional(Schema.String),
  name: optional(Schema.String),
  description: optional(Schema.String),
}).annotate({ identifier: "Novel.SettingOrganizationPlanFields" })
export interface SettingOrganizationPlanFields extends Schema.Schema.Type<typeof SettingOrganizationPlanFields> {}

export const SettingOrganizationIssue = Schema.Struct({
  issueId: Schema.String,
  type: SettingOrganizationIssueType,
  entityType: SettingOrganizationEntityType,
  entryIds: Schema.Array(Schema.String),
  evidence: Schema.String,
  suggestion: Schema.String,
}).annotate({ identifier: "Novel.SettingOrganizationIssue" })
export interface SettingOrganizationIssue extends Schema.Schema.Type<typeof SettingOrganizationIssue> {}

export const SettingOrganizationAnalyzeResult = Schema.Struct({
  scope: Schema.String,
  issues: Schema.Array(SettingOrganizationIssue),
  count: Schema.Int,
  suggestedPlanJson: optional(Schema.String),
}).annotate({ identifier: "Novel.SettingOrganizationAnalyzeResult" })
export interface SettingOrganizationAnalyzeResult extends Schema.Schema.Type<typeof SettingOrganizationAnalyzeResult> {}

export const SettingOrganizationPreview = Schema.Struct({
  index: Schema.Int,
  action: Schema.Literals(["update", "merge", "delete"]),
  entityType: SettingOrganizationEntityType,
  entryIds: Schema.Array(Schema.String),
  summary: Schema.String,
  fields: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Novel.SettingOrganizationPreview" })
export interface SettingOrganizationPreview extends Schema.Schema.Type<typeof SettingOrganizationPreview> {}

export const SettingOrganizationDryRunResult = Schema.Struct({
  valid: Schema.Boolean,
  planDigest: Schema.String,
  previews: Schema.Array(SettingOrganizationPreview),
  errors: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.SettingOrganizationDryRunResult" })
export interface SettingOrganizationDryRunResult extends Schema.Schema.Type<typeof SettingOrganizationDryRunResult> {}

export const SettingOrganizationOperationResult = Schema.Struct({
  index: Schema.Int,
  action: Schema.Literals(["update", "merge", "delete"]),
  entityType: SettingOrganizationEntityType,
  status: Schema.Literals(["success", "failed"]),
  entryIds: Schema.Array(Schema.String),
  changedFields: optional(Schema.Array(Schema.String)),
  historyCount: optional(Schema.Int),
  cascadeTasks: optional(Schema.Int),
  error: optional(Schema.String),
}).annotate({ identifier: "Novel.SettingOrganizationOperationResult" })
export interface SettingOrganizationOperationResult extends Schema.Schema.Type<typeof SettingOrganizationOperationResult> {}

export const SettingOrganizationRemainingOperation = Schema.Struct({
  index: Schema.Int,
  action: Schema.Literals(["update", "merge", "delete"]),
  entityType: SettingOrganizationEntityType,
  entryIds: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.SettingOrganizationRemainingOperation" })
export interface SettingOrganizationRemainingOperation extends Schema.Schema.Type<typeof SettingOrganizationRemainingOperation> {}

export const SettingOrganizationApplyResult = Schema.Struct({
  ok: Schema.Boolean,
  errors: Schema.Array(Schema.String),
  results: Schema.Array(SettingOrganizationOperationResult),
  remaining: Schema.Array(SettingOrganizationRemainingOperation),
}).annotate({ identifier: "Novel.SettingOrganizationApplyResult" })
export interface SettingOrganizationApplyResult extends Schema.Schema.Type<typeof SettingOrganizationApplyResult> {}

export const SettingOrganizationAnalyzeInput = Schema.Struct({
  scope: optional(
    Schema.Literals(["all", "world_entry", "character", "relationship", "plot_thread", "foreshadowing"]),
  ),
}).annotate({ identifier: "Novel.SettingOrganizationAnalyzeInput" })
export interface SettingOrganizationAnalyzeInput extends Schema.Schema.Type<typeof SettingOrganizationAnalyzeInput> {}

export const SettingOrganizationDryRunInput = Schema.Struct({
  planJson: Schema.String,
}).annotate({ identifier: "Novel.SettingOrganizationDryRunInput" })
export interface SettingOrganizationDryRunInput extends Schema.Schema.Type<typeof SettingOrganizationDryRunInput> {}

export const SettingOrganizationApplyInput = Schema.Struct({
  planJson: Schema.String,
  planDigest: Schema.String,
  confirmed: Schema.Boolean,
}).annotate({ identifier: "Novel.SettingOrganizationApplyInput" })
export interface SettingOrganizationApplyInput extends Schema.Schema.Type<typeof SettingOrganizationApplyInput> {}

// ─── 收件箱（setting-review-hub）：候选 / 冲突 / 暂存变更统一审阅契约 ───

export const ReviewInboxSource = Schema.Literals(["candidate", "conflict", "staged"])
export type ReviewInboxSource = typeof ReviewInboxSource.Type

export const ReviewInboxCounts = Schema.Struct({
  candidates: Schema.Int,
  conflicts: Schema.Int,
  staged: Schema.Int,
  total: Schema.Int,
}).annotate({ identifier: "Novel.ReviewInboxCounts" })
export interface ReviewInboxCounts extends Schema.Schema.Type<typeof ReviewInboxCounts> {}

export const ReviewInboxItem = Schema.Struct({
  id: Schema.String,
  source: ReviewInboxSource,
  /** candidate_type / conflict_kind / 暂存动作（update|merge|delete） */
  kind: Schema.String,
  title: Schema.String,
  targetId: Schema.NullOr(Schema.String),
  summary: Schema.String,
  evidence: Schema.String,
  /** 旧值 JSON（候选为空串） */
  before: Schema.String,
  /** 新值 JSON（候选为 payload，冲突未生成草案时为空串） */
  after: Schema.String,
  status: Schema.String,
  createdAt: Schema.Int,
  sourceChapterId: Schema.NullOr(Schema.String),
  reviewNote: Schema.String,
}).annotate({ identifier: "Novel.ReviewInboxItem" })
export interface ReviewInboxItem extends Schema.Schema.Type<typeof ReviewInboxItem> {}

export const ReviewInboxListResult = Schema.Struct({
  items: Schema.Array(ReviewInboxItem),
  total: Schema.Int,
  counts: ReviewInboxCounts,
}).annotate({ identifier: "Novel.ReviewInboxListResult" })
export interface ReviewInboxListResult extends Schema.Schema.Type<typeof ReviewInboxListResult> {}

export const ReviewInboxImpact = Schema.Struct({
  taskCount: Schema.Int,
  pendingCount: Schema.Int,
  blockedWriting: Schema.Boolean,
}).annotate({ identifier: "Novel.ReviewInboxImpact" })
export interface ReviewInboxImpact extends Schema.Schema.Type<typeof ReviewInboxImpact> {}

export const ReviewInboxCandidateAcceptInput = Schema.Struct({
  allowNewCategory: optional(Schema.Boolean),
}).annotate({ identifier: "Novel.ReviewInboxCandidateAcceptInput" })
export interface ReviewInboxCandidateAcceptInput extends Schema.Schema.Type<typeof ReviewInboxCandidateAcceptInput> {}

export const ReviewInboxCandidateMergeInput = Schema.Struct({
  pendingIds: Schema.Array(Schema.String),
  newId: optional(Schema.String),
  allowNewCategory: optional(Schema.Boolean),
}).annotate({ identifier: "Novel.ReviewInboxCandidateMergeInput" })
export interface ReviewInboxCandidateMergeInput extends Schema.Schema.Type<typeof ReviewInboxCandidateMergeInput> {}

export const ReviewInboxCandidateOperationResult = Schema.Struct({
  ok: Schema.Boolean,
  pendingId: optional(Schema.String),
  createdId: optional(Schema.String),
  candidateType: optional(Schema.String),
  displayTitle: optional(Schema.String),
  impact: optional(ReviewInboxImpact),
  error: optional(Schema.String),
  formatErrors: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Novel.ReviewInboxCandidateOperationResult" })
export interface ReviewInboxCandidateOperationResult extends Schema.Schema.Type<typeof ReviewInboxCandidateOperationResult> {}

export const ReviewInboxConflictResolveInput = Schema.Struct({
  action: Schema.Literals(["update_entry", "keep_current", "revise_chapters"]),
  content: optional(Schema.String),
  note: optional(Schema.String),
  source: optional(Schema.Literals(["agent", "user"])),
}).annotate({ identifier: "Novel.ReviewInboxConflictResolveInput" })
export interface ReviewInboxConflictResolveInput extends Schema.Schema.Type<typeof ReviewInboxConflictResolveInput> {}

export const ReviewInboxConflictResolveResult = Schema.Struct({
  ok: Schema.Boolean,
  conflictId: optional(Schema.String),
  action: optional(Schema.Literals(["update_entry", "keep_current", "revise_chapters"])),
  stagedChangeId: optional(Schema.String),
  /** revise_chapters：生成的回改任务 ID 清单（写作门禁 pending_updates） */
  rewriteTasks: optional(Schema.Array(Schema.String)),
  error: optional(Schema.String),
}).annotate({ identifier: "Novel.ReviewInboxConflictResolveResult" })
export interface ReviewInboxConflictResolveResult extends Schema.Schema.Type<typeof ReviewInboxConflictResolveResult> {}

export const ReviewInboxStagedAcceptInput = Schema.Struct({
  /** 编辑后的 after 字段（缺省用原草案）；同样通过接受前重校验 */
  after: optional(Schema.Record(Schema.String, Schema.Unknown)),
}).annotate({ identifier: "Novel.ReviewInboxStagedAcceptInput" })
export interface ReviewInboxStagedAcceptInput extends Schema.Schema.Type<typeof ReviewInboxStagedAcceptInput> {}

export const ReviewInboxStagedResolveResult = Schema.Struct({
  ok: Schema.Boolean,
  stagedId: optional(Schema.String),
  execution: optional(SettingOrganizationApplyResult),
  error: optional(Schema.String),
  errors: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Novel.ReviewInboxStagedResolveResult" })
export interface ReviewInboxStagedResolveResult extends Schema.Schema.Type<typeof ReviewInboxStagedResolveResult> {}

export const ReviewInboxBatchInput = Schema.Struct({
  planJson: Schema.String,
  source: optional(Schema.Literals(["agent", "user"])),
}).annotate({ identifier: "Novel.ReviewInboxBatchInput" })
export interface ReviewInboxBatchInput extends Schema.Schema.Type<typeof ReviewInboxBatchInput> {}

export const ReviewInboxBatchResult = Schema.Struct({
  ok: Schema.Boolean,
  autoExecuted: Schema.Int,
  pendingAdded: Schema.Int,
  stagedIds: Schema.Array(Schema.String),
  supersededIds: Schema.Array(Schema.String),
  execution: optional(SettingOrganizationApplyResult),
  errors: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.ReviewInboxBatchResult" })
export interface ReviewInboxBatchResult extends Schema.Schema.Type<typeof ReviewInboxBatchResult> {}

// ─── 章节清理修订提案（chapter-cleanup-review）：落库 / 审阅 / 确定性应用 / 撤销 ───

export const CleanupProposal = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  chapterId: Schema.String,
  /** typo_replace | noise_remove | duplicate_remove | format_clean */
  kind: Schema.String,
  paragraphIndex: Schema.Int,
  startOffset: Schema.Int,
  endOffset: Schema.Int,
  quote: Schema.String,
  /** 删除类为空串 */
  replacement: Schema.String,
  reason: Schema.String,
  confidence: Schema.Number,
  /** pending | applied | rejected | failed | reverted */
  status: Schema.String,
  failReason: Schema.NullOr(Schema.String),
  appliedFromVersionId: Schema.NullOr(Schema.String),
  appliedToVersionId: Schema.NullOr(Schema.String),
  sourceRunId: Schema.NullOr(Schema.String),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.CleanupProposal" })
export interface CleanupProposal extends Schema.Schema.Type<typeof CleanupProposal> {}

export const CleanupProposalCounts = Schema.Struct({
  pending: Schema.Int,
  applied: Schema.Int,
  rejected: Schema.Int,
  failed: Schema.Int,
  reverted: Schema.Int,
  total: Schema.Int,
}).annotate({ identifier: "Novel.CleanupProposalCounts" })
export interface CleanupProposalCounts extends Schema.Schema.Type<typeof CleanupProposalCounts> {}

export const CleanupProposalListResult = Schema.Struct({
  items: Schema.Array(CleanupProposal),
  total: Schema.Int,
  counts: CleanupProposalCounts,
}).annotate({ identifier: "Novel.CleanupProposalListResult" })
export interface CleanupProposalListResult extends Schema.Schema.Type<typeof CleanupProposalListResult> {}

export const CleanupProposalBatchAcceptInput = Schema.Struct({
  proposalIds: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.CleanupProposalBatchAcceptInput" })
export interface CleanupProposalBatchAcceptInput extends Schema.Schema.Type<typeof CleanupProposalBatchAcceptInput> {}

export const CleanupProposalItemFailure = Schema.Struct({
  id: Schema.String,
  reason: Schema.String,
}).annotate({ identifier: "Novel.CleanupProposalItemFailure" })
export interface CleanupProposalItemFailure extends Schema.Schema.Type<typeof CleanupProposalItemFailure> {}

export const CleanupProposalOperationResult = Schema.Struct({
  ok: Schema.Boolean,
  accepted: Schema.Array(Schema.String),
  failed: Schema.Array(CleanupProposalItemFailure),
  /** 批量接受中未进入应用的提案（低风险过滤未通过或状态已非 pending） */
  skipped: Schema.Array(CleanupProposalItemFailure),
  error: optional(Schema.String),
}).annotate({ identifier: "Novel.CleanupProposalOperationResult" })
export interface CleanupProposalOperationResult extends Schema.Schema.Type<typeof CleanupProposalOperationResult> {}

// ─── 书级待审聚合（import-quality-visibility）：书架角标一次取全 ───

export const NovelPendingSummaryItem = Schema.Struct({
  novelId: Schema.String,
  inboxPending: Schema.Int,
  cleanupPending: Schema.Int,
  total: Schema.Int,
}).annotate({ identifier: "Novel.PendingSummaryItem" })
export interface NovelPendingSummaryItem extends Schema.Schema.Type<typeof NovelPendingSummaryItem> {}

export const NovelPendingSummaryResult = Schema.Struct({
  items: Schema.Array(NovelPendingSummaryItem),
}).annotate({ identifier: "Novel.PendingSummaryResult" })
export interface NovelPendingSummaryResult extends Schema.Schema.Type<typeof NovelPendingSummaryResult> {}

// ─── 记忆卡（memory-panel）：memory_fact 作者侧列表 / 手记 / 流转契约 ───

export const MemoryFactStatus = Schema.Literals(["pending", "reviewed", "approved", "stale", "retired"])
export type MemoryFactStatus = typeof MemoryFactStatus.Type

export const MemoryFactItem = Schema.Struct({
  id: Schema.String,
  factType: Schema.String,
  entityHint: Schema.NullOr(Schema.String),
  /** 结构化事实陈述（保留原文语态） */
  text: Schema.String,
  /** 原文引句（逐字校准锚点，可空） */
  quote: Schema.NullOr(Schema.String),
  chapterId: Schema.NullOr(Schema.String),
  /** 出处章序（leftJoin chapters；章已删或无出处为 null），用于「第 N 章」展示 */
  chapterOrder: Schema.NullOr(Schema.Int),
  status: MemoryFactStatus,
  /** 整理合并去向（被并卡指向保留卡 ID；撤销合并依据，见 memory-lifecycle §6） */
  retiredInto: Schema.NullOr(Schema.String),
  confidence: Schema.Int,
  proofCount: Schema.Int,
  /** observer | author */
  createdBy: Schema.String,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.MemoryFactItem" })
export interface MemoryFactItem extends Schema.Schema.Type<typeof MemoryFactItem> {}

export const MemoryFactCounts = Schema.Struct({
  pending: Schema.Int,
  reviewed: Schema.Int,
  stale: Schema.Int,
  /** 待办合计（pending+reviewed+stale），设定树徽标口径 */
  total: Schema.Int,
}).annotate({ identifier: "Novel.MemoryFactCounts" })
export interface MemoryFactCounts extends Schema.Schema.Type<typeof MemoryFactCounts> {}

export const MemoryFactListResult = Schema.Struct({
  items: Schema.Array(MemoryFactItem),
  total: Schema.Int,
  counts: MemoryFactCounts,
}).annotate({ identifier: "Novel.MemoryFactListResult" })
export interface MemoryFactListResult extends Schema.Schema.Type<typeof MemoryFactListResult> {}

export const MemoryFactCreateInput = Schema.Struct({
  /** 事实陈述（必填；手记 created_by=author，缺省 fact_type="note"） */
  text: Schema.NonEmptyString,
  factType: optional(Schema.String),
  entityHint: optional(Schema.String),
  /** 可选出处锚点：引句 + 章节（server 校验章节归属本书） */
  quote: optional(Schema.String),
  chapterId: optional(Schema.String),
}).annotate({ identifier: "Novel.MemoryFactCreateInput" })
export interface MemoryFactCreateInput extends Schema.Schema.Type<typeof MemoryFactCreateInput> {}

export const MemoryFactEditInput = Schema.Struct({
  /** 修正事实陈述；变更时同步 memory_fact_fts（DELETE+INSERT） */
  text: optional(Schema.NonEmptyString),
  /** 修正关联实体提示（合并升级通道关联键）；null 清除 */
  entityHint: optional(Schema.NullOr(Schema.String)),
}).annotate({ identifier: "Novel.MemoryFactEditInput" })
export interface MemoryFactEditInput extends Schema.Schema.Type<typeof MemoryFactEditInput> {}

export const MemoryFactOperationResult = Schema.Struct({
  ok: Schema.Boolean,
  factId: optional(Schema.String),
  status: optional(MemoryFactStatus),
  error: optional(Schema.String),
}).annotate({ identifier: "Novel.MemoryFactOperationResult" })
export interface MemoryFactOperationResult extends Schema.Schema.Type<typeof MemoryFactOperationResult> {}

export const MemoryMaintenanceZombieFact = Schema.Struct({
  id: Schema.String,
  chapterOrder: Schema.NullOr(Schema.Int),
  text: Schema.String,
}).annotate({ identifier: "Novel.MemoryMaintenanceZombieFact" })
export interface MemoryMaintenanceZombieFact extends Schema.Schema.Type<typeof MemoryMaintenanceZombieFact> {}

export const MemoryMaintenancePlannedItem = Schema.Struct({
  kind: Schema.Literals(["character", "world_entry"]),
  id: Schema.String,
  title: Schema.String,
  /** 创建后新增章数（章数口径贴合写作进度） */
  chaptersSince: Schema.Int,
  stalled: Schema.Boolean,
}).annotate({ identifier: "Novel.MemoryMaintenancePlannedItem" })
export interface MemoryMaintenancePlannedItem extends Schema.Schema.Type<typeof MemoryMaintenancePlannedItem> {}

export const MemoryMaintenanceReport = Schema.Struct({
  /** 僵尸卡：stale（失效未消化），按章序升序 */
  zombieFacts: Schema.Array(MemoryMaintenanceZombieFact),
  /** planned 设定滞留：按 chaptersSince 降序 */
  planned: Schema.Array(MemoryMaintenancePlannedItem),
  retiredStats: Schema.Struct({ facts: Schema.Int, techniques: Schema.Int }),
  /** planned 滞留阈值（章数），供界面插值展示而非硬编码 */
  stalledThreshold: Schema.Int,
}).annotate({ identifier: "Novel.MemoryMaintenanceReport" })
export interface MemoryMaintenanceReport extends Schema.Schema.Type<typeof MemoryMaintenanceReport> {}

export const UpsertCanvasLayoutInput = Schema.Struct({
  layout: CanvasLayout,
}).annotate({ identifier: "Novel.UpsertCanvasLayoutInput" })
export interface UpsertCanvasLayoutInput extends Schema.Schema.Type<typeof UpsertCanvasLayoutInput> {}

export const WorldMapStatus = Schema.Literals(["draft", "active"])
export type WorldMapStatus = typeof WorldMapStatus.Type

export const WorldMapCoordinate = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(10000),
)
export const WorldMapPoint = Schema.Struct({
  x: WorldMapCoordinate,
  y: WorldMapCoordinate,
}).annotate({ identifier: "Novel.WorldMapPoint" })
export interface WorldMapPoint extends Schema.Schema.Type<typeof WorldMapPoint> {}

export const WorldMapPolygon = Schema.Array(WorldMapPoint).check(Schema.isMinLength(3))

export const WorldMap = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  status: WorldMapStatus,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.WorldMap" })
export interface WorldMap extends Schema.Schema.Type<typeof WorldMap> {}

export const WorldMapFeature = Schema.Struct({
  id: Schema.String,
  mapId: Schema.String,
  novelId: Schema.String,
  worldEntryId: optional(Schema.NullOr(Schema.String)),
  kind: Schema.Literals(["region", "place"]),
  name: Schema.String,
  description: Schema.String,
  color: Schema.String,
  x: optional(Schema.NullOr(WorldMapCoordinate)),
  y: optional(Schema.NullOr(WorldMapCoordinate)),
  polygon: WorldMapPolygon,
}).annotate({ identifier: "Novel.WorldMapFeature" })
export interface WorldMapFeature extends Schema.Schema.Type<typeof WorldMapFeature> {}

export const CharacterMapPin = Schema.Struct({
  id: Schema.String,
  mapId: Schema.String,
  novelId: Schema.String,
  characterId: Schema.String,
  featureId: optional(Schema.NullOr(Schema.String)),
  x: WorldMapCoordinate,
  y: WorldMapCoordinate,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.CharacterMapPin" })
export interface CharacterMapPin extends Schema.Schema.Type<typeof CharacterMapPin> {}

export const WorldMapAggregate = Schema.Struct({
  map: WorldMap,
  features: Schema.Array(WorldMapFeature),
  pins: Schema.Array(CharacterMapPin),
}).annotate({ identifier: "Novel.WorldMapAggregate" })
export interface WorldMapAggregate extends Schema.Schema.Type<typeof WorldMapAggregate> {}

export const CreateWorldMapInput = Schema.Struct({
  title: optional(Schema.String),
  description: optional(Schema.String),
  status: optional(WorldMapStatus),
}).annotate({ identifier: "Novel.CreateWorldMapInput" })
export interface CreateWorldMapInput extends Schema.Schema.Type<typeof CreateWorldMapInput> {}

export const UpdateWorldMapInput = Schema.Struct({
  title: optional(Schema.String),
  description: optional(Schema.String),
}).annotate({ identifier: "Novel.UpdateWorldMapInput" })
export interface UpdateWorldMapInput extends Schema.Schema.Type<typeof UpdateWorldMapInput> {}

export const CreateWorldMapFeatureInput = Schema.Struct({
  kind: Schema.Literals(["region", "place"]),
  name: Schema.NonEmptyString,
  description: optional(Schema.String),
  color: optional(Schema.String),
  worldEntryId: optional(Schema.NullOr(Schema.String)),
  x: optional(WorldMapCoordinate),
  y: optional(WorldMapCoordinate),
  polygon: optional(WorldMapPolygon),
}).annotate({ identifier: "Novel.CreateWorldMapFeatureInput" })
export interface CreateWorldMapFeatureInput extends Schema.Schema.Type<typeof CreateWorldMapFeatureInput> {}

export const UpdateWorldMapFeatureInput = Schema.Struct({
  name: optional(Schema.NonEmptyString),
  description: optional(Schema.String),
  color: optional(Schema.String),
  worldEntryId: optional(Schema.NullOr(Schema.String)),
  x: optional(WorldMapCoordinate),
  y: optional(WorldMapCoordinate),
  polygon: optional(WorldMapPolygon),
}).annotate({ identifier: "Novel.UpdateWorldMapFeatureInput" })
export interface UpdateWorldMapFeatureInput extends Schema.Schema.Type<typeof UpdateWorldMapFeatureInput> {}

export const CreateCharacterMapPinInput = Schema.Struct({
  characterId: Schema.String,
  featureId: optional(Schema.NullOr(Schema.String)),
  x: WorldMapCoordinate,
  y: WorldMapCoordinate,
}).annotate({ identifier: "Novel.CreateCharacterMapPinInput" })
export interface CreateCharacterMapPinInput extends Schema.Schema.Type<typeof CreateCharacterMapPinInput> {}

export const UpdateCharacterMapPinInput = Schema.Struct({
  featureId: optional(Schema.NullOr(Schema.String)),
  x: optional(WorldMapCoordinate),
  y: optional(WorldMapCoordinate),
}).annotate({ identifier: "Novel.UpdateCharacterMapPinInput" })
export interface UpdateCharacterMapPinInput extends Schema.Schema.Type<typeof UpdateCharacterMapPinInput> {}

export const ManualEditCategory = Schema.Literals(["creative_fact", "workflow_fact", "ui_preference"])
export type ManualEditCategory = typeof ManualEditCategory.Type

export const ManualEditSyncStatus = Schema.Literals(["synced", "pending", "failed", "skipped"])
export type ManualEditSyncStatus = typeof ManualEditSyncStatus.Type

export const ManualEditSyncEntry = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  entity: Schema.String,
  entityId: optional(Schema.NullOr(Schema.String)),
  field: Schema.String,
  category: ManualEditCategory,
  status: ManualEditSyncStatus,
  sourceFingerprint: optional(Schema.NullOr(Schema.String)),
  failureReason: optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "Novel.ManualEditSyncEntry" })
export interface ManualEditSyncEntry extends Schema.Schema.Type<typeof ManualEditSyncEntry> {}

export const ManualEditSyncQueryResult = Schema.Struct({
  entries: Schema.Array(ManualEditSyncEntry),
}).annotate({ identifier: "Novel.ManualEditSyncQueryResult" })
export interface ManualEditSyncQueryResult extends Schema.Schema.Type<typeof ManualEditSyncQueryResult> {}

export const ManualEditSyncRetryInput = Schema.Struct({
  entryIds: Schema.Array(Schema.String),
  /** 章节级重试：传入 chapterIds 时按章节定位重置（升级重试新语义）。 */
  chapterIds: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Novel.ManualEditSyncRetryInput" })
export interface ManualEditSyncRetryInput extends Schema.Schema.Type<typeof ManualEditSyncRetryInput> {}

export const ManualEditSyncRetryResult = Schema.Struct({
  retried: Schema.Int,
  unchanged: Schema.Int,
}).annotate({ identifier: "Novel.ManualEditSyncRetryResult" })
export interface ManualEditSyncRetryResult extends Schema.Schema.Type<typeof ManualEditSyncRetryResult> {}

export const ManualEditErrorPayload = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  retryable: Schema.Boolean,
}).annotate({ identifier: "Novel.ManualEditErrorPayload" })
export interface ManualEditErrorPayload extends Schema.Schema.Type<typeof ManualEditErrorPayload> {}

/** 升级任务种类与回填目标（derived-data-upgrade）。 */
export const UpgradeTaskKind = Schema.Literals(["deterministic", "ai"])

export const UpgradeTaskTarget = Schema.Literals([
  "fingerprints",
  "segment_summaries",
  "entity_refs",
  "spine_entries",
  "chapter_summaries",
  "continuation_baseline",
  "technique_scope",
])

export const UpgradeTaskInfo = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  kind: UpgradeTaskKind,
  target: UpgradeTaskTarget,
}).annotate({ identifier: "Novel.UpgradeTaskInfo" })
export interface UpgradeTaskInfo extends Schema.Schema.Type<typeof UpgradeTaskInfo> {}

export const UpgradeCostEstimate = Schema.Struct({
  /** 待执行确定性任务数（免费，零 token）。 */
  deterministicTasks: Schema.Int,
  /** AI 重建覆盖章节数（每章一次 observer 调用）。 */
  aiChapters: Schema.Int,
  /** 全书续写基线蒸馏调用次数（0 或 1）。 */
  aiBaselineCalls: Schema.Int,
  /** 存量技法内容性质重判批次数。 */
  aiTechniqueBatches: Schema.Int,
}).annotate({ identifier: "Novel.UpgradeCostEstimate" })
export interface UpgradeCostEstimate extends Schema.Schema.Type<typeof UpgradeCostEstimate> {}

export const UpgradeGateState = Schema.Literals(["open", "paused"])

/** GET /novel/:id/upgrade/status —— 待升级任务清单、成本预估与闸门状态。 */
export const UpgradeStatusResult = Schema.Struct({
  tasks: Schema.Array(UpgradeTaskInfo),
  estimate: UpgradeCostEstimate,
  gate: UpgradeGateState,
}).annotate({ identifier: "Novel.UpgradeStatusResult" })
export interface UpgradeStatusResult extends Schema.Schema.Type<typeof UpgradeStatusResult> {}

/** POST /novel/:id/upgrade/start —— Phase 1 结果与 Phase 2 入队章数。 */
export const UpgradeStartResult = Schema.Struct({
  phase1: Schema.Struct({
    fingerprints: Schema.Int,
    segments: Schema.Int,
    refs: Schema.Int,
    spineEntries: Schema.Int,
  }),
  queuedChapters: Schema.Int,
  /** 是否已入队 Phase 3 全书续写基线蒸馏与技法重判。 */
  queuedBaseline: Schema.Boolean,
}).annotate({ identifier: "Novel.UpgradeStartResult" })
export interface UpgradeStartResult extends Schema.Schema.Type<typeof UpgradeStartResult> {}

export const UpgradeFailureItem = Schema.Struct({
  entryId: Schema.String,
  chapterId: Schema.String,
  reason: Schema.String,
  /** 失败分类（transient_quota / transient_rate / transient_network / terminal_parse / terminal_model / terminal_unknown）。 */
  failureClass: optional(Schema.String),
  /** 人话说明（简体中文）。 */
  failureMessage: optional(Schema.String),
  /** 行动建议。 */
  failureAction: optional(Schema.String),
  /** 原始错误文本（可展开细节）。 */
  failureDetail: optional(Schema.String),
}).annotate({ identifier: "Novel.UpgradeFailureItem" })
export interface UpgradeFailureItem extends Schema.Schema.Type<typeof UpgradeFailureItem> {}

/** GET /novel/:id/upgrade/progress —— upgrade 来源任务聚合进度。 */
export const UpgradeProgressResult = Schema.Struct({
  synced: Schema.Int,
  pending: Schema.Int,
  failed: Schema.Int,
  total: Schema.Int,
  failures: Schema.Array(UpgradeFailureItem),
  /** 当前正在重建的章节 ID。 */
  currentChapterId: optional(Schema.String),
  /** 当前章节重建开始时间（Unix ms）。 */
  currentChapterStartedAt: optional(Schema.Int),
  /** worker 最近一次轮询时间（Unix ms）。 */
  workerLastPollAt: optional(Schema.Int),
  /** 预计剩余时间（ms）。 */
  etaMs: optional(Schema.Int),
  /** 等待自动恢复的章节列表。 */
  waitingRetryList: optional(Schema.Array(Schema.Struct({
    chapterId: Schema.String,
    resumeAt: Schema.Int,
  }))),
  /** 正在重建中的章节数。 */
  running: optional(Schema.Int),
  /** 等待自动恢复的章节数。 */
  waitingRetry: optional(Schema.Int),
  /** Phase 3 全书续写基线蒸馏/技法重判是否仍在途。 */
  baselinePending: optional(Schema.Boolean),
}).annotate({ identifier: "Novel.UpgradeProgressResult" })
export interface UpgradeProgressResult extends Schema.Schema.Type<typeof UpgradeProgressResult> {}

/** POST /novel/:id/upgrade/pause|resume —— 闸门切换结果。 */
export const UpgradeGateResult = Schema.Struct({
  gate: UpgradeGateState,
}).annotate({ identifier: "Novel.UpgradeGateResult" })
export interface UpgradeGateResult extends Schema.Schema.Type<typeof UpgradeGateResult> {}

export const SaveBookMetaInput = Schema.Struct({
  title: optional(Schema.String),
  synopsis: optional(Schema.String),
  genre: optional(Genre),
  styleGuide: optional(UpdateStyleGuideInput),
}).annotate({ identifier: "Novel.SaveBookMetaInput" })
export interface SaveBookMetaInput extends Schema.Schema.Type<typeof SaveBookMetaInput> {}

export const ManualEditSyncQueryParams = Schema.Struct({
  status: optional(ManualEditSyncStatus),
  entity: optional(Schema.String),
}).annotate({ identifier: "Novel.ManualEditSyncQueryParams" })
export interface ManualEditSyncQueryParams extends Schema.Schema.Type<typeof ManualEditSyncQueryParams> {}

// ─── 设定图片（画廊） ───

export const SettingImageOwnerType = Schema.Literals(["world_entry", "character"])
export type SettingImageOwnerType = typeof SettingImageOwnerType.Type

export const SettingImage = Schema.Struct({
  id: Schema.String,
  novelId: Schema.String,
  ownerType: SettingImageOwnerType,
  ownerId: Schema.String,
  /** 上传时的原始文件名（仅用于展示，不用于存储路径） */
  filename: Schema.String,
  mime: Schema.String,
  bytes: Schema.Int,
  source: Schema.String,
  sortOrder: Schema.Int,
  note: Schema.String,
  createdAt: Schema.Int,
}).annotate({ identifier: "Novel.SettingImage" })
export interface SettingImage extends Schema.Schema.Type<typeof SettingImage> {}

export const SettingImageListResult = Schema.Struct({
  images: Schema.Array(SettingImage),
}).annotate({ identifier: "Novel.SettingImageListResult" })
export interface SettingImageListResult extends Schema.Schema.Type<typeof SettingImageListResult> {}

export const SettingImageUploadInput = Schema.Struct({
  ownerType: SettingImageOwnerType,
  ownerId: Schema.String,
  filename: optional(Schema.String),
  /** data URL 形式的图片内容（data:image/png;base64,...），解码后上限 5 MiB */
  dataUrl: Schema.String,
}).annotate({ identifier: "Novel.SettingImageUploadInput" })
export interface SettingImageUploadInput extends Schema.Schema.Type<typeof SettingImageUploadInput> {}

export const SettingImageReadResult = Schema.Struct({
  dataUrl: Schema.String,
}).annotate({ identifier: "Novel.SettingImageReadResult" })
export interface SettingImageReadResult extends Schema.Schema.Type<typeof SettingImageReadResult> {}

export const SettingImageReorderInput = Schema.Struct({
  ownerType: SettingImageOwnerType,
  ownerId: Schema.String,
  /** 目标顺序的全量图片 id 列表（多、少、跨 owner 均拒绝） */
  orderedIds: Schema.Array(Schema.String),
}).annotate({ identifier: "Novel.SettingImageReorderInput" })
export interface SettingImageReorderInput extends Schema.Schema.Type<typeof SettingImageReorderInput> {}

export const SettingImageNoteUpdateInput = Schema.Struct({
  note: Schema.String,
}).annotate({ identifier: "Novel.SettingImageNoteUpdateInput" })
export interface SettingImageNoteUpdateInput extends Schema.Schema.Type<typeof SettingImageNoteUpdateInput> {}

export const NovelImportEncoding = Schema.Literals(["utf-8", "utf-16le", "utf-16be", "gb18030", "big5"])
export type NovelImportEncoding = typeof NovelImportEncoding.Type

export const NovelImportSpecialChapter = Schema.Literals(["prologue", "epilogue", "extra"])
export type NovelImportSpecialChapter = typeof NovelImportSpecialChapter.Type

export const NovelImportChapterPreview = Schema.Struct({
  title: Schema.String,
  wordCount: NonNegativeInt,
  /** 章节正文 SHA-256（hex），apply 重解析一致性校验用 */
  contentHash: Schema.String,
  special: optional(NovelImportSpecialChapter),
}).annotate({ identifier: "Novel.NovelImportChapterPreview" })
export interface NovelImportChapterPreview extends Schema.Schema.Type<typeof NovelImportChapterPreview> {}

export const NovelImportVolumePreview = Schema.Struct({
  /** 卷标题；无卷题文件为 null（归入系统默认单卷） */
  title: Schema.NullOr(Schema.String),
  chapters: Schema.Array(NovelImportChapterPreview),
}).annotate({ identifier: "Novel.NovelImportVolumePreview" })
export interface NovelImportVolumePreview extends Schema.Schema.Type<typeof NovelImportVolumePreview> {}

export const NovelImportIssueType = Schema.Literals([
  "sequence-gap",
  "duplicate-number",
  "order-mismatch",
  "unrecognized-boundary",
  "forced-cut",
])
export type NovelImportIssueType = typeof NovelImportIssueType.Type

export const NovelImportIssue = Schema.Struct({
  type: NovelImportIssueType,
  message: Schema.String,
  /** 问题定位的章号（可解析出时给出） */
  chapterNumber: optional(NonNegativeInt),
}).annotate({ identifier: "Novel.NovelImportIssue" })
export interface NovelImportIssue extends Schema.Schema.Type<typeof NovelImportIssue> {}

/** 兜底分章目标字数范围：除末章外各章字数落在 [min, max]（默认 2000–3000，见 server 缺省）。 */
export const NovelImportSplitRange = Schema.Struct({
  min: Schema.Int.check(Schema.isGreaterThanOrEqualTo(500), Schema.isLessThanOrEqualTo(20000)),
  max: Schema.Int.check(Schema.isGreaterThanOrEqualTo(500), Schema.isLessThanOrEqualTo(20000)),
}).annotate({ identifier: "Novel.NovelImportSplitRange" })
export interface NovelImportSplitRange extends Schema.Schema.Type<typeof NovelImportSplitRange> {}

export const NovelImportCleanSummary = Schema.Struct({
  whitespaceTrimmed: NonNegativeInt,
  blankLinesCollapsed: NonNegativeInt,
  punctuationNormalized: NonNegativeInt,
  linesMerged: NonNegativeInt,
  adsRemoved: NonNegativeInt,
  duplicatesRemoved: NonNegativeInt,
}).annotate({ identifier: "Novel.NovelImportCleanSummary" })
export interface NovelImportCleanSummary extends Schema.Schema.Type<typeof NovelImportCleanSummary> {}

/** 导入拆章方式（narrative-unit-split）：fast=快速拆章（脚本） | ai=AI 拆章（存档 + LLM 逐章组章） */
export const NovelSplitMode = Schema.Literals(["fast", "ai"])
export type NovelSplitMode = typeof NovelSplitMode.Type

export const NovelImportAnalyzeInput = Schema.Struct({
  /** data URL 形式的文件内容（data:text/plain;base64,...），解码后上限 50 MiB */
  dataUrl: Schema.NonEmptyString,
  filename: Schema.NonEmptyString,
  /** 确定性清洗开关（关闭则正文原样解析） */
  cleanEnabled: Schema.Boolean,
  /** 编码识别失败时由用户显式指定重试 */
  encoding: optional(NovelImportEncoding),
  /** 未识别到章节边界时按目标字数范围边界感知分章（默认 false：如实报未识别，不静默误切） */
  fallbackFixedLength: optional(Schema.Boolean),
  /** 目标字数范围（fast 兜底分章与 AI 强制字数范围使用，缺省 2000–3000；min 须小于 max） */
  splitRange: optional(NovelImportSplitRange),
  /** 拆章方式（缺省 fast）：ai 时导入不做脚本拆章，仅输出预估 */
  splitMode: optional(NovelSplitMode),
  /** AI 拆章强制按 splitRange 字数范围切分（仅 splitMode=ai 生效，缺省 false 按原书章题优先） */
  forceSplitRange: optional(Schema.Boolean),
}).annotate({ identifier: "Novel.NovelImportAnalyzeInput" })
export interface NovelImportAnalyzeInput extends Schema.Schema.Type<typeof NovelImportAnalyzeInput> {}

/** AI 拆章预估：原书有章题且未强制字数时取检测章块数，否则按目标字数中值折算；实际由游标耗尽控制 */
export const NovelImportAiEstimate = Schema.Struct({
  estimatedChapters: NonNegativeInt,
  llmCalls: NonNegativeInt,
  tokenEstimate: NonNegativeInt,
}).annotate({ identifier: "Novel.NovelImportAiEstimate" })
export interface NovelImportAiEstimate extends Schema.Schema.Type<typeof NovelImportAiEstimate> {}

export const NovelImportPreview = Schema.Struct({
  suggestedTitle: Schema.String,
  encoding: NovelImportEncoding,
  volumes: Schema.Array(NovelImportVolumePreview),
  issues: Schema.Array(NovelImportIssue),
  cleanSummary: NovelImportCleanSummary,
  /** 不透明令牌：内容哈希 + 解析参数 + 解析器版本，apply 服务端重校验用 */
  previewToken: Schema.String,
  /** 拆章方式（缺省 fast，与 analyze 输入一致） */
  splitMode: optional(NovelSplitMode),
  /** AI 拆章预估（仅 splitMode=ai 时存在，此时 volumes 为空） */
  aiEstimate: optional(NovelImportAiEstimate),
}).annotate({ identifier: "Novel.NovelImportPreview" })
export interface NovelImportPreview extends Schema.Schema.Type<typeof NovelImportPreview> {}

export const NovelImportApplyInput = Schema.Struct({
  previewToken: Schema.String,
  /** 用户在预览中确认/改写后的书名 */
  title: Schema.NonEmptyString,
  dataUrl: Schema.NonEmptyString,
  filename: Schema.NonEmptyString,
  cleanEnabled: Schema.Boolean,
  encoding: optional(NovelImportEncoding),
  /** 须与 analyze 一致：token 校验包含该解析参数 */
  fallbackFixedLength: optional(Schema.Boolean),
  /** 须与 analyze 一致：token 校验包含该解析参数 */
  splitRange: optional(NovelImportSplitRange),
  /** 须与 analyze 一致：token 校验包含该解析参数 */
  splitMode: optional(NovelSplitMode),
  /** 须与 analyze 一致：token 校验包含该解析参数（AI 拆章强制字数范围） */
  forceSplitRange: optional(Schema.Boolean),
}).annotate({ identifier: "Novel.NovelImportApplyInput" })
export interface NovelImportApplyInput extends Schema.Schema.Type<typeof NovelImportApplyInput> {}

export const NovelImportReport = Schema.Struct({
  novelId: Schema.String,
  title: Schema.String,
  volumeCount: NonNegativeInt,
  chapterCount: NonNegativeInt,
  cleanSummary: NovelImportCleanSummary,
  issues: Schema.Array(NovelImportIssue),
  /** 拆章方式（缺省 fast）：ai 时卷章计数为 0，章节由 AI 拆章队列逐章产出 */
  splitMode: optional(NovelSplitMode),
}).annotate({ identifier: "Novel.NovelImportReport" })
export interface NovelImportReport extends Schema.Schema.Type<typeof NovelImportReport> {}
