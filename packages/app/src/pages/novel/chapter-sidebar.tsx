import { createMemo, createEffect, createSignal, onCleanup, For, Show, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { ButtonV2 } from "@opennovel-ai/ui/v2/button-v2"
import { IconButtonV2 } from "@opennovel-ai/ui/v2/icon-button-v2"
import { SelectV2 } from "@opennovel-ai/ui/v2/select-v2"
import { TextInputV2 } from "@opennovel-ai/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { usePendingApprovalCount } from "@/context/novel-approval"
import {
  useCreateChapter,
  useDeleteChapter,
  useCreateVolume,
  useUpdateVolume,
  useDeleteVolume,
  useMoveChapter,
  useUpdateChapter,
  useNovelSearch,
} from "@/context/novel-queries"
import type { ServerNovelVolumesOutput, ServerNovelChaptersOutput } from "@opennovel-ai/client"

// ─── Status color mapping ───

const STATUS_COLORS: Record<string, string> = {
  planned: "bg-v2-icon-icon-muted",
  draft: "bg-v2-icon-icon-muted",
  outline: "bg-v2-icon-icon-muted",
  failed: "bg-v2-state-fg-danger",
  drafting: "bg-v2-state-fg-info",
  audited: "bg-v2-state-fg-warning",
  revised: "bg-v2-state-fg-warning",
  pending_review: "bg-v2-state-fg-warning",
  final: "bg-v2-state-fg-success",
  rejected: "bg-v2-state-fg-danger",
  published: "bg-v2-state-fg-success",
}

function statusDotColor(status: string): string {
  return STATUS_COLORS[status] ?? "bg-v2-icon-icon-muted"
}

// ─── Props ───

type ChapterSidebarProps = {
  novelID: string
  volumes: ServerNovelVolumesOutput
  chapters: ServerNovelChaptersOutput
  selectedChapterId: string | null
  onSelectChapter: (id: string) => void
}

// ─── Component ───

export default function ChapterSidebar(props: ChapterSidebarProps) {
  const language = useLanguage()
  const createChapter = useCreateChapter()
  const deleteChapter = useDeleteChapter()
  const createVolume = useCreateVolume()
  const updateVolume = useUpdateVolume()
  const deleteVolume = useDeleteVolume()
  const [isAdding, setIsAdding] = createSignal(false)
  const [newTitle, setNewTitle] = createSignal("")
  const [searchQuery, setSearchQuery] = createSignal("")
  const search = useNovelSearch(() => props.novelID, searchQuery)
  const searching = createMemo(() => searchQuery().trim().length > 0)
  const [ui, setUi] = createStore({
    addingVolume: false,
    volumeTitle: "",
    renamingId: null as string | null,
    renameDraft: "",
    deletingVolumeId: null as string | null,
    deletingChapterId: null as string | null,
    editingChapterId: null as string | null,
  })

  const pendingCount = createMemo(() => usePendingApprovalCount(props.chapters))

  const volumesSorted = createMemo(() => [...props.volumes].sort((a, b) => a.order - b.order))

  const chaptersByVolume = createMemo(() => {
    const map = new Map<string, ServerNovelChaptersOutput>()

    for (const ch of props.chapters) {
      if (ch.volumeId) {
        const existing = map.get(ch.volumeId) ?? []
        map.set(ch.volumeId, [...existing, ch])
      }
    }

    // Sort chapters within each volume by order
    for (const [id, list] of map) {
      map.set(
        id,
        [...list].sort((a, b) => a.order - b.order),
      )
    }

    const ungrouped = [...props.chapters].filter((ch) => !ch.volumeId).sort((a, b) => a.order - b.order)

    return { grouped: map, ungrouped }
  })

  const empty = () => props.chapters.length === 0

  // 列表可见性信号：侧栏收起为祖先 display:none，IO 报告不交叉；展开恢复后信号翻转触发选中行补定位
  let listRef: HTMLDivElement | undefined
  const [listVisible, setListVisible] = createSignal(false)
  createEffect(() => {
    const el = listRef
    if (!el || typeof IntersectionObserver === "undefined") {
      setListVisible(true)
      return
    }
    const observer = new IntersectionObserver(([entry]) => setListVisible(entry?.isIntersecting ?? false))
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  })

  async function submitNewChapter() {
    const title = newTitle().trim()
    if (!title) {
      setIsAdding(false)
      setNewTitle("")
      return
    }
    await createChapter.mutateAsync({ novelID: props.novelID, title })
    setNewTitle("")
    setIsAdding(false)
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault()
      void submitNewChapter()
    }
    if (e.key === "Escape") {
      setIsAdding(false)
      setNewTitle("")
    }
  }

  async function submitNewVolume() {
    const title = ui.volumeTitle.trim()
    if (!title) {
      setUi({ addingVolume: false, volumeTitle: "" })
      return
    }
    await createVolume.mutateAsync({ novelID: props.novelID, title })
    setUi({ addingVolume: false, volumeTitle: "" })
  }

  function handleVolumeKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault()
      void submitNewVolume()
    }
    if (e.key === "Escape") setUi({ addingVolume: false, volumeTitle: "" })
  }

  async function submitRename(volumeID: string) {
    const title = ui.renameDraft.trim()
    if (title) await updateVolume.mutateAsync({ novelID: props.novelID, volumeID, title })
    setUi({ renamingId: null, renameDraft: "" })
  }

  function handleRenameKeyDown(e: KeyboardEvent, volumeID: string) {
    if (e.key === "Enter") {
      e.preventDefault()
      void submitRename(volumeID)
    }
    if (e.key === "Escape") setUi({ renamingId: null, renameDraft: "" })
  }

  return (
  // h-full：外层容器（workspace 左栏列表宿主）是普通 overflow 容器而非 flex 容器，
  // flex-1 在其下无效，不钉高度会让整栏随内容撑开、滚动落在外层（搜索框滚出视野）
  <div class="flex h-full flex-col flex-1 min-h-0">
      {/* Header */}
      <div class="flex items-center justify-between px-4 py-3 border-b border-v2-border-border-base">
        <h2 class="text-sm font-semibold text-v2-text-text-base">{language.t("novel.chapter.title")}</h2>
        <div class="flex items-center gap-2">
          <Show when={pendingCount() > 0}>
            <span class="px-1.5 py-0.5 text-[10px] font-medium rounded-full bg-v2-background-bg-accent text-v2-text-text-contrast leading-none">
              {pendingCount()}
            </span>
          </Show>
          {/* New chapter */}
          <Show
            when={isAdding()}
            fallback={
              <IconButtonV2
                onClick={() => setIsAdding(true)}
                variant="ghost-muted"
                size="small"
                type="button"
                title={language.t("novel.chapter.new")}
                icon={<span class="text-sm leading-none">+</span>}
              />
            }
          >
            <div class="w-32">
              <TextInputV2
                fluid
                type="text"
                value={newTitle()}
                onInput={(e) => setNewTitle(e.currentTarget.value)}
                onKeyDown={handleKeyDown}
                onBlur={() => void submitNewChapter()}
                placeholder={language.t("novel.chapter.newPlaceholder")}
                autofocus
              />
            </div>
          </Show>
          {/* New volume */}
          <Show
            when={ui.addingVolume}
            fallback={
              <IconButtonV2
                onClick={() => setUi("addingVolume", true)}
                variant="ghost-muted"
                size="small"
                type="button"
                title={language.t("novel.volume.new")}
                icon={<span class="text-xs leading-none">⊞</span>}
              />
            }
          >
            <div class="w-28">
              <TextInputV2
                fluid
                type="text"
                value={ui.volumeTitle}
                onInput={(e) => setUi("volumeTitle", e.currentTarget.value)}
                onKeyDown={handleVolumeKeyDown}
                onBlur={() => void submitNewVolume()}
                placeholder={language.t("novel.volume.newPlaceholder")}
                autofocus
              />
            </div>
          </Show>
        </div>
      </div>

      {/* Search */}
      <div class="px-4 py-3 border-b border-v2-border-border-base">
        <TextInputV2
          fluid
          type="text"
          value={searchQuery()}
          onInput={(e) => setSearchQuery(e.currentTarget.value)}
          placeholder={language.t("novel.search.placeholder")}
        />
      </div>

      {/* List */}
      <div ref={listRef} data-testid="chapter-list-scroll" class="flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Show
          when={!searching()}
          fallback={
            <Show
              when={(search.data ?? []).length > 0}
              fallback={
                <p class="px-4 py-3 text-xs text-v2-text-text-faint">
                  {search.isLoading ? language.t("novel.workspace.loading") : language.t("novel.search.noResults")}
                </p>
              }
            >
              <div class="py-1">
                <For each={search.data ?? []}>
                  {(hit) => (
                    <button
                      onClick={() => {
                        props.onSelectChapter(hit.chapterId)
                        setSearchQuery("")
                      }}
                      class="w-full text-left px-4 py-2.5 hover:bg-v2-overlay-simple-overlay-hover transition-colors"
                      type="button"
                    >
                      <p class="text-sm text-v2-text-text-base truncate">{hit.title}</p>
                      <p class="mt-0.5 text-xs text-v2-text-text-muted line-clamp-2">{hit.snippet}</p>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          }
        >
          <Show when={!empty()} fallback={<EmptyState />}>
            <div class="py-1">
              <For each={volumesSorted()}>
                {(volume) => {
                  // 响应式读取：reconcile 保持卷引用稳定后，卷内章节增删/调序仍需驱动内层 <For> 更新
                  const chapters = () => chaptersByVolume().grouped.get(volume.id) ?? []
                  return (
                    <div>
                      {/* Volume header */}
                      <div class="group relative flex items-center gap-1 px-4 pt-3 pb-1.5 text-xs font-medium text-v2-text-text-muted">
                        <Show
                          when={ui.renamingId === volume.id}
                          fallback={
                            <>
                              <span class="flex-1 truncate min-w-0">
                                {language.t("novel.chapter.volume", { number: volume.order })} · {volume.title}
                              </span>
                              <Show
                                when={ui.deletingVolumeId === volume.id}
                                fallback={
                                  <div class="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                    <IconButtonV2
                                      onClick={() => setUi({ renamingId: volume.id, renameDraft: volume.title })}
                                      variant="ghost-muted"
                                      size="small"
                                      type="button"
                                      title={language.t("novel.volume.rename")}
                                      icon={<span class="text-[10px] leading-none">✎</span>}
                                    />
                                    <IconButtonV2
                                      onClick={() => setUi("deletingVolumeId", volume.id)}
                                      variant="ghost-muted"
                                      size="small"
                                      class="[&:hover>*]:text-v2-state-fg-danger"
                                      type="button"
                                      title={language.t("common.action.delete")}
                                      icon={<span class="text-[10px] leading-none">×</span>}
                                    />
                                  </div>
                                }
                              >
                                <ButtonV2
                                  onClick={() => {
                                    void deleteVolume.mutateAsync({ novelID: props.novelID, volumeID: volume.id })
                                    setUi("deletingVolumeId", null)
                                  }}
                                  variant="danger"
                                  size="small"
                                  class="shrink-0"
                                  type="button"
                                  title={language.t("novel.volume.confirmDelete")}
                                >
                                  {language.t("common.action.confirm")}
                                </ButtonV2>
                                <ButtonV2
                                  onClick={() => setUi("deletingVolumeId", null)}
                                  variant="outline"
                                  size="small"
                                  class="shrink-0"
                                  type="button"
                                >
                                  {language.t("common.action.cancel")}
                                </ButtonV2>
                              </Show>
                            </>
                          }
                        >
                          <TextInputV2
                            fluid
                            type="text"
                            value={ui.renameDraft}
                            onInput={(e) => setUi("renameDraft", e.currentTarget.value)}
                            onKeyDown={(e) => handleRenameKeyDown(e, volume.id)}
                            onBlur={() => void submitRename(volume.id)}
                            autofocus
                          />
                        </Show>
                      </div>
                      <For each={chapters()}>
                        {(chapter) => (
                          <ChapterRow
                            novelID={props.novelID}
                            chapter={chapter}
                            volumes={props.volumes}
                            isSelected={props.selectedChapterId === chapter.id}
                            listVisible={listVisible}
                            isDeleting={ui.deletingChapterId === chapter.id}
                            isEditing={ui.editingChapterId === chapter.id}
                            onSelect={() => props.onSelectChapter(chapter.id)}
                            onRequestDelete={() => setUi("deletingChapterId", chapter.id)}
                            onCancelDelete={() => setUi("deletingChapterId", null)}
                            onConfirmDelete={() => {
                              void deleteChapter.mutateAsync({ novelID: props.novelID, chapterID: chapter.id })
                              setUi("deletingChapterId", null)
                            }}
                            onRequestEdit={() => setUi("editingChapterId", chapter.id)}
                            onCancelEdit={() => setUi("editingChapterId", null)}
                          />
                        )}
                      </For>
                    </div>
                  )
                }}
              </For>

              {/* Ungrouped chapters (no volumeId) */}
              <Show when={chaptersByVolume().ungrouped.length > 0}>
                <div class="px-4 pt-3 pb-1.5 text-xs font-medium text-v2-text-text-muted">
                  {language.t("novel.chapter.title")}
                </div>
                <For each={chaptersByVolume().ungrouped}>
                  {(chapter) => (
                    <ChapterRow
                      novelID={props.novelID}
                      chapter={chapter}
                      volumes={props.volumes}
                      isSelected={props.selectedChapterId === chapter.id}
                      listVisible={listVisible}
                      isDeleting={ui.deletingChapterId === chapter.id}
                      isEditing={ui.editingChapterId === chapter.id}
                      onSelect={() => props.onSelectChapter(chapter.id)}
                      onRequestDelete={() => setUi("deletingChapterId", chapter.id)}
                      onCancelDelete={() => setUi("deletingChapterId", null)}
                      onConfirmDelete={() => {
                        void deleteChapter.mutateAsync({ novelID: props.novelID, chapterID: chapter.id })
                        setUi("deletingChapterId", null)
                      }}
                      onRequestEdit={() => setUi("editingChapterId", chapter.id)}
                      onCancelEdit={() => setUi("editingChapterId", null)}
                    />
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </Show>
      </div>

      <Show when={pendingCount() > 0}>
        <div class="px-4 py-2.5 text-xs text-v2-text-text-muted border-t border-v2-border-border-base">
          {language.t("novel.approval.pending")}: {pendingCount()}
        </div>
      </Show>
    </div>
  )
}

// ─── Chapter row ───

function ChapterRow(props: {
  novelID: string
  chapter: ServerNovelChaptersOutput[number]
  volumes: ServerNovelVolumesOutput
  isSelected: boolean
  listVisible: Accessor<boolean>
  isDeleting: boolean
  isEditing: boolean
  onSelect: () => void
  onRequestDelete: () => void
  onCancelDelete: () => void
  onConfirmDelete: () => void
  onRequestEdit: () => void
  onCancelEdit: () => void
}) {
  const language = useLanguage()
  const moveChapter = useMoveChapter()
  const updateChapter = useUpdateChapter()
  const [editTitle, setEditTitle] = createSignal(props.chapter.title)
  const [editStatus, setEditStatus] = createSignal(props.chapter.status)
  const [editVolumeId, setEditVolumeId] = createSignal(props.chapter.volumeId ?? "")

  const STATUSES = [
    "planned",
    "draft",
    "outline",
    "drafting",
    "audited",
    "revised",
    "pending_review",
    "final",
    "rejected",
    "published",
    "failed",
  ]

  const volumeOptions = createMemo(() => [{ id: "", title: language.t("novel.chapter.ungrouped") }, ...props.volumes])

  function move(action: "up" | "down") {
    void moveChapter.mutateAsync({ novelID: props.novelID, chapterID: props.chapter.id, action })
  }

  async function saveEdit() {
    const title = editTitle().trim()
    if (title && (title !== props.chapter.title || editStatus() !== props.chapter.status)) {
      await updateChapter.mutateAsync({
        novelID: props.novelID,
        chapterID: props.chapter.id,
        title,
        status: editStatus(),
      })
    }
    const targetVolume = editVolumeId()
    if (targetVolume !== (props.chapter.volumeId ?? "")) {
      await moveChapter.mutateAsync({
        novelID: props.novelID,
        chapterID: props.chapter.id,
        action: "to-volume",
        volumeId: targetVolume || undefined,
      })
    }
    props.onCancelEdit()
  }

  // 定位需列表可见：侧栏收起（display:none）期间切章时浏览器无法滚动，展开后 listVisible 翻转触发补定位
  let rowRef: HTMLDivElement | undefined
  createEffect(() => {
    if (!props.isSelected || !props.listVisible()) return
    const el = rowRef
    if (!el) return

    // 以取消旗标区分组件销毁与上层边界暂时摘出；按时间预算等待非零布局，页面不可见时挂起等待唤醒。
    // 行与视口有任意交集（含部分可见）即视为已就位——nearest 对贴边/出视口行会补全到底边。
    // 上层 Suspense 同帧摘出再插回（如 textContent="" 清空后重挂）会清零 scrollTop 且不触发 IO，
    // 故需经 MutationObserver 确认一个完整帧内未再发生摘出才算完成；停止后不再干预手动滚动。
    const MAX_WAIT_MS = 3000
    let cancelled = false
    let frame: number | undefined
    let detached = false
    let confirmed = false
    let budgetStart = performance.now()

    const schedule = () => {
      if (cancelled || frame !== undefined) return
      frame = requestAnimationFrame(settle)
    }

    const cleanup = () => {
      cancelled = true
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      observer.disconnect()
      document.removeEventListener("visibilitychange", onWake)
      window.removeEventListener("focus", onWake)
    }

    const onWake = () => {
      if (cancelled || document.visibilityState === "hidden") return
      budgetStart = performance.now()
      schedule()
    }

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node === el || (node instanceof Element && node.contains(el))) {
            detached = true
            confirmed = false
            schedule()
            return
          }
        }
      }
    })

    const settle = () => {
      frame = undefined
      if (cancelled || document.visibilityState === "hidden") return
      // 被上层 Suspense/边界暂时摘出文档时组件尚未销毁，继续等待重挂且不消耗布局等待预算
      if (!el.isConnected) {
        detached = false
        confirmed = false
        budgetStart = performance.now()
        schedule()
        return
      }
      const list = el.closest<HTMLElement>("[data-testid='chapter-list-scroll']")
      const listRect = list?.getBoundingClientRect()
      const rowRect = el.getBoundingClientRect()
      if (listRect && listRect.height > 0 && listRect.width > 0 && rowRect.height > 0 && rowRect.width > 0) {
        if (rowRect.bottom > listRect.top && rowRect.top < listRect.bottom) {
          if (confirmed && !detached) {
            // 视口已就位：停止逐帧轮询但保留 MutationObserver 待命——切书后次要查询迟到返回
            // 仍可能触发上层 Suspense 摘出再插回（scrollTop 被清零且不触发 IO），届时由 observer 唤醒补定位；
            // 用户手动滚动不产生节点移除记录，不会被打断。卸载/切章/不可见时由 onCleanup 彻底断开。
            return
          }
          detached = false
          confirmed = true
          schedule()
          return
        }
        if (performance.now() - budgetStart >= MAX_WAIT_MS) {
          cleanup()
          return
        }
        el.scrollIntoView({ block: "nearest", behavior: "auto" })
        detached = false
        confirmed = false
        schedule()
        return
      }
      if (performance.now() - budgetStart >= MAX_WAIT_MS) {
        cleanup()
        return
      }
      schedule()
    }

    observer.observe(document.documentElement, { childList: true, subtree: true })
    document.addEventListener("visibilitychange", onWake)
    window.addEventListener("focus", onWake)
    onCleanup(cleanup)

    if (document.visibilityState !== "hidden") schedule()
  })

  return (
    <div
      ref={rowRef}
      data-testid={`chapter-row-${props.chapter.id}`}
      class={`group relative w-full border-l-2 border-transparent text-left text-sm transition-colors hover:bg-v2-overlay-simple-overlay-hover ${
        props.isSelected
          ? "border-v2-background-bg-accent bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base"
          : "text-v2-text-text-muted"
      }`}
    >
      <div
        class="flex items-center gap-2 px-4 py-2.5 cursor-pointer"
        onClick={props.onSelect}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") props.onSelect()
        }}
      >
        {/* Status dot */}
        <span
          class={`shrink-0 w-2 h-2 rounded-full ${statusDotColor(props.chapter.status)}`}
          title={language.t(`novel.chapter.status.${props.chapter.status}`)}
        />

        {/* Order number */}
        <span class="shrink-0 w-5 text-right text-xs tabular-nums text-v2-text-text-faint">{props.chapter.order}</span>

        {/* Title */}
        <span class="flex-1 truncate min-w-0">{props.chapter.title}</span>

        <Show
          when={props.isDeleting}
          fallback={
            <>
              {/* Split cleaning pending badge */}
              <Show when={props.chapter.splitCleaningPending}>
                <span
                  class="shrink-0 rounded border border-v2-state-border-warning bg-v2-state-bg-warning px-1 text-[10px] text-v2-state-fg-warning group-hover:opacity-0"
                  title="落章清洗字数偏差超限，已按存档原文保底落章，待补清洗"
                >
                  待补清洗
                </span>
              </Show>
              {/* Word count */}
              <span class="shrink-0 text-xs tabular-nums text-v2-text-text-faint group-hover:opacity-0">
                {language.t("novel.chapter.wordCount", { count: props.chapter.wordCount })}
              </span>
              {/* Hover actions: absolutely positioned so they don't squeeze the title */}
              <div class="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                {/* Reorder */}
                <IconButtonV2
                  onClick={(e) => {
                    e.stopPropagation()
                    move("up")
                  }}
                  variant="ghost-muted"
                  size="small"
                  type="button"
                  title={language.t("novel.chapter.moveUp")}
                  icon={<span class="text-[10px] leading-none">↑</span>}
                />
                <IconButtonV2
                  onClick={(e) => {
                    e.stopPropagation()
                    move("down")
                  }}
                  variant="ghost-muted"
                  size="small"
                  type="button"
                  title={language.t("novel.chapter.moveDown")}
                  icon={<span class="text-[10px] leading-none">↓</span>}
                />
                {/* Edit */}
                <IconButtonV2
                  onClick={(e) => {
                    e.stopPropagation()
                    setEditTitle(props.chapter.title)
                    setEditStatus(props.chapter.status)
                    setEditVolumeId(props.chapter.volumeId ?? "")
                    props.onRequestEdit()
                  }}
                  variant="ghost-muted"
                  size="small"
                  type="button"
                  title={language.t("novel.chapter.edit")}
                  icon={<span class="text-[10px] leading-none">✎</span>}
                />
                {/* Delete */}
                <IconButtonV2
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onRequestDelete()
                  }}
                  variant="ghost-muted"
                  size="small"
                  class="[&:hover>*]:text-v2-state-fg-danger"
                  type="button"
                  title={language.t("novel.chapter.confirmDelete")}
                  icon={<span class="text-[10px] leading-none">×</span>}
                />
              </div>
            </>
          }
        >
          <ButtonV2
            onClick={(e: MouseEvent) => {
              e.stopPropagation()
              props.onConfirmDelete()
            }}
            variant="danger"
            size="small"
            class="shrink-0"
            type="button"
          >
            {language.t("common.action.confirm")}
          </ButtonV2>
          <ButtonV2
            onClick={(e: MouseEvent) => {
              e.stopPropagation()
              props.onCancelDelete()
            }}
            variant="outline"
            size="small"
            class="shrink-0"
            type="button"
          >
            {language.t("common.action.cancel")}
          </ButtonV2>
        </Show>
      </div>

      {/* Edit row */}
      <Show when={props.isEditing}>
        <div class="px-4 pb-2 space-y-1.5" onClick={(e) => e.stopPropagation()}>
          <TextInputV2
            fluid
            type="text"
            value={editTitle()}
            onInput={(e) => setEditTitle(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveEdit()
              if (e.key === "Escape") props.onCancelEdit()
            }}
          />
          <div class="flex items-center gap-1.5">
            <SelectV2
              options={STATUSES}
              current={editStatus()}
              label={(s) => language.t(`novel.chapter.status.${s}`)}
              onSelect={(s) => {
                if (s) setEditStatus(s)
              }}
              class="flex-1 min-w-0"
            />
            <SelectV2
              options={volumeOptions()}
              current={volumeOptions().find((v) => v.id === editVolumeId())}
              value={(v) => v.id}
              label={(v) => v.title}
              onSelect={(v) => setEditVolumeId(v?.id ?? "")}
              class="flex-1 min-w-0"
            />
          </div>
          <div class="flex items-center gap-1.5">
            <ButtonV2
              onClick={() => void saveEdit()}
              disabled={updateChapter.isPending || moveChapter.isPending}
              variant="contrast"
              size="small"
              type="button"
            >
              {language.t("common.action.save")}
            </ButtonV2>
            <ButtonV2 onClick={props.onCancelEdit} variant="outline" size="small" type="button">
              {language.t("common.action.cancel")}
            </ButtonV2>
          </div>
        </div>
      </Show>
    </div>
  )
}

// ─── Empty state ───

function EmptyState() {
  const language = useLanguage()
  return (
    <div class="flex flex-col items-center justify-center h-full px-6 text-center">
      <p class="text-sm text-v2-text-text-faint">{language.t("novel.chapter.empty")}</p>
    </div>
  )
}
