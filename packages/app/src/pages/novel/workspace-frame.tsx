import { useParams, useNavigate, useSearchParams, useLocation, useIsRouting } from "@solidjs/router"
import { createEffect, createSignal, createMemo, For, Show, Suspense, onCleanup, type ParentProps } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { useQueryClient } from "@tanstack/solid-query"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import type { ExportFormat } from "@opennovel-ai/schema/novel"
import { useNovel } from "@/context/novel"
import { useServer } from "@/context/server"
import { useSDK } from "@/context/sdk"
import { Persist, persisted } from "@/utils/persist"
import { showToast } from "@/utils/toast"
import { ResizeHandle } from "@opennovel-ai/ui/resize-handle"
import { Spinner } from "@opennovel-ai/ui/spinner"
import { ButtonV2 } from "@opennovel-ai/ui/v2/button-v2"
import { Tag } from "@opennovel-ai/ui/v2/badge-v2"
import { IconButtonV2 } from "@opennovel-ai/ui/v2/icon-button-v2"
import UpgradeBanner from "./upgrade-banner"
import BatchRecoveryBanner from "./batch-recovery-banner"
import { TooltipV2 } from "@opennovel-ai/ui/v2/tooltip-v2"
import { Icon } from "@opennovel-ai/ui/icon"
import { SegmentedControlV2, SegmentedControlItemV2 } from "@opennovel-ai/ui/v2/segmented-control-v2"
import { useWorkspaceData, interruptBoundNovelSession, sendNovelSessionInstruction } from "./workspace-data"
import { createExportBlob } from "@/utils/export-download"
import { useNovelLiveInvalidation } from "@/context/novel-live"
import { useNovelActivity, usePendingApprovalCount } from "@/context/novel-approval"
import { useSync } from "@/context/sync"
import { SessionPage, SessionRouteErrorBoundary } from "@/pages/session"
import { createSessionLineage } from "@/pages/session/session-lineage"
import {
  useBindSession,
  useExportNovel,
  useOutline,
  useWorldEntries,
  useCharacters,
  useBoundNovelSessions,
  resolveAutoAdoptTarget,
  flattenNovelSessionOptions,
  novelKeys,
  type NovelSessionOption,
} from "@/context/novel-queries"
import ChapterSidebar from "./chapter-sidebar"
import ChapterReader from "./chapter-reader"
import ApprovalBar from "./approval-bar"
import ChapterEditor from "./chapter-editor"
import ModeBadge from "./mode-badge"
import { OutlineSidebar, type OutlineTarget } from "./outline-sidebar"
import { OutlineReader } from "./outline-reader"
import { NovelSessionSwitcher } from "./session-switcher"
import { useSettingsCommand } from "@/components/settings-dialog"
import { NovelChatEmptyState, ChatSuggestionChip } from "./chat-empty-state"
import PanelCharacters from "./panel-characters"
import PanelTechniques from "./panel-techniques"
import { PanelForeshadow } from "./panel-foreshadow"
import { TensionChart } from "./tension-chart"
import { SettingsTree } from "./settings-tree"
import { SettingsMain } from "./settings-main"
import {
  migrateLegacySettingsNode,
  parseSettingsNode,
  serializeSettingsNode,
  type SettingsNode,
  type SettingsTab,
} from "./settings-node"
import StructurePanel from "./structure-panel"
import { AnnotationPanel } from "./annotation-panel"
import ReviewPanel from "./review-panel"
import { AiArtifactsPanel } from "./panel-ai-artifacts"
import CanvasPanel from "./canvas-panel"
import {
  collapseThresholds,
  LEFT_PANE_DEFAULT_WIDTH,
  LEFT_PANE_MIN_WIDTH,
  paneMaxWidth,
  RAIL_PANE_DEFAULT_WIDTH,
  RAIL_PANE_MIN_WIDTH,
  resolvePaneWidth,
} from "./workspace-pane-width"
import { settleWorkspaceSessionMemory } from "./workspace-session-memory"
import { hydrateBookSessionMemory, rememberBookSession } from "./book-session-memory"

const exportFormatItems = [
  { value: "markdown", label: "Markdown" },
  { value: "epub", label: "EPUB" },
  { value: "txt", label: "TXT" },
] as const

// 右栏随行面板图标列（key 对应面板组件，labelKey 对应 i18n 文案；对话为默认面板）
const RAIL_PANELS = [
  { key: "chat", icon: "speech-bubble", labelKey: "novel.workspace.chat" },
  { key: "characters", icon: "dot-grid", labelKey: "novel.panel.characters" },
  { key: "techniques", icon: "prompt", label: "技法库" },
  { key: "foreshadow", icon: "bullet-list", labelKey: "novel.panel.foreshadow" },
  { key: "tension", icon: "align-right", labelKey: "novel.panel.tension" },
  { key: "structure", icon: "file-tree", labelKey: "novel.panel.structure" },
  { key: "annotations", icon: "pencil-line", labelKey: "novel.panel.annotations" },
  { key: "review", icon: "shield", label: "审查" },
  { key: "ai-artifacts", icon: "brain", label: "AI 产出" },
] as const

type RailPanel = (typeof RAIL_PANELS)[number]["key"]

// 左坞复用完整左栏的分段语义；展开态的分段控件与收起态紧凑入口共用同一状态
const LEFT_MODES = [
  { key: "world", icon: "settings-gear", labelKey: "novel.workspace.modeSettings" },
  { key: "outlines", icon: "bullet-list", labelKey: "novel.workspace.modeOutlines" },
  { key: "chapters", icon: "open-file", labelKey: "novel.workspace.modeChapters" },
] as const

type LeftMode = (typeof LEFT_MODES)[number]["key"]

// 回跳决策（首帧收敛 D1）：hold = 尚不可决（门保持关闭）；stay = 无需导航；go = 待 replace 定址
type AdoptDecision = { kind: "hold" } | { kind: "stay" } | { kind: "go"; sessionID: string }

// 布局持久化结构（novel.workspace.layout.v1）——leftManual / railManual 为左右栏手动收起覆盖
// （null = 跟随宽度规则）；
// leftWidth / railWidth 为分栏设定宽度（null = 未拖过 = 默认宽度，D5 加字段不升版本零迁移）；
// expanded 为展开态面板（expand 形态由 ?tab=panel:<id> URL 承载，持久值仅用于重启后恢复）
type WorkspaceLayout = {
  railPanel: RailPanel
  leftManual: boolean | null
  railManual: boolean | null
  leftWidth: number | null
  railWidth: number | null
  expanded: RailPanel | null
}

// 按书记忆的工作台内容选择存档（novel.workspace.state.v1）：全 optional 增量写入，缺省即默认态。
// 与 novel.reading-progress 同模式（全局持久化键 + 按 novelID 分桶）；布局类状态不在此（走
// novel.workspace.layout.v1 保持全局单份）。大纲项整体存 OutlineTarget（id 语义见 outline-sidebar）。
// 设定树选中节点 settingsNode 与板块收纳 settingsCollapsed 为本变更新增（design D4）；
// worldEntryId / relationCharacterId 为遗留只读字段，仅在 settingsNode 缺失时按迁移读取。
type PerBookState = {
  leftMode?: "chapters" | "outlines" | "world"
  outline?: OutlineTarget
  settingsNode?: string
  settingsCollapsed?: string[]
  worldEntryId?: string
  relationCharacterId?: string
  /** 该书最近所在的会话（会话段路由变化时写入，打开书籍时供自动回跳恢复） */
  sessionId?: string
}

