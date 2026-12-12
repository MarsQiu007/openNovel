/**
 * 工具改进日志的失败恢复对话框与只读诊断面板（tool-insight-trustworthy-loop 任务 5.2）。
 * 诊断默认只展示元数据；完整参数/返回仅在用户点击「查看完整内容」时经本地会话历史按需读取，
 * 不写入日志、不进入任何模型请求。文案按仓库约束使用内联简体中文。
 */
import { createEffect, createMemo, createSignal, For, on, Show, type Component } from "solid-js"
import { createQuery } from "@tanstack/solid-query"
import { Button } from "@opennovel-ai/ui/button"
import { Spinner } from "@opennovel-ai/ui/spinner"
import { TextField } from "@opennovel-ai/ui/text-field"
import { Tag } from "@opennovel-ai/ui/v2/badge-v2"
import { ButtonV2 } from "@opennovel-ai/ui/v2/button-v2"
import {
  DialogBody,
  DialogV2,
  DialogFooter,
  DialogHeader,
  DialogTitleGroup,
} from "@opennovel-ai/ui/v2/dialog-v2"
import { useDialog } from "@opennovel-ai/ui/context/dialog"
import type { ServerSDK } from "@/context/server-sdk"
import { showToast } from "@/utils/toast"
import {
  buildDiagnosticsParams,
  dispositionLabel,
  EMPTY_DIAGNOSTIC_FILTERS,
  failureKindLabel,
  feedbackScopeLabel,
  organizeStatusLabel,
  settlementLabel,
  type DiagnosticFilterDraft,
} from "./settings-tool-insight-logic"