export default function NovelWorkspaceFrame() {
  const params = useParams()
  const language = useLanguage()
  const novel = useNovel()
  const server = useServer()
  const navigate = useNavigate()
  const location = useLocation()
  // 在途导航标记（回跳定址专用）：go effect 发起 replace 定址前置位，首帧门保持关闭，
  // 直到 history.replaceState 与 isRouting=false 同批落地（见路由 navigateEnd）后复位，
  // 保证「地址已定址」先于最终内容帧渲染。不能靠「transition 期间比对 pathname」判断
  // 导航类型：pathname 与 params 同源（路由 reference）同批落地，任何 effect 运行点
  // 两者同新或同旧，比对恒失效——只能由导航发起方（go effect）显式置位。
  // 书内会话切换（params.id 始终存在）go 不触发，门不受影响：工作台保持挂载。
  const isRouting = useIsRouting()
  const [openingRouting, setOpeningRouting] = createSignal(false)
  createEffect(() => {
    if (!isRouting()) setOpeningRouting(false)
  })
  // 全局设置入口（mod+,）：会话宿主收敛到工作台后保持可达，对话框按 params.id 自动作用域到当前会话
  useSettingsCommand()
  const [searchParams, setSearchParams] = useSearchParams()
  const tabValue = () => searchParams.tab
  const activeTab = (): "reading" | "writing" | "canvas" => {
    const v = tabValue()
    if (v === "writing" || v === "canvas") return v
    if (v === "reading") return "reading"
    // 无 tab 参数时：会话模式落在写作视图（对话在右栏随行），否则默认阅读
    return isSessionMode() ? "writing" : "reading"
  }

  // Session embed mode: when session/:id param is present
  const isSessionMode = () => !!params.id

  const novelID = () => params.novelID!
  const data = useWorkspaceData(novelID)
  const sdk = useSDK()
  const queryClient = useQueryClient()
  // Must match the decoded directory used by novel-queries keys — params.dir is base64-encoded
  useNovelLiveInvalidation(() => sdk().directory, novelID)
  const [selectedChapterId, setSelectedChapterId] = createSignal<string | null>(null)
  // Remember the last-read chapter per novel so reopening a book restores the reading position
  const [readingProgress, setReadingProgress, _, readingProgressReady] = persisted(
    Persist.global("novel.reading-progress"),
    createStore<Record<string, string>>({}),
  )
  // 写入通道即 setPerBookState：solid store 对象 set 天然浅合并，`setPerBookState(novelID, patch)` 就是增量写入
  const [perBookState, setPerBookState, , perBookStateReady] = persisted(
    Persist.global("novel.workspace.state.v1"),
    createStore<Record<string, PerBookState>>({}),
  )
  // 失效书籍自愈（stale-novel-recovery）：detail NotFound 归一为 null 后，清掉该书残留的
  // 按书存档与阅读进度，避免死引用长期留在本地持久化里；随后回书架空态。
  createEffect(() => {
    if (!perBookStateReady() || !readingProgressReady()) return
    if (data.loading || data.error || data.novel) return
    const book = novelID()
    if (!book) return
    novel.clearCurrentNovel()
    if (perBookState[book] !== undefined) {
      setPerBookState(
        produce((draft) => {
          delete draft[book]
        }),
      )
    }
    if (readingProgress[book] !== undefined) {
      setReadingProgress(
        produce((draft) => {
          delete draft[book]
        }),
      )
    }
    navigate("/", { replace: true })
  })
  // 章节选中恢复移至下方「首帧收敛」区块：开门前完成落值 + 失效校验（僵尸进度 ID 不发单章 404）
  const selectChapter = (chapterID: string) => {
    setSelectedChapterId(chapterID)
    setReadingProgress(novelID(), chapterID)
  }
  // 当前选中的章节对象（含存在性校验）；ID 不在章节列表中时为 null
  const selectedChapter = createMemo(() => {
    const id = selectedChapterId()
    return id ? (data.chapters.find((c) => c.id === id) ?? null) : null
  })
  const [leftMode, setLeftMode] = createSignal<LeftMode>("chapters")
  const [selectedOutline, setSelectedOutline] = createSignal<OutlineTarget | null>(null)
  // 设定树选中节点与一级板块收纳（按书持久化）；pendingTab 为旧地址重定向的一次性内存标签
  // （?tab=relations|map → 角色/世界观板块的 graph/map 标签），首帧被 settings-main 消费后清除
  const [settingsNode, setSettingsNode] = createSignal<SettingsNode | null>(null)
  const [settingsCollapsed, setSettingsCollapsed] = createSignal<readonly string[]>([])
  const [pendingSettingsTab, setPendingSettingsTab] = createSignal<SettingsTab | null>(null)
  // 选择联动：写 signal 的同时更新该书存档——恢复 effect 随数据 refetch 重跑时读到的存档值
  // 就是用户最新选择，恢复幂等（每个选择入口都必须走这里的联动，见下方恢复 effect）
  const changeLeftMode = (value: LeftMode) => {
    setLeftMode(value)
    setPerBookState(novelID(), { leftMode: value })
  }
  const selectOutline = (target: OutlineTarget) => {
    setSelectedOutline(target)
    setPerBookState(novelID(), { outline: target })
  }
  const selectSettingsNode = (node: SettingsNode | null) => {
    setSettingsNode(node)
    setPerBookState(novelID(), { settingsNode: node ? serializeSettingsNode(node) : undefined })
  }
  const toggleSettingsSection = (key: string) => {
    const next = settingsCollapsed().includes(key)
      ? settingsCollapsed().filter((k) => k !== key)
      : [...settingsCollapsed(), key]
    setSettingsCollapsed(next)
    setPerBookState(novelID(), { settingsCollapsed: [...next] })
  }
  // 恢复校验的数据源：与各子组件同 queryKey，tanstack query 缓存共享，无重复请求。
  // 校验详情归属当前书（data.novel?.id === novelID()）：切书瞬间 queryClient 尚未应用新书 key 时，
  // data.novel 仍是旧书详情，直接判非空会对旧书误发一轮次要请求并冒泡全局 Suspense 清零列表。
  const currentNovelReady = createMemo(() => data.novel?.id === novelID())
  const outlineQuery = useOutline(novelID, currentNovelReady)
  const worldQuery = useWorldEntries(novelID, currentNovelReady)
  const charactersQuery = useCharacters(novelID, currentNovelReady)
  const zeroSettings = createMemo(
    () =>
      charactersQuery.isSuccess &&
      worldQuery.isSuccess &&
      (charactersQuery.data?.length ?? 0) === 0 &&
      (worldQuery.data?.length ?? 0) === 0,
  )
  // 内容现场（左栏模式 / 大纲 / 世界观 / 关系）恢复移至下方「首帧收敛」区块：
  // 门内乐观落值 + 数据就绪后的静默补校验（失效回落），不再等三查询全就绪统一恢复

  // —— 会话自动回跳（design D5）：路由会话段可选，打开任何书都处于"未选中"初始态 ——
  const boundSessions = useBoundNovelSessions(novelID)
  // 会话记忆写入：会话段变化即视为用户显式切换/新建，写入该书存档（与左栏选择同机制），
  // 并同步到运行期内存镜像供标题栏标签导航同步直达（兼容桌面端异步 IPC 存档）
  createEffect(() => {
    if (!perBookStateReady()) return
    hydrateBookSessionMemory({ server: server.key, directory: sdk().directory }, perBookState)
  })
  createEffect(() => {
    const sessionID = params.id
    if (!sessionID || !novelID()) return
    rememberBookSession({ server: server.key, dir: params.dir!, novelID: novelID() }, sessionID)
    if (!perBookStateReady()) return
    setPerBookState(novelID(), { sessionId: sessionID })
  })
  // 会话自动回跳（决策 + 定址执行）移至下方「首帧收敛」区块：决策落定前门保持关闭，定址一律 replace
  // —— 布局状态（D6）：带版本号持久化键，承载右栏面板与左栏手动收起覆盖 ——
  const [layout, setLayout, , layoutReady] = persisted(
    Persist.global("novel.workspace.layout.v1"),
    createStore<WorkspaceLayout>({
      railPanel: "chat",
      leftManual: null,
      railManual: null,
      leftWidth: null,
      railWidth: null,
      expanded: null,
    }),
  )
  // 右栏随行面板：对话默认激活；旧数据/非法枚举安全降级为对话（D6 降级规则）
  const railPanel = createMemo<RailPanel>(() =>
    RAIL_PANELS.some((item) => item.key === layout.railPanel) ? layout.railPanel : "chat",
  )
  const setRailPanel = (key: RailPanel) => setLayout("railPanel", key)
  // 展开态保留右侧图标栏：面板主区占据中间，右侧随行区固定切到会话，避免同一面板重复显示。
  createEffect(() => {
    if (expandedPanel()) setRailPanel("chat")
  })
  // 进入会话模式时自动切回对话（等待持久化就绪，避免被恢复值覆盖）。
  // 仅在模式边界（非会话 → 会话）触发：effect 追踪的是 params.id 属性，会话内切换/新建
  // 会话同样会重跑本 effect——不加边界判定会把用户刚选中的右栏面板强行打回对话。
  let wasSessionMode = false
  createEffect(() => {
    if (!layoutReady()) return
    const sessionMode = isSessionMode()
    if (sessionMode && !wasSessionMode) setRailPanel("chat")
    wasSessionMode = sessionMode
  })

  // —— 面板双态（D2/D3）：expand 由 ?tab=panel:<id> 承载，peek 在右栏 ——
  const expandedPanel = createMemo<RailPanel | null>(() => {
    const v = tabValue()
    if (typeof v !== "string" || !v.startsWith("panel:")) return null
    const match = RAIL_PANELS.find((item) => item.key === v.slice("panel:".length))
    return match && match.key !== "chat" ? match.key : null
  })
  // expand 前的右栏面板恢复点（仅内存，不跨会话）
  const [peekMemo, setPeekMemo] = createSignal<RailPanel>("chat")
  createEffect(() => {
    if (!expandedPanel()) setPeekMemo(railPanel())
  })
  // —— 首帧收敛（book-open-transition D1-D3）：统一的「首个内容帧」门 ——
  // 门关闭期间完成章节与内容现场落值、展开态地址同步（replace）与回跳定址（replace）；
  // 门只在「该书落值完成且无待应用导航」时打开——加载状态与最终视图之间不出现可见翻转。
  const persistedReady = createMemo(() => readingProgressReady() && perBookStateReady() && layoutReady())
  // 该书首帧落值完成标记与展开态同步标记（书切换时自动回到未准备态，门随书重新关闭）
  const [framePreparedFor, setFramePreparedFor] = createSignal<string | null>(null)
  const [expandSyncedFor, setExpandSyncedFor] = createSignal<string | null>(null)
  // 决策数据按当前书 key 直读 query client：boundSessions 的结果 store 在切书瞬间可能
  // 仍停留在旧书的通知（tanstack 批处理滞后），直接读它会让新书命中旧书列表（选错会话、
  // 甚至带着旧书会话号跳到新书）。按 key 直读天然与该书数据对齐；dataUpdatedAt /
  // errorUpdatedAt / fetchStatus 仅作订阅，状态落地（含重试自愈）时触发本 memo 重算。
  const boundSessionsForBook = createMemo(() => {
    void boundSessions.dataUpdatedAt
    void boundSessions.errorUpdatedAt
    void boundSessions.fetchStatus
    return queryClient.getQueryState<NovelSessionOption[]>(novelKeys["bound-sessions"](sdk().directory, novelID()))
  })
  // 会话记忆失效清理（spec「删除当前打开会话的面板定位」）：归属集合刷新后，若记忆指向的
  // 会话已不在树中（被本端或其他客户端删除/解绑），清空该项——否则存档长期持有死引用。
  // 刷新进行中保持记忆，避免把刚新建、尚未进入列表的会话误清。
  createEffect(() => {
    if (!perBookStateReady()) return
    const remembered = perBookState[novelID()]?.sessionId
    const state = boundSessionsForBook()
    if (state?.status !== "success") return
    const settled = settleWorkspaceSessionMemory({
      rememberedSessionID: remembered,
      currentSessionID: params.id,
      sessions: state.data ?? [],
      fetching: state.fetchStatus === "fetching",
    })
    if (settled !== remembered) setPerBookState(novelID(), { sessionId: settled })
  })

  /**
   * 未选中会话时的回跳决策：「hold」= 尚不可决（门保持关闭）；「stay」= 无需导航；
   * 「go」= 待 replace 定址的会话。可决性（D1）：
   * - 列表加载中不可决；
   * - 空列表要等重拉（refetch / 空守卫）落定，避免复用旧空结果后被替换；
   * - 非空列表立即决策（后台重拉不阻塞打开）；失败态按无回跳处理，保留失败占位与手动重试。
   * 决策输入一律取自 boundSessionsForBook（当前书 key），不受跨书滞后影响。
   */
  const adoptDecision = createMemo<AdoptDecision>(() => {
    if (params.id) return { kind: "stay" }
    if (!perBookStateReady()) return { kind: "hold" }
    const state = boundSessionsForBook()
    if (!state) return { kind: "hold" }
    if (state.status === "error") return { kind: "stay" }
    if (state.status !== "success") return { kind: "hold" }
    const list = state.data ?? []
    if (list.length === 0 && state.fetchStatus === "fetching") return { kind: "hold" }
    const target = resolveAutoAdoptTarget({
      sessions: list,
      allSessions: flattenNovelSessionOptions(list),
      rememberedSessionID: perBookState[novelID()]?.sessionId,
    })
    return target ? { kind: "go", sessionID: target } : { kind: "stay" }
  })

  // 首帧门持续条件：仅待回跳（go）期间保持关闭——失败自愈重试等后续触发的定址
  // 也走「加载 → 最终视图」，不在开门状态被替换（D1 持续生效）。hold 不关门：
  // 重试窗口内状态在 stay/hold 间翻转，关门会造成内容子树挂载抖动与请求回环。
  // 注意：必须声明在 adoptDecision 之后（createMemo 即时求值，引用前移会触发 TDZ）。
  const firstFrameReady = createMemo(
    () =>
      framePreparedFor() === novelID() &&
      persistedReady() &&
      !data.loading &&
      !openingRouting() &&
      adoptDecision().kind !== "go",
  )

  // 回跳执行（持续生效）：决策落定且存在目标时以 replace 一次定址——历史中不残留被替换的中间条目。
  // 覆盖首次打开、空结果重拉恢复、失败自愈重试恢复三条路径；决策与执行在同一同步 pass 内
  // 基于当前书完成（见 boundSessionsForBook），不存在跨书过期决策。
  createEffect(() => {
    const adopt = adoptDecision()
    if (adopt.kind !== "go") return
    // 定址前置位在途标记：transition 内 reference 落地会先行把 adoptDecision 弹回 stay，
    // 门若因此提前重开，内容帧会出现在 replaceState 落定之前
    setOpeningRouting(true)
    // 保留当前查询串：展开态（?tab=panel:<id>）等地址状态随定址一起迁移，不被 replace 丢弃
    navigate(`/${params.dir}/novel/${novelID()}/session/${adopt.sessionID}${location.search}`, {
      replace: true,
    })
  })

  // 首帧准备（每本书一次）：落值章节选中与内容现场（乐观恢复），同步展开态地址；
  // 决策未落定或仍有待应用导航（回跳 / 旧地址重定向）时保持门关闭，等地址落地后重跑开门。
  createEffect(() => {
    if (!persistedReady()) return
    const book = novelID()
    if (framePreparedFor() === book) return
    if (data.loading) return
    if (data.error) {
      // 主数据失败：开门渲染既有错误兜底（无现场可恢复）
      setFramePreparedFor(book)
      return
    }

    // 章节选中：校验持久进度，失效回落首章（僵尸进度 ID 不发单章 404 请求）
    const savedChapter = readingProgress[book] ?? null
    const fallbackChapter = data.chapters[0]?.id ?? null
    if (savedChapter && data.chapters.some((c) => c.id === savedChapter)) {
      setSelectedChapterId(savedChapter)
    } else {
      setSelectedChapterId(fallbackChapter)
      if (fallbackChapter && savedChapter) setReadingProgress(book, fallbackChapter)
    }

    // 内容现场：门内乐观落值（大纲 / 设定树的失效补校验在本区块末尾，数据就绪后静默进行）
    const saved = perBookState[book]
    const mode = saved?.leftMode
    setLeftMode(mode === "outlines" || mode === "world" ? mode : "chapters")
    setSelectedOutline(saved?.outline ?? null)
    // 设定树节点：settingsNode 存档存在即以其为准（损坏值按未选中回落，不看 legacy）；
    // 存档缺失时迁移旧 worldEntryId / relationCharacterId（design D4 只读迁移）
    const parsedNode = saved?.settingsNode != null ? parseSettingsNode(saved.settingsNode) : null
    setSettingsNode(parsedNode ?? migrateLegacySettingsNode(saved ?? {}))
    setSettingsCollapsed(saved?.settingsCollapsed ?? [])

    // 旧主区视图地址重定向（design D3）：?tab=relations|map → 设定树对应节点 + 一次性标签，
    // 不渲染旧视图、replace 不留历史中间条目；地址未落地前保持门关闭，重跑后完成剩余准备
    const legacyTab = tabValue()
    if (legacyTab === "relations" || legacyTab === "map") {
      selectSettingsNode(legacyTab === "relations" ? { kind: "characters" } : { kind: "world" })
      setPendingSettingsTab(legacyTab === "relations" ? "graph" : "map")
      changeLeftMode("world")
      setSearchParams({ tab: undefined }, { replace: true })
      return
    }

    // 展开态地址同步：无 tab 参数时按持久值以 replace 恢复（不在历史残留中间条目）。
    // setSearchParams 经路由 transition 异步落地：落地前不标记完成、首帧门保持关闭——
    // 否则会先渲染默认态内容、再被地址变更替换（「打开后弹开面板」的闪烁来源）。
    if (expandSyncedFor() !== book) {
      if (tabValue() !== undefined) {
        setExpandSyncedFor(book)
      } else {
        const match = RAIL_PANELS.find((item) => item.key === layout.expanded)
        if (match && match.key !== "chat") {
          setSearchParams({ tab: `panel:${match.key}` }, { replace: true })
          return // 地址尚未落地：门保持关闭，待 tabValue 更新后重跑本效果
        }
        setExpandSyncedFor(book)
      }
    }

    if (adoptDecision().kind !== "stay") return // hold 或待回跳：门保持关闭
    setFramePreparedFor(book)
  })

  // 展开态持久化同步（URL 为准，重启 / 重进工作台后恢复）：首帧落定后才开始——
  // 书切换 / 首挂载的过渡态（短暂无 tab）不代表用户收起，不写回持久化。
  createEffect(() => {
    if (expandSyncedFor() !== novelID()) return
    setLayout("expanded", expandedPanel())
  })

  // 章节选中持续校验：门内已落值；列表刷新后选中失效时回落首章（含空书后来出现章节的情形），
  // 失效的持久进度回写为回落值（僵尸进度 ID 不发单章 404 请求）。
  createEffect(() => {
    if (framePreparedFor() !== novelID()) return
    const id = selectedChapterId()
    const fallback = data.chapters[0]?.id ?? null
    if (id && data.chapters.some((c) => c.id === id)) return
    setSelectedChapterId(fallback)
    if (id && fallback) setReadingProgress(novelID(), fallback)
  })

  // 内容现场失效补校验（D3）：对应数据就绪后，仅当「当前选中」不在数据中时回落，
  // 并清掉失效存档（下次打开不再重复修正）。罕见路径（删除 / 归档后重开）。
  createEffect(() => {
    if (framePreparedFor() !== novelID()) return
    const outline = outlineQuery.data
    const target = selectedOutline()
    if (!outline || !target) return
    const valid =
      (target.section === "master" && outline.master.length > 0) ||
      (target.section === "volume" && outline.volumes.some((v) => v.volumeId === target.id)) ||
      (target.section === "chapter" && outline.chapters.some((c) => c.chapterId === target.id))
    if (valid) return
    setSelectedOutline(null)
    setPerBookState(novelID(), { outline: undefined })
  })
  // 设定树选中节点失效补校验：指向的条目 / 角色已删除时清节点并清存档（design D4），
  // 与旧 worldEntryId / relationCharacterId 补校验同模式，按各自数据就绪粒度拆开
  createEffect(() => {
    if (framePreparedFor() !== novelID()) return
    const world = worldQuery.data
    const node = settingsNode()
    if (!world || node?.kind !== "world-entry") return
    if (world.some((e) => e.id === node.entryId)) return
    setSettingsNode(null)
    setPerBookState(novelID(), { settingsNode: undefined })
  })
  createEffect(() => {
    if (framePreparedFor() !== novelID()) return
    const characters = charactersQuery.data
    const node = settingsNode()
    if (!characters || node?.kind !== "character") return
    if (characters.some((c) => c.id === node.characterId)) return
    setSettingsNode(null)
    setPerBookState(novelID(), { settingsNode: undefined })
  })
  const exitExpand = (target?: RailPanel) => {
    if (!expandedPanel()) return
    setSearchParams({ tab: undefined })
    setRailPanel(target ?? peekMemo())
    // 退出展开态清除右栏手动收起——"展开态返回恢复右栏"的承诺优先于收起态（D2）
    setLayout("railManual", false)
  }
  const openRailPanel = (key: RailPanel) => {
    if (expandedPanel()) {
      // 展开态下点图标 = 退出展开并切换到目标面板（此前直接 return，图标列看起来全部失灵）
      exitExpand(key)
      return
    }
    if (railPanel() === key) {
      // 已激活面板再点：进入 expand 态
      if (key !== "chat") setSearchParams({ tab: `panel:${key}` })
      return
    }
    setRailPanel(key)
    // 默认深度：结构与审查面板 expand，其余 peek（3.1）；审查详情 38 维报告深读场景同结构档
    if (key === "structure" || key === "review") setSearchParams({ tab: `panel:${key}` })
  }
  const restoreRailPanel = (key: RailPanel) => {
    if (expandedPanel()) {
      exitExpand(key)
      return
    }
    setLayout("railManual", false)
  }
  createEffect(() => {
    if (!expandedPanel()) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") exitExpand()
    }
    window.addEventListener("keydown", handler)
    onCleanup(() => window.removeEventListener("keydown", handler))
  })

  // —— 宽度规则（D5）：主区保底 160px，侧栏上限随窗口动态派生，两档自动收边（随行右栏先让位），手动操作优先 ——
  const [widthCollapsed, setWidthCollapsed] = createSignal(false)
  const [railWidthCollapsed, setRailWidthCollapsed] = createSignal(false)
  // —— 分栏宽度（D1/D4）：生效宽度 = 拖拽内存态 ?? 设定宽度 ?? 默认值。
  // onResize 高频回调只写内存态，松手（onCollapseChange(false)）才提交持久化，避免每帧写 localStorage；
  // 未发生拖拽（内存态为 null，普通点击/双击的第一段按下）不提交，防止覆盖设定值。
  const [dragLeftWidth, setDragLeftWidth] = createSignal<number | null>(null)
  const [dragRailWidth, setDragRailWidth] = createSignal<number | null>(null)
  // 三区容器宽度：observer 首帧前取无穷大，初始渲染按设定宽度显示（避免闪到最小宽度）
  const [bodyWidth, setBodyWidth] = createSignal(Number.POSITIVE_INFINITY)
  const leftManual = () => (typeof layout.leftManual === "boolean" ? layout.leftManual : null)
  const railManual = () => (typeof layout.railManual === "boolean" ? layout.railManual : null)
  // 拖拽推挤越过另一侧最小宽度后，该侧进入拖拽期自动收起；松手越过阈值才固化收起
  const leftPushCollapsed = () => {
    const dragging = dragRailWidth()
    return dragging !== null && dragging > paneMaxWidth(bodyWidth(), LEFT_PANE_MIN_WIDTH)
  }
  const railPushCollapsed = () => {
    const dragging = dragLeftWidth()
    return dragging !== null && dragging > paneMaxWidth(bodyWidth(), RAIL_PANE_MIN_WIDTH)
  }
  const leftCollapsed = () => leftPushCollapsed() || !!expandedPanel() || (leftManual() ?? widthCollapsed())
  const railCollapsed = () => railPushCollapsed() || (railManual() ?? railWidthCollapsed())
  // 设定宽度（用户意图）= 拖拽内存态 ?? 持久化设定 ?? 默认值
  const leftPaneIntent = () => dragLeftWidth() ?? resolvePaneWidth(layout.leftWidth, LEFT_PANE_DEFAULT_WIDTH)
  const railPaneIntent = () => dragRailWidth() ?? resolvePaneWidth(layout.railWidth, RAIL_PANE_DEFAULT_WIDTH)
  // 渲染钳制：非拖拽期对称钳制（另一侧按设定宽度，避免循环派生），收起侧按 0 计，下限兜底栏最小宽；
  // 拖拽期单侧权威（推挤模型）：被拖侧直接取拖拽值，另一侧让位至最小宽，越过最小宽后自动收起
  const leftPaneWidth = () => {
    const dragging = dragLeftWidth()
    if (dragging !== null) return dragging
    const railDrag = dragRailWidth()
    if (railDrag !== null) {
      return Math.max(LEFT_PANE_MIN_WIDTH, Math.min(leftPaneIntent(), paneMaxWidth(bodyWidth(), railDrag)))
    }
    const otherVisible = railCollapsed() ? 0 : railPaneIntent()
    return Math.max(LEFT_PANE_MIN_WIDTH, Math.min(leftPaneIntent(), paneMaxWidth(bodyWidth(), otherVisible)))
  }
  const railPaneWidth = () => {
    const dragging = dragRailWidth()
    if (dragging !== null) return dragging
    const leftDrag = dragLeftWidth()
    if (leftDrag !== null) {
      return Math.max(RAIL_PANE_MIN_WIDTH, Math.min(railPaneIntent(), paneMaxWidth(bodyWidth(), leftDrag)))
    }
    const otherVisible = leftCollapsed() ? 0 : leftPaneIntent()
    return Math.max(RAIL_PANE_MIN_WIDTH, Math.min(railPaneIntent(), paneMaxWidth(bodyWidth(), otherVisible)))
  }
  const commitLeftWidth = () => {
    const width = dragLeftWidth()
    if (width === null) return
    const collapseRail = railPushCollapsed()
    setDragLeftWidth(null)
    setLayout("leftWidth", width)
    // 推挤固化：右栏被挤压后的宽度固化为新设定宽度（VS Code 行为，窗口变宽不回弹）
    if (collapseRail) {
      setLayout("railWidth", RAIL_PANE_MIN_WIDTH)
      setLayout("railManual", true)
      return
    }
    if (!railCollapsed()) {
      const pushed = Math.max(RAIL_PANE_MIN_WIDTH, Math.min(railPaneIntent(), paneMaxWidth(bodyWidth(), width)))
      if (pushed < railPaneIntent()) setLayout("railWidth", pushed)
    }
  }
  const commitRailWidth = () => {
    const width = dragRailWidth()
    if (width === null) return
    const collapseLeft = leftPushCollapsed()
    setDragRailWidth(null)
    setLayout("railWidth", width)
    // 推挤固化：左栏被挤压后的宽度固化为新设定宽度
    if (collapseLeft) {
      setLayout("leftWidth", LEFT_PANE_MIN_WIDTH)
      setLayout("leftManual", true)
      return
    }
    if (!leftCollapsed()) {
      const pushed = Math.max(LEFT_PANE_MIN_WIDTH, Math.min(leftPaneIntent(), paneMaxWidth(bodyWidth(), width)))
      if (pushed < leftPaneIntent()) setLayout("leftWidth", pushed)
    }
  }
  // 三区容器宽度观察（自动收边依据）：Body 容器在数据就绪后才挂载（Show when={!data.loading}），
  // 且从书架点击/独立路由重定向进入时，路由过渡与数据就绪会让子树多次（含后续被丢弃的过渡渲染）重建 body 元素，
  // 最后创建的元素未必是最终存活的那个——所以用数组承载 ref 写入的全部候选、全部观察，
  // 回调内忽略已脱离文档的元素，保证只有存活容器参与收边判定（session-book-only 路由走查修复）。
  let leftWasBelow = false
  let railWasBelow = false
  const [bodyElements, setBodyElements] = createSignal<HTMLDivElement[]>([])
  const bindBodyElement = (el: HTMLDivElement) => setBodyElements((list) => [...list, el])
  // 观察三区布局的外层容器而非主区：侧栏显隐会改变主区宽度，观察主区会形成自激励反馈环
  // （收起→主区变宽→恢复→主区变窄→再收起，每帧翻转，走查时表现为 UI 高频闪烁）
  createResizeObserver(bodyElements, (rect, el) => {
    if (!el.isConnected) return
    const width = rect.width
    setBodyWidth(width)
    // 阈值从生效宽度（钳制后）实时读取（非响应式：仅 Body 宽变化时判定，拖宽后的悬置态由下次窗口变化收编）
    const thresholds = collapseThresholds(leftPaneWidth(), railPaneWidth())
    const leftBelow = width < thresholds.left // 左档 = 左栏宽 + 主区保底
    const railBelow = width < thresholds.rail // 右档 = max(右栏宽 + 主区保底, 左档 + 1)
    // 宽度回到阈值以上时结束手动覆盖会话，回归自动规则
    // 只清除“手动展开”的临时覆盖；手动收起必须跨重启保留，不能因窗口变宽被自动规则清空。
    if (leftWasBelow && !leftBelow && leftManual() === false) setLayout("leftManual", null)
    if (railWasBelow && !railBelow && railManual() === false) setLayout("railManual", null)
    leftWasBelow = leftBelow
    railWasBelow = railBelow
    setWidthCollapsed(leftBelow)
    setRailWidthCollapsed(railBelow)
  })
  const panelEdgeRail = (side: "left" | "right") => {
    const isLeft = side === "left"
    const collapsed = isLeft ? leftCollapsed() : railCollapsed()
    const dragging = isLeft ? dragLeftWidth() : dragRailWidth()
    return (
      <Show when={!collapsed && !dragging}>
        <TooltipV2
          placement={isLeft ? "right" : "left"}
          value={language.t(isLeft ? "novel.workspace.toggleNav" : "novel.workspace.toggleRail")}
          class={`absolute top-1/2 z-20 -translate-y-1/2 ${isLeft ? "-right-6" : "-left-6"}`}
        >
          <button
            type="button"
            data-edge-rail={`${side}-expanded`}
            class={`flex h-24 w-6 items-center justify-center rounded-xl border border-v2-border-border-base/60 shadow-lg shadow-black/10 backdrop-blur-md transition-opacity duration-200 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 ${
              isLeft ? "bg-gradient-to-l" : "bg-gradient-to-r"
            } from-v2-background-bg-layer-02/90 to-transparent`}
            aria-label={language.t(isLeft ? "novel.workspace.toggleNav" : "novel.workspace.toggleRail")}
            aria-expanded={!collapsed}
            onClick={() => {
              if (isLeft) {
                if (expandedPanel()) {
                  exitExpand()
                  return
                }
                setLayout("leftManual", true)
                return
              }
              setLayout("railManual", true)
            }}
          >
            <Icon name={isLeft ? "chevron-left" : "chevron-right"} size="small" />
          </button>
        </TooltipV2>
      </Show>
    )
  }

  const collapsedEdgeRail = (side: "left" | "right") => {
    const isLeft = side === "left"
    const collapsed = isLeft ? leftCollapsed() : railCollapsed()
    const dragging = isLeft ? dragLeftWidth() : dragRailWidth()
    return (
      <Show when={collapsed && !dragging}>
        <TooltipV2
          placement={isLeft ? "right" : "left"}
          value={language.t(isLeft ? "novel.workspace.toggleNav" : "novel.workspace.toggleRail")}
          class={`absolute top-1/2 z-30 -translate-y-1/2 ${isLeft ? "left-0" : "right-0"}`}
        >
          <button
            type="button"
            data-edge-rail={`${side}-collapsed`}
            class="group relative h-32 w-4 transition-opacity duration-200"
            aria-label={language.t(isLeft ? "novel.workspace.toggleNav" : "novel.workspace.toggleRail")}
            aria-expanded={!collapsed}
            onClick={() => {
              if (isLeft) {
                if (expandedPanel()) {
                  exitExpand()
                  return
                }
                setLayout("leftManual", false)
                return
              }
              if (expandedPanel()) {
                exitExpand()
                return
              }
              restoreRailPanel(railPanel())
            }}
          >
            <span
              class={`absolute inset-y-8 ${isLeft ? "left-0.5" : "right-0.5"} w-1.5 rounded-full bg-gradient-to-b from-transparent via-v2-border-border-strong to-transparent opacity-60 transition-opacity duration-200 group-hover:opacity-0 group-focus-visible:opacity-0`}
              aria-hidden="true"
            />
            <span
              class={`absolute top-1/2 flex h-12 w-8 -translate-y-1/2 items-center justify-center rounded-xl border border-v2-border-border-base/60 bg-v2-background-bg-layer-01/90 shadow-lg shadow-black/10 backdrop-blur-md transition-opacity duration-200 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 ${
                isLeft ? "left-0" : "right-0"
              }`}
              aria-hidden="true"
            >
              <span class="relative inline-flex">
                <Icon name={isLeft ? "chevron-double-right" : "chevron-double-left"} size="small" />
                <Show when={!isLeft && novelActivity()}>
                  <span class="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-v2-state-fg-success animate-pulse" />
                </Show>
              </span>
            </span>
          </button>
        </TooltipV2>
      </Show>
    )
  }

  // Session activity & approval state
  const sync = useSync()
  const novelActivity = useNovelActivity(() =>
    flattenNovelSessionOptions(boundSessions.isPending ? [] : (boundSessions.data ?? [])).map(
      (session) => session.sessionID,
    ),
  )
  const pendingCount = createMemo(() => usePendingApprovalCount(data.chapters))
  const [isCancelling, setIsCancelling] = createSignal(false)
  const bindSessionMutation = useBindSession()

  async function cancelGeneration() {
    if (isCancelling()) return
    setIsCancelling(true)
    try {
      await interruptBoundNovelSession({
        sdk,
        novel,
        novelID: novelID(),
        onError: (error) =>
          showToast({
            variant: "error",
            title: language.t("toast.session.listFailed.title", { project: novelID() }),
            description: error instanceof Error ? error.message : String(error),
          }),
      })
    } finally {
      setIsCancelling(false)
    }
  }

  async function handleAnnotationExecute(args: { prompt: string; roundID: string }) {
    return await sendNovelSessionInstruction({
      sdk,
      novel,
      bindSession: bindSessionMutation,
      novelID: novelID(),
      prompt: args.prompt,
    })
  }

  function focusAnnotationSession(sessionID: string | null | undefined) {
    if (!sessionID) return
    navigate(`/${params.dir}/novel/${novelID()}/session/${sessionID}`)
    if (expandedPanel()) exitExpand("chat")
    else setRailPanel("chat")
  }
  const exportNovel = useExportNovel()
  const [exportFormat, setExportFormat] = createSignal<ExportFormat>("markdown")

  async function downloadExport() {
    const result = await exportNovel.mutateAsync({ novelID: novelID(), format: exportFormat() })
    const url = URL.createObjectURL(createExportBlob(result.content, exportFormat()))
    const a = document.createElement("a")
    a.href = url
    a.download = result.filename
    a.click()
    URL.revokeObjectURL(url)
  }

  /** 头部「编辑」入口收敛（design D5）：跳转到设定树「书籍信息」节点，不再就地展开混合表单 */
  function openBookInfo() {
    changeLeftMode("world")
    selectSettingsNode({ kind: "book-info" })
  }

  const sessionStatusText = createMemo(() => {
    if (!novelActivity()) return ""
    const ctx = sync()
    const sessions = ctx.data.session
    if (!sessions || sessions.length === 0) return language.t("novel.workspace.writingInProgress")
    const activeSession = sessions.find((s) => ctx.data.session_working(s.id))
    if (!activeSession) return language.t("novel.workspace.writingInProgress")
    const status = ctx.data.session_status[activeSession.id]
    if (!status) return language.t("novel.workspace.writingInProgress")
    if (status.type === "retry") return language.t("novel.workspace.auditingInProgress")
    return language.t("novel.workspace.writingInProgress")
  })

  // 已绑定空会话判定：消息已加载且无任何用户消息、历史不在加载中（与 timeline ready 同判定）
  const emptySessionChipVisible = () => {
    const id = params.id
    if (!id) return false
    const messages = sync().data.message[id]
    return messages !== undefined && !messages.some((m) => m.role === "user") && !sync().session.history.loading(id)
  }

  // 建议 chip 在已存在会话中的动作：以建议文本原文发入当前会话（无包装、不新建）
  async function sendToCurrentSession(text: string) {
    const sessionID = params.id
    if (!sessionID) return
    await sdk().client.v2.session.prompt({
      sessionID,
      prompt: { text },
    })
  }

  return (
    <Show
      when={firstFrameReady()}
      fallback={
        <div class="flex flex-col h-full items-center justify-center gap-4" data-slot="novel-workspace-loading">
          <Spinner class="w-8 h-8 text-v2-text-text-muted" />
          <p class="text-sm text-v2-text-text-muted">{language.t("novel.workspace.loading")}</p>
        </div>
      }
    >
      <Show
        when={!data.error && !!data.novel}
        fallback={
          <div class="flex flex-col h-full items-center justify-center">
            <div class="flex flex-col items-center gap-4 text-center max-w-md">
              <div class="flex flex-col items-center gap-2">
                <h2 class="text-lg font-medium text-v2-text-text-base">{language.t("novel.workspace.title")}</h2>
                <p class="text-sm text-v2-text-text-muted">{data.error ?? language.t("novel.workspace.notFound")}</p>
              </div>
              <ButtonV2 variant="contrast" size="normal" onClick={() => navigate("/")}>
                ← {language.t("novel.workspace.back")}
              </ButtonV2>
            </div>
          </div>
        }
      >
        <div class="flex flex-col h-full w-full" data-slot="novel-workspace-content">
          {/* Header */}
          <header class="flex items-center justify-between px-5 py-3 border-b border-v2-border-border-base">
            <div class="flex items-center gap-4">
              <ButtonV2
                variant="ghost-muted"
                size="small"
                onClick={() => {
                  // 展开态下返回按钮先回到 peek（D3），再按返回回到书架
                  if (expandedPanel()) {
                    exitExpand()
                    return
                  }
                  navigate("/")
                }}
              >
                ← {language.t("novel.workspace.back")}
              </ButtonV2>
              <h1 class="text-xl font-bold text-v2-text-text-base">{data.novel!.title}</h1>
              <Tag>{language.t(`novel.genre.${data.novel!.genre}`)}</Tag>
              <Tag>{language.t(`novel.chapter.status.${data.novel!.status}`)}</Tag>
              <ButtonV2 variant="ghost-muted" size="small" onClick={openBookInfo}>
                {language.t("novel.workspace.edit")}
              </ButtonV2>
            </div>
            <div class="flex items-center gap-3">
              <SegmentedControlV2
                aria-label="导出格式"
                value={exportFormat()}
                onChange={(value) => {
                  const item = exportFormatItems.find((format) => format.value === value)
                  if (item) setExportFormat(item.value)
                }}
              >
                <For each={exportFormatItems}>
                  {(format) => <SegmentedControlItemV2 value={format.value}>{format.label}</SegmentedControlItemV2>}
                </For>
              </SegmentedControlV2>
              <ButtonV2
                variant="outline"
                size="small"
                onClick={() => void downloadExport()}
                disabled={exportNovel.isPending}
                title={language.t("novel.workspace.exportHint")}
              >
                {exportNovel.isPending ? language.t("novel.workspace.exporting") : language.t("novel.workspace.export")}
              </ButtonV2>
              <Show when={pendingCount() > 0}>
                <Tag variant="accent">
                  {language.t("novel.workspace.pendingApproval")} ({pendingCount()})
                </Tag>
              </Show>
              <ModeBadge />
            </div>
          </header>

          {/* 派生数据升级横幅：有待执行任务或执行中时展示，不阻塞现有操作 */}
          <UpgradeBanner novelID={data.novel!.id} />

          {/* 批量写作中断横幅：批量 running 且发起会话不活跃时展示续跑/放弃入口；novelID 取路由参数（与查询族一致） */}
          <BatchRecoveryBanner dir={params.dir!} novelID={novelID()} />

          {/* Pipeline status bar — shown when a bound session is active */}
          <Show when={novelActivity()}>
            <div class="flex items-center gap-2 px-6 py-2 bg-v2-background-bg-layer-01 border-b border-v2-border-border-base">
              <span class="w-2 h-2 rounded-full bg-v2-state-fg-success" />
              <span class="flex-1 text-xs text-v2-text-text-muted">{sessionStatusText()}</span>
              <ButtonV2 variant="danger" size="small" onClick={() => void cancelGeneration()} disabled={isCancelling()}>
                {isCancelling()
                  ? language.t("novel.workspace.cancelling")
                  : language.t("novel.workspace.cancelGeneration")}
              </ButtonV2>
            </div>
          </Show>

          {/* Body — 三区布局：左栏导航 / 主区焦点 / 右栏随行 */}
          <div ref={bindBodyElement} class="relative flex flex-1 min-h-0">
            {collapsedEdgeRail("left")}
            {/* 左栏：导航区（章节/大纲/设定），常驻可用；宽度 = 设定值（D1），右缘拖拽手柄可调（D3） */}
            <aside
              classList={{ hidden: leftCollapsed() }}
              class="group relative border-r border-v2-border-border-base flex flex-col min-h-0 shrink-0"
              style={{ width: `${leftPaneWidth()}px` }}
            >
              {panelEdgeRail("left")}
              <div classList={{ hidden: leftCollapsed() }} class="flex min-h-0 flex-1 flex-col">
                <ResizeHandle
                  direction="horizontal"
                  edge="end"
                  size={leftPaneWidth()}
                  min={LEFT_PANE_MIN_WIDTH}
                  max={paneMaxWidth(bodyWidth(), 0)}
                  collapseThreshold={LEFT_PANE_MIN_WIDTH}
                  onResize={setDragLeftWidth}
                  onCollapseChange={(dragging) => {
                    if (!dragging) commitLeftWidth()
                  }}
                  onCollapse={() => {
                    // 拖到最小宽度再向外拽 = 手动收起（D3）：提交 min 为设定宽度，再展开按 220px 显示
                    setDragLeftWidth(null)
                    setLayout("leftWidth", LEFT_PANE_MIN_WIDTH)
                    setLayout("leftManual", true)
                  }}
                  onDblClick={() => {
                    // 双击重置默认宽度（D3）：mousedown 对 e.detail > 1 早退，不与拖拽冲突
                    setDragLeftWidth(null)
                    setLayout("leftWidth", null)
                  }}
                />
                <div class="flex items-center gap-1 border-b border-v2-border-border-base shrink-0 pl-3 pr-1.5 py-2">
                  <SegmentedControlV2
                    class="min-w-0 flex-1"
                    value={leftMode()}
                    onChange={(value) => value && changeLeftMode(value as LeftMode)}
                  >
                    <For each={LEFT_MODES}>
                      {(item) => (
                        <SegmentedControlItemV2 value={item.key}>{language.t(item.labelKey)}</SegmentedControlItemV2>
                      )}
                    </For>
                  </SegmentedControlV2>
                </div>
                <div class="flex-1 min-h-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  <Show when={leftMode() === "chapters"}>
                    <ChapterSidebar
                      novelID={novelID()}
                      volumes={data.volumes}
                      chapters={data.chapters}
                      selectedChapterId={selectedChapterId()}
                      onSelectChapter={selectChapter}
                    />
                  </Show>
                  <Show when={leftMode() === "outlines"}>
                    <OutlineSidebar
                      novelID={novelID()}
                      volumes={data.volumes}
                      chapters={data.chapters}
                      selectedOutline={selectedOutline}
                      onSelectOutline={selectOutline}
                    />
                  </Show>
                  <Show when={leftMode() === "world"}>
                    <SettingsTree
                      novelID={novelID}
                      selectedNode={settingsNode}
                      onSelect={selectSettingsNode}
                      collapsedSections={settingsCollapsed}
                      onToggleSection={toggleSettingsSection}
                    />
                  </Show>
                </div>
              </div>
            </aside>

            {/* 主区：焦点区 */}
            <div class="relative flex-1 flex flex-col min-w-0">
              {/* expand 态下原视图保持挂载（display 切换），退出展开后状态不丢 */}
              <div class="flex flex-col flex-1 min-h-0" style={{ display: expandedPanel() ? "none" : "flex" }}>
                <Show when={leftMode() === "chapters"}>
                  {/* 视图切换：阅读 / 写作 / 画布（关系图与地图已迁入设定树，design D3） */}
                  <div class="flex border-b border-v2-border-border-base px-8 py-2 shrink-0">
                    <SegmentedControlV2
                      value={activeTab()}
                      onChange={(value) => value && setSearchParams({ tab: value })}
                    >
                      <SegmentedControlItemV2 value="reading">
                        {language.t("novel.workspace.reading")}
                      </SegmentedControlItemV2>
                      <SegmentedControlItemV2 value="writing">
                        {language.t("novel.workspace.writingSession")}
                      </SegmentedControlItemV2>
                      <SegmentedControlItemV2 value="canvas">{language.t("novel.panel.canvas")}</SegmentedControlItemV2>
                    </SegmentedControlV2>
                  </div>

                  {/* 视图内容 */}
                  {/* 面板级 Suspense 截断：视图内任一查询冷挂载挂起时，只摘插主区子树。
                      无此边界时挂起冒泡布局层全局 Suspense（fallback 为 null），整树移出文档再插回——
                      节点身份不变但侧栏列表等滚动容器的滚动偏移被浏览器清零（切 tab 后侧栏回顶） */}
                  <Suspense>
                    <div class="flex flex-col flex-1 min-h-0 px-8 py-6">
                      <Show when={activeTab() === "reading"}>
                        <div class="flex flex-col h-full">
                          <ChapterReader
                            novelID={novelID()}
                            chapters={data.chapters}
                            selectedChapterId={selectedChapterId()}
                            onSelectChapter={selectChapter}
                          />
                          {/* 仅在选中章节存在于列表时挂载，避免僵尸进度 ID 发出必然 404 的单章请求 */}
                          <Show when={selectedChapter()}>
                            <ApprovalBar
                              novelID={novelID()}
                              chapterID={selectedChapter()!.id}
                              status={selectedChapter()!.status}
                              onOpenReview={() => {
                                // 与 openRailPanel("review") 语义等价：收起态恢复右栏 + 默认 expand
                                setRailPanel("review")
                                setLayout("railManual", false)
                                setSearchParams({ tab: "panel:review" })
                              }}
                            />
                          </Show>
                        </div>
                      </Show>
                      <Show when={activeTab() === "writing"}>
                        <Show
                          when={selectedChapterId()}
                          fallback={
                            <div class="flex items-center justify-center flex-1 min-h-0 text-sm text-v2-text-text-faint">
                              {language.t("novel.reader.empty")}
                            </div>
                          }
                        >
                          <ChapterEditor
                            novelID={novelID()}
                            chapterID={selectedChapterId()!}
                            onExit={() => setSearchParams({ tab: "reading" })}
                          />
                        </Show>
                      </Show>
                      <Show when={activeTab() === "canvas"}>
                        <CanvasPanel novelID={novelID} />
                      </Show>
                    </div>
                  </Suspense>
                </Show>

                <Show when={leftMode() === "outlines"}>
                  <div class="flex flex-col flex-1 min-h-0">
                    <OutlineReader
                      novelID={novelID()}
                      volumes={data.volumes}
                      chapters={data.chapters}
                      selectedOutline={selectedOutline}
                    />
                  </div>
                </Show>

                <Show when={leftMode() === "world"}>
                  <SettingsMain
                    novelID={novelID}
                    node={settingsNode}
                    pendingTab={pendingSettingsTab}
                    onConsumePendingTab={() => setPendingSettingsTab(null)}
                    onSelectNode={selectSettingsNode}
                    onEntryDeleted={() => selectSettingsNode(null)}
                    onExecute={(args) => handleAnnotationExecute(args)}
                    onSessionFocused={(sessionID) => focusAnnotationSession(sessionID)}
                  />
                </Show>
              </div>

              {/* expand 态：面板占主区（D3 面板单实现、容器自适应）；右上角常驻返回——
                  误触展开（再点已激活图标）后右栏随左右栏一起收起，Esc 不可发现，返回是可见的自救入口 */}
              <Show when={expandedPanel()} keyed>
                {(key) => (
                  <div class="relative flex flex-col flex-1 min-h-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    <div class="absolute right-3 top-3 z-10">
                      <TooltipV2 placement="bottom" value={language.t("novel.workspace.back")}>
                        <IconButtonV2
                          variant="ghost-muted"
                          size="small"
                          icon={<Icon name="chevron-left" size="small" />}
                          aria-label={language.t("novel.workspace.back")}
                          onClick={() => exitExpand()}
                        />
                      </TooltipV2>
                    </div>
                    <Show when={key === "characters"}>
                      <PanelCharacters
                        novelID={novelID}
                        selectedChapterId={selectedChapterId}
                        chapters={data.chapters}
                      />
                    </Show>
                    <Show when={key === "foreshadow"}>
                      <PanelForeshadow
                        novelID={novelID}
                        selectedChapterId={selectedChapterId}
                        chapters={data.chapters}
                      />
                    </Show>
                    <Show when={key === "tension"}>
                      <TensionChart novelID={novelID} selectedChapterId={selectedChapterId} chapters={data.chapters} />
                    </Show>
                    <Show when={key === "structure"}>
                      <StructurePanel
                        novelID={novelID}
                        selectedVolumeId={() => {
                          const ch = data.chapters.find((c: { id: string }) => c.id === selectedChapterId())
                          return ch?.volumeId ?? null
                        }}
                      />
                    </Show>
                    <Show when={key === "annotations"}>
                      <AnnotationPanel
                        novelID={novelID}
                        targetType="chapter"
                        targetID={selectedChapterId}
                        onExecute={(args) => handleAnnotationExecute(args)}
                        onSessionFocused={(sessionID) => focusAnnotationSession(sessionID)}
                      />
                    </Show>
                    <Show when={key === "review"}>
                      <Show
                        when={selectedChapterId()}
                        fallback={<div class="px-4 py-3 text-xs text-v2-text-text-faint">未选中章节</div>}
                      >
                        {(id) => <ReviewPanel novelID={novelID()} chapterID={id()} />}
                      </Show>
                    </Show>
                    <Show when={key === "ai-artifacts"}>
                      <AiArtifactsPanel novelID={novelID} selectedChapterId={selectedChapterId} />
                    </Show>
                  </div>
                )}
              </Show>
            </div>

            {/* 右栏：随行区 — 图标列 + 面板区；宽度 = 设定值（D1），左缘拖拽手柄可调（D3） */}
            <aside
              classList={{ hidden: railCollapsed() }}
              class="group relative border-l border-v2-border-border-base flex min-h-0 shrink-0"
              style={{ width: `${railPaneWidth()}px` }}
            >
              {panelEdgeRail("right")}
              <div classList={{ hidden: railCollapsed() }} class="flex min-h-0 flex-1">
                <ResizeHandle
                  direction="horizontal"
                  edge="start"
                  size={railPaneWidth()}
                  min={RAIL_PANE_MIN_WIDTH}
                  max={paneMaxWidth(bodyWidth(), 0)}
                  collapseThreshold={RAIL_PANE_MIN_WIDTH}
                  onResize={setDragRailWidth}
                  onCollapseChange={(dragging) => {
                    if (!dragging) commitRailWidth()
                  }}
                  onCollapse={() => {
                    // 拖到最小宽度再向外拽 = 手动收起（D3）：提交 min 为设定宽度，再展开按 320px 显示
                    setDragRailWidth(null)
                    setLayout("railWidth", RAIL_PANE_MIN_WIDTH)
                    setLayout("railManual", true)
                  }}
                  onDblClick={() => {
                    // 双击重置默认宽度（D3）：mousedown 对 e.detail > 1 早退，不与拖拽冲突
                    setDragRailWidth(null)
                    setLayout("railWidth", null)
                  }}
                />
                {/* 面板区 */}
                <div class="flex-1 min-w-0 flex flex-col min-h-0">
                  {/* 对话面板：常驻挂载（display 切换保持会话状态不重置） */}
                  <div
                    class="relative flex flex-col flex-1 min-h-0"
                    style={{ display: railPanel() === "chat" ? "flex" : "none" }}
                  >
                    <NovelSessionSwitcher dir={params.dir!} novelID={novelID()} />
                    <Show
                      when={params.id}
                      fallback={
                        <Show
                          // 有待回跳目标时保持占位：重试成功到定址落地之间不闪出懒创建空态
                          when={boundSessions.status === "success" && adoptDecision().kind === "stay"}
                          fallback={
                            // 回跳决策未确认（失败 / 重试期）时不呈现懒创建空态：
                            // 失败占位 + 重试入口与切换器一致，重试成功后由回跳决策定址
                            <div
                              data-slot="novel-chat-bindings-error"
                              class="flex flex-col flex-1 items-center justify-center gap-3 px-6 text-center"
                            >
                              <p class="text-sm text-v2-text-text-muted">
                                {boundSessions.isError && !boundSessions.isFetching
                                  ? "会话列表加载失败"
                                  : language.t("common.loading")}
                              </p>
                              <Show when={boundSessions.isError}>
                                <ButtonV2
                                  variant="ghost-muted"
                                  size="small"
                                  disabled={boundSessions.isFetching}
                                  onClick={() => void boundSessions.refetch()}
                                >
                                  重试
                                </ButtonV2>
                              </Show>
                            </div>
                          }
                        >
                          <NovelChatEmptyState
                            dir={params.dir!}
                            novelID={novelID()}
                            novel={data.novel}
                            zeroSettings={zeroSettings()}
                          />
                        </Show>
                      }
                    >
                      <div class="flex-1 min-h-0 overflow-y-auto">
                        <SessionRouteErrorBoundary sessionID={params.id} returnTo={`/${params.dir}/novel/${novelID()}`}>
                          {/* 与主区一致的面板级 Suspense 截断：会话页/输入框冷挂载挂起时就地兜底，
                              不冒泡布局层全局 Suspense 摘插整棵工作台（避免侧栏滚动偏移被清零） */}
                          <Suspense>
                            <WorkspaceSessionGate sessionID={() => params.id}>
                              <SessionPage />
                            </WorkspaceSessionGate>
                          </Suspense>
                        </SessionRouteErrorBoundary>
                      </div>
                      {/* 已绑定空会话（如新建轻会话后未发消息）：时间线就绪且无用户消息时
                          提供与空态一致的建议 chip，点击直接发入当前会话 */}
                      <Show when={emptySessionChipVisible()}>
                        <div class="absolute bottom-24 left-1/2 z-10 -translate-x-1/2">
                          <ChatSuggestionChip
                            suggestion={language.t("novel.writing.writeNextChapter")}
                            onPick={(text) => void sendToCurrentSession(text)}
                          />
                        </div>
                      </Show>
                    </Show>
                  </div>

                  {/* 检视面板：按需挂载（solid-query 缓存兜底）；chat 激活时必须隐藏——
                      两个 flex-1 兄弟会平分栏高，常驻包裹层会把对话面板挤到半格 */}
                  <div
                    classList={{ hidden: railPanel() === "chat" }}
                    class="flex-1 min-h-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  >
                    <Show when={railPanel() === "techniques"}>
                      <PanelTechniques novelID={novelID()} />
                    </Show>
                    <Show when={railPanel() === "characters"}>
                      <PanelCharacters
                        novelID={novelID}
                        selectedChapterId={selectedChapterId}
                        chapters={data.chapters}
                      />
                    </Show>
                    <Show when={railPanel() === "foreshadow"}>
                      <PanelForeshadow
                        novelID={novelID}
                        selectedChapterId={selectedChapterId}
                        chapters={data.chapters}
                      />
                    </Show>
                    <Show when={railPanel() === "tension"}>
                      <TensionChart novelID={novelID} selectedChapterId={selectedChapterId} chapters={data.chapters} />
                    </Show>
                    <Show when={railPanel() === "structure"}>
                      <StructurePanel
                        novelID={novelID}
                        selectedVolumeId={() => {
                          const ch = data.chapters.find((c: { id: string }) => c.id === selectedChapterId())
                          return ch?.volumeId ?? null
                        }}
                      />
                    </Show>
                    <Show when={railPanel() === "annotations"}>
                      <AnnotationPanel
                        novelID={novelID}
                        targetType="chapter"
                        targetID={selectedChapterId}
                        onExecute={(args) => handleAnnotationExecute(args)}
                        onSessionFocused={(sessionID) => focusAnnotationSession(sessionID)}
                      />
                    </Show>
                    <Show when={railPanel() === "review"}>
                      <Show
                        when={selectedChapterId()}
                        fallback={<div class="px-4 py-3 text-xs text-v2-text-text-faint">未选中章节</div>}
                      >
                        {(id) => <ReviewPanel novelID={novelID()} chapterID={id()} />}
                      </Show>
                    </Show>
                    <Show when={railPanel() === "ai-artifacts"}>
                      <AiArtifactsPanel novelID={novelID} selectedChapterId={selectedChapterId} />
                    </Show>
                  </div>
                </div>
              </div>

              <Show when={!railCollapsed() && !dragRailWidth()}>
                <div class="flex flex-col items-center gap-1 py-3 px-1.5 border-l border-v2-border-border-base shrink-0">
                  <For each={RAIL_PANELS}>
                    {(item) => {
                      const label = "label" in item ? item.label : language.t(item.labelKey)
                      return (
                        <TooltipV2 placement="left" value={label}>
                          <IconButtonV2
                            type="button"
                            variant="ghost-muted"
                            size="normal"
                            state={railPanel() === item.key ? "pressed" : "rest"}
                            icon={<Icon name={item.icon} size="small" />}
                            aria-label={label}
                            onClick={() => openRailPanel(item.key)}
                          />
                        </TooltipV2>
                      )
                    }}
                  </For>
                </div>
              </Show>
            </aside>
            {collapsedEdgeRail("right")}
          </div>
        </div>
      </Show>
    </Show>
  )
}

/**
 * 书内会话的 not-found 兜底（承接旧独立会话路由的 lineage 语义，session-book-only）：
 * 会话被删除（本端归档、其他客户端删除）后 lineage 落定但缓存缺失时抛出 not-found，
 * 由外层 SessionRouteErrorBoundary 渲染"会话无法找到"兜底；lineage 未命中期间不挂载
 * 会话页（与旧路由 Show when={directory()} 一致，避免给不存在的会话搭 UI）。
 */
function WorkspaceSessionGate(props: ParentProps<{ sessionID: () => string | undefined }>) {
  const serverSync = useServerSync()
  const current = createSessionLineage(
    () => props.sessionID() ?? "",
    () => serverSync().session.lineage,
  )
  return <Show when={props.sessionID() ? current() : false}>{props.children}</Show>
}