type ToolInsightClient = ReturnType<ServerSDK["createClient"]>
type DiagnosticsEntry = Awaited<ReturnType<ToolInsightClient["toolInsight"]["diagnostics"]>>["data"] extends infer R
  ? R extends { entries: Array<infer E> }
    ? E
    : never
  : never

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export const ToolInsightRecoveryDialog: Component<{
  client: ToolInsightClient
  onSettled: () => void
}> = (props) => {
  const dialog = useDialog()
  const [selected, setSelected] = createSignal<ReadonlySet<string>>()
  const [running, setRunning] = createSignal(false)
  const [report, setReport] = createSignal<Array<{ fingerprint: string; status: "organized" | "failed" | "skipped"; reason?: string }>>()

  const previewQuery = createQuery(() => ({
    queryKey: ["tool-insight", "recovery-preview", props.client],
    queryFn: async () => {
      const result = await props.client.toolInsight.recoveryPreview()
      return result.data
    },
  }))

  const targets = () => previewQuery.data?.targets ?? []
  const isChecked = (fingerprint: string) => selected()?.has(fingerprint) ?? true
  const chosen = () => targets().filter((target) => isChecked(target.fingerprint)).map((target) => target.fingerprint)
  const maxRequests = createMemo(() => {
    const preview = previewQuery.data
    if (!preview || preview.totalFingerprints === 0) return 0
    return Math.round((chosen().length / preview.totalFingerprints) * preview.maxModelRequests)
  })

  const toggle = (fingerprint: string) => {
    if (running()) return
    const next = new Set(chosen().length === targets().length && selected() === undefined ? targets().map((t) => t.fingerprint) : selected() ?? targets().map((t) => t.fingerprint))
    if (next.has(fingerprint)) next.delete(fingerprint)
    else next.add(fingerprint)
    setSelected(next)
  }

  const confirm = async () => {
    const fingerprints = chosen()
    if (fingerprints.length === 0 || running()) return
    setRunning(true)
    try {
      const result = await props.client.toolInsight.recoveryConfirm({ confirm: true, fingerprints })
      setReport(result.data?.items ?? [])
      props.onSettled()
    } catch (error) {
      showToast({ variant: "error", title: "失败恢复执行失败", description: describeError(error) })
    } finally {
      setRunning(false)
    }
  }

  return (
    <DialogV2 fit size="large">
      <DialogHeader hideClose={running()}>
        <DialogTitleGroup
          title="恢复失败归因"
          description="仅继续整理各问题剩余待整理证据，不重跑已整理内容，不修改原始证据、出现次数与历史反馈。"
        />
      </DialogHeader>
      <DialogBody class="flex max-h-[50vh] flex-col gap-2 overflow-y-auto px-4 pb-2">
        <Show when={previewQuery.isLoading}>
          <div class="flex items-center gap-2 py-4 text-12-regular text-text-weak">
            <Spinner /> 正在读取失败任务预览…
          </div>
        </Show>
        <Show when={previewQuery.isError}>
          <span class="text-12-regular text-text-danger">{describeError(previewQuery.error)}</span>
        </Show>
        <Show when={report() === undefined && previewQuery.data}>
          <div class="text-12-regular text-text-weak">
            已选 {chosen().length} / {previewQuery.data?.totalFingerprints ?? 0} 项，本次确认最多创建 {maxRequests()} 次模型请求（每项最多尝试 2 次），串行执行，不授权后续自动重试。
          </div>
          <For each={targets()}>
            {(target) => (
              <label class="flex cursor-pointer items-start gap-2 rounded-md border border-border-weak-base px-3 py-2">
                <input
                  type="checkbox"
                  class="mt-0.5"
                  checked={isChecked(target.fingerprint)}
                  disabled={running()}
                  onChange={() => toggle(target.fingerprint)}
                />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="text-13-medium text-text-strong">{target.title}</span>
                  <span class="text-11-regular text-text-weak">
                    {target.tool} · 待整理证据 {target.pendingCount} 条 · {failureKindLabel(target.failureKind ?? undefined)}
                  </span>
                  <Show when={target.organizeError}>
                    <span class="break-all text-11-regular text-text-weak">{target.organizeError}</span>
                  </Show>
                </div>
              </label>
            )}
          </For>
          <Show when={previewQuery.data?.totalFingerprints === 0}>
            <span class="py-3 text-12-regular text-text-weak">当前没有可恢复的失败归因任务。</span>
          </Show>
        </Show>
        <Show when={report()}>
          {(items) => (
            <div class="flex flex-col gap-2">
              <span class="text-12-regular text-text-weak">
                本批共 {items().length} 项：已整理 {items().filter((i) => i.status === "organized").length} 项，仍失败{" "}
                {items().filter((i) => i.status === "failed").length} 项，跳过 {items().filter((i) => i.status === "skipped").length} 项。
              </span>
              <For each={items()}>
                {(item) => (
                  <div class="flex items-start justify-between gap-2 border-b border-border-weak-base py-1.5">
                    <span class="font-mono text-11-regular text-text-weak">{item.fingerprint}</span>
                    <span class="text-12-regular text-text-strong">
                      {item.status === "organized" ? "已整理" : item.status === "failed" ? `仍失败：${item.reason ?? "未知原因"}` : `已跳过：${item.reason ?? "无需恢复"}`}
                    </span>
                  </div>
                )}
              </For>
            </div>
          )}
        </Show>
        <Show when={running()}>
          <div class="flex items-center gap-2 py-2 text-12-regular text-text-weak">
            <Spinner /> 正在串行恢复，单项失败不会阻断其余任务…
          </div>
        </Show>
      </DialogBody>
      <DialogFooter>
        <Show
          when={report() === undefined}
          fallback={
            <ButtonV2 variant="contrast" onClick={() => dialog.close()}>
              完成
            </ButtonV2>
          }
        >
          <ButtonV2 variant="ghost" disabled={running()} onClick={() => dialog.close()}>
            取消
          </ButtonV2>
          <ButtonV2
            variant="contrast"
            disabled={running() || chosen().length === 0}
            onClick={() => void confirm()}
          >
            确认恢复（{chosen().length} 项）
          </ButtonV2>
        </Show>
      </DialogFooter>
    </DialogV2>
  )
}

export const ToolInsightDiagnostics: Component<{
  client: ToolInsightClient
  v2?: boolean
  focusFingerprint?: { fingerprint: string; nonce: number }
}> = (props) => {
  const [draft, setDraft] = createSignal({ ...EMPTY_DIAGNOSTIC_FILTERS })
  const [active, setActive] = createSignal({
    key: "initial",
    params: buildDiagnosticsParams(EMPTY_DIAGNOSTIC_FILTERS),
  })
  const [extraPages, setExtraPages] = createSignal<Array<{ entries: DiagnosticsEntry[]; nextCursor?: string; total: number }>>([])
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [revealed, setRevealed] = createSignal<Record<string, { loading?: boolean; content?: DiagnosticsEntry["content"]; error?: string }>>({})

  const query = createQuery(() => ({
    queryKey: ["tool-insight", "diagnostics", props.client, active().key],
    queryFn: async () => {
      const result = await props.client.toolInsight.diagnostics(active().params)
      return result.data ?? { entries: [], total: 0 }
    },
  }))

  const firstPage = createMemo(() => query.data ?? { entries: [], total: 0 })
  const allEntries = createMemo(() => [...firstPage().entries, ...extraPages().flatMap((page) => page.entries)])
  const nextCursor = createMemo(() => {
    const pages = extraPages()
    return pages.length > 0 ? pages.at(-1)?.nextCursor : firstPage().nextCursor
  })

  createEffect(
    on(
      () => props.focusFingerprint?.nonce,
      () => {
        const fingerprint = props.focusFingerprint?.fingerprint
        if (!fingerprint) return
        const next = { ...EMPTY_DIAGNOSTIC_FILTERS, fingerprint }
        const params = buildDiagnosticsParams(next)
        setDraft(next)
        setExtraPages([])
        setRevealed({})
        setActive({ key: JSON.stringify(params), params })
      },
    ),
  )

  const applyFilters = () => {
    const params = buildDiagnosticsParams(draft())
    setExtraPages([])
    setRevealed({})
    setActive({ key: JSON.stringify(params), params })
  }

  const resetFilters = () => {
    setDraft({ ...EMPTY_DIAGNOSTIC_FILTERS })
    setExtraPages([])
    setRevealed({})
    const params = buildDiagnosticsParams(EMPTY_DIAGNOSTIC_FILTERS)
    setActive({ key: "initial", params })
  }

  const loadMore = async () => {
    const cursor = nextCursor()
    if (!cursor || loadingMore()) return
    setLoadingMore(true)
    try {
      const result = await props.client.toolInsight.diagnostics({ ...active().params, cursor })
      const data = result.data
      if (data) setExtraPages((pages) => [...pages, data])
    } catch (error) {
      showToast({ variant: "error", title: "加载更多诊断记录失败", description: describeError(error) })
    } finally {
      setLoadingMore(false)
    }
  }

  const revealContent = async (entry: DiagnosticsEntry) => {
    if (revealed()[entry.id]?.content) {
      setRevealed((current) => {
        const next = { ...current }
        delete next[entry.id]
        return next
      })
      return
    }
    setRevealed((current) => ({ ...current, [entry.id]: { loading: true } }))
    try {
      const result = await props.client.toolInsight.diagnostics(
        buildDiagnosticsParams(
          {
            ...EMPTY_DIAGNOSTIC_FILTERS,
            sessionID: entry.sessionID ?? "",
            callID: entry.callID ?? "",
            fingerprint: entry.fingerprint ?? "",
          },
          { includeContent: true, limit: 50 },
        ),
      )
      const match = result.data?.entries.find((item) => item.id === entry.id)
      setRevealed((current) => ({
        ...current,
        [entry.id]: match?.content ? { content: match.content } : { error: "本地会话历史中未找到可调用的完整内容（可能已删除或不属于当前项目）。" },
      }))
    } catch (error) {
      setRevealed((current) => ({ ...current, [entry.id]: { error: describeError(error) } }))
    }
  }

  const updateDraft = <K extends keyof DiagnosticFilterDraft>(key: K, value: DiagnosticFilterDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const ActionButton = (p: { children: string; onClick: () => void; disabled?: boolean }) =>
    props.v2 ? (
      <ButtonV2 variant="neutral" disabled={p.disabled} onClick={p.onClick}>
        {p.children}
      </ButtonV2>
    ) : (
      <Button variant="secondary" size="small" disabled={p.disabled} onClick={p.onClick}>
        {p.children}
      </Button>
    )

  return (
    <div class="flex flex-col gap-3 px-1 py-3" data-component="tool-insight-diagnostics">
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <TextField
          value={draft().sessionID}
          placeholder="会话 ID"
          spellcheck={false}
          onChange={(value) => updateDraft("sessionID", value)}
          onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && applyFilters()}
        />
        <TextField
          value={draft().callID}
          placeholder="调用 ID"
          spellcheck={false}
          onChange={(value) => updateDraft("callID", value)}
          onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && applyFilters()}
        />
        <TextField
          value={draft().tool}
          placeholder="工具名（如 write_chapter）"
          spellcheck={false}
          onChange={(value) => updateDraft("tool", value)}
          onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && applyFilters()}
        />
        <TextField
          value={draft().fingerprint}
          placeholder="问题指纹（16 位）"
          spellcheck={false}
          onChange={(value) => updateDraft("fingerprint", value)}
          onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && applyFilters()}
        />
        <TextField
          value={draft().novelID}
          placeholder="书籍 ID"
          spellcheck={false}
          onChange={(value) => updateDraft("novelID", value)}
          onKeyDown={(e: KeyboardEvent) => e.key === "Enter" && applyFilters()}
        />
        <select
          class="h-8 rounded-md border border-border-weak-base bg-surface-base px-2 text-12-regular text-text-strong"
          value={draft().range}
          onChange={(e) => {
            const value = e.currentTarget.value
            updateDraft("range", value === "hour" || value === "day" ? value : "all")
          }}
        >
          <option value="all">全部时间</option>
          <option value="hour">最近 1 小时</option>
          <option value="day">最近 24 小时</option>
        </select>
      </div>
      <div class="flex items-center gap-2">
        <ActionButton onClick={applyFilters} disabled={query.isFetching}>
          查询
        </ActionButton>
        <ActionButton onClick={resetFilters} disabled={query.isFetching}>
          重置
        </ActionButton>
        <span class="ml-auto text-11-regular text-text-weak">
          共 {firstPage().total} 条匹配，默认脱敏；完整内容仅从本地会话历史按需读取。
        </span>
      </div>

      <Show when={query.isLoading}>
        <div class="flex items-center gap-2 py-4 text-12-regular text-text-weak">
          <Spinner /> 正在查询本地诊断记录…
        </div>
      </Show>
      <Show when={query.isError}>
        <span class="text-12-regular text-text-danger">{describeError(query.error)}</span>
      </Show>
      <Show when={!query.isLoading && allEntries().length === 0}>
        <div class="rounded-md border border-dashed border-border-weak-base py-6 text-center text-12-regular text-text-weak">
          暂无匹配记录。打开诊断面板不会创建日志文件或后台任务。
        </div>
      </Show>

      <div class="flex max-h-[420px] flex-col gap-2 overflow-y-auto">
        <For each={allEntries()}>
          {(entry) => (
            <div class="flex flex-col gap-1.5 rounded-md border border-border-weak-base px-3 py-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-11-regular text-text-weak">{new Date(entry.ts).toLocaleString("zh-CN")}</span>
                <span class="text-12-medium text-text-strong">{entry.tool}</span>
                <Tag variant={entry.settlement === "error" ? "danger" : entry.settlement === "completed" ? "success" : "neutral"}>
                  {settlementLabel(entry.settlement)}
                </Tag>
                <Show when={entry.disposition}>
                  <Tag variant="info">{dispositionLabel(entry.disposition)}</Tag>
                </Show>
                <Show when={entry.sessionMissing}>
                  <Tag variant="warning">部分关联：会话已删除或不在当前项目</Tag>
                </Show>
              </div>
              <div class="flex flex-wrap gap-x-3 gap-y-0.5 text-11-regular text-text-weak">
                <Show when={entry.sessionID}>
                  <span>会话：{entry.sessionID}</span>
                </Show>
                <Show when={entry.turnID}>
                  <span>回合：{entry.turnID}</span>
                </Show>
                <Show when={entry.callID}>
                  <span>调用：{entry.callID}</span>
                </Show>
                <Show when={entry.novelID}>
                  <span>书籍：{entry.novelID}</span>
                </Show>
                <Show when={entry.errorCategory}>
                  <span>错误类别：{entry.errorCategory}</span>
                </Show>
                <Show when={entry.errorSignature}>
                  <span>签名：{entry.errorSignature}</span>
                </Show>
              </div>
              <Show when={entry.fingerprint}>
                <button
                  type="button"
                  class="self-start font-mono text-11-regular text-text-link hover:underline"
                  title="按此问题指纹筛选"
                  onClick={() => {
                    const next = { ...EMPTY_DIAGNOSTIC_FILTERS, fingerprint: entry.fingerprint! }
                    const params = buildDiagnosticsParams(next)
                    setDraft(next)
                    setExtraPages([])
                    setRevealed({})
                    setActive({ key: JSON.stringify(params), params })
                  }}
                >
                  指纹：{entry.fingerprint}
                </button>
              </Show>
              <Show when={entry.issue}>
                {(issue) => (
                  <div class="flex flex-wrap items-center gap-2 text-11-regular">
                    <span class="text-text-strong">关联问题：{issue().title}</span>
                    <Tag variant={issue().organizeStatus === "failed" ? "danger" : issue().organizeStatus === "organized" ? "success" : "warning"}>
                      {organizeStatusLabel(issue().organizeStatus)}
                    </Tag>
                    <Show when={issue().failureKind}>
                      <span class="text-text-weak">{failureKindLabel(issue().failureKind)}</span>
                    </Show>
                  </div>
                )}
              </Show>
              <Show when={entry.feedback && entry.feedback.length > 0}>
                <div class="flex flex-wrap gap-1.5">
                  <For each={entry.feedback}>
                    {(fb) => (
                      <Tag variant={fb.clarificationRequired ? "warning" : "neutral"}>
                        反馈：{feedbackScopeLabel(fb.targetScope)} / {fb.feedbackCategory}
                        {fb.clarificationRequired ? "（待确认）" : ""}
                        {fb.upgraded ? "（已升级）" : ""}
                      </Tag>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={entry.callID && !entry.sessionMissing}>
                <div class="flex items-center gap-2">
                  <Button variant="ghost" size="small" disabled={revealed()[entry.id]?.loading} onClick={() => void revealContent(entry)}>
                    {revealed()[entry.id]?.content ? "收起完整内容" : revealed()[entry.id]?.loading ? "读取中…" : "查看完整内容（仅本地）"}
                  </Button>
                </div>
              </Show>
              <Show when={revealed()[entry.id]?.error}>
                <span class="text-11-regular text-text-weak">{revealed()[entry.id]?.error}</span>
              </Show>
              <Show when={revealed()[entry.id]?.content}>
                {(content) => (
                  <pre class="max-h-56 overflow-auto rounded bg-surface-base p-2 text-11-regular text-text-strong">
                    {JSON.stringify(content(), null, 2)}
                  </pre>
                )}
              </Show>
            </div>
          )}
        </For>
      </div>
      <Show when={nextCursor()}>
        <div class="flex justify-center">
          <ActionButton onClick={() => void loadMore()} disabled={loadingMore()}>
            {loadingMore() ? "加载中…" : "加载更多"}
          </ActionButton>
        </div>
      </Show>
    </div>
  )
}
