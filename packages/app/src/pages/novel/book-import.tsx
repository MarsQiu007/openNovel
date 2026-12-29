import { createSignal, For, Show } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useNovel } from "@/context/novel"
import { useSDK } from "@/context/sdk"
import { useAnalyzeImport, useApplyImport, useBindSession } from "@/context/novel-queries"
import { showToast } from "@/utils/toast"
import { base64Encode } from "@opennovel-ai/core/util/encode"
import { DEFAULT_SPLIT_RANGE, isValidSplitRange, canConfirmImport, importSourceInput, shouldResetImportTitle } from "./book-import-input"
import type { NovelImportEncoding, NovelImportIssue, NovelImportPreview, NovelImportReport } from "@opennovel-ai/schema/novel"
import { Spinner } from "@opennovel-ai/ui/spinner"
import { ButtonV2 } from "@opennovel-ai/ui/v2/button-v2"
import { FieldV2 } from "@opennovel-ai/ui/v2/field-v2"
import { TextInputV2 } from "@opennovel-ai/ui/v2/text-input-v2"
import { Switch } from "@opennovel-ai/ui/v2/switch-v2"
import { Icon } from "@opennovel-ai/ui/v2/icon"
import {
  IMPORT_SUPPORTED_EXTENSIONS,
  buildAiSplitPrompt,
  buildImportPipelinePrompt,
  importFilenameToTitle,
  isSupportedImportFileName,
} from "./book-import-utils"
import { sendNovelSessionInstruction } from "./workspace-data"

const ENCODING_OPTIONS: NovelImportEncoding[] = ["utf-8", "utf-16le", "utf-16be", "gb18030", "big5"]

function parseEncodingSelect(value: string): "auto" | NovelImportEncoding {
  if (value === "auto") return "auto"
  return ENCODING_OPTIONS.find((option) => option === value) ?? "auto"
}

const ISSUE_TYPE_KEYS: Record<NovelImportIssue["type"], string> = {
  "sequence-gap": "novel.import.issues.sequence-gap",
  "duplicate-number": "novel.import.issues.duplicate-number",
  "order-mismatch": "novel.import.issues.order-mismatch",
  "unrecognized-boundary": "novel.import.issues.unrecognized-boundary",
  "forced-cut": "novel.import.issues.forced-cut",
}

const SUMMARY_KEYS = [
  ["whitespaceTrimmed", "novel.import.summary.whitespaceTrimmed"],
  ["blankLinesCollapsed", "novel.import.summary.blankLinesCollapsed"],
  ["punctuationNormalized", "novel.import.summary.punctuationNormalized"],
  ["linesMerged", "novel.import.summary.linesMerged"],
  ["adsRemoved", "novel.import.summary.adsRemoved"],
  ["duplicatesRemoved", "novel.import.summary.duplicatesRemoved"],
] as const

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function errorMessage(err: unknown): string {
  if (typeof err === "object" && err !== null && "data" in err) {
    const inner: unknown = err.data
    if (typeof inner === "object" && inner !== null && "message" in inner && typeof inner.message === "string") {
      return inner.message
    }
  }
  return err instanceof Error ? err.message : String(err)
}

export default function NovelImportWizard() {
  const language = useLanguage()
  const navigate = useNavigate()
  const sdk = useSDK()
  const novel = useNovel()
  const bindSession = useBindSession()
  const analyzeImport = useAnalyzeImport()
  const applyImport = useApplyImport()

  const [step, setStep] = createSignal(0)
  const [file, setFile] = createSignal<{ name: string; dataUrl: string } | null>(null)
  const [cleanEnabled, setCleanEnabled] = createSignal(true)
  const [encoding, setEncoding] = createSignal<"auto" | NovelImportEncoding>("auto")
  const [fallbackFixedLength, setFallbackFixedLength] = createSignal(false)
  const [splitRange, setSplitRange] = createSignal(DEFAULT_SPLIT_RANGE)
  /** 拆章方式（narrative-unit-split）：fast=脚本拆章（现状） | ai=AI 逐章组章 */
  const [splitMode, setSplitMode] = createSignal<"fast" | "ai">("fast")
  const [forceSplitRange, setForceSplitRange] = createSignal(false)
  const [preview, setPreview] = createSignal<NovelImportPreview | null>(null)
  const [title, setTitle] = createSignal("")
  const [report, setReport] = createSignal<NovelImportReport | null>(null)
  const [tidy, setTidy] = createSignal<{ kind: "ok" | "error"; text: string } | null>(null)
  const [tidyPending, setTidyPending] = createSignal(false)
  const [aiSplitState, setAiSplitState] = createSignal<"sending" | "running" | "error">()
  const [aiSplitSessionID, setAiSplitSessionID] = createSignal<string>()

  const steps = [
    { title: language.t("novel.import.step.file") },
    { title: language.t("novel.import.step.preview") },
    { title: language.t("novel.import.step.report") },
  ]

  const isAi = () => (preview()?.splitMode ?? "fast") === "ai"

  const unrecognized = () => {
    const current = preview()
    // AI 拆章预览无卷章树（估算代替），不触发未识别兜底语义
    return current !== null && !isAi() && current.volumes.length === 0
  }

  let fileInput: HTMLInputElement | undefined

  async function pickFile(selected: File | undefined) {
    if (!selected) return
    if (!isSupportedImportFileName(selected.name)) {
      showToast({ variant: "error", title: language.t("novel.import.unsupported") })
      return
    }
    if (selected.size === 0) {
      showToast({ variant: "error", title: language.t("novel.import.emptyFile") })
      return
    }
    try {
      const dataUrl = await readFileDataUrl(selected)
      setFile({ name: selected.name, dataUrl })
      setPreview(null)
      setReport(null)
      setFallbackFixedLength(false)
      setSplitRange(DEFAULT_SPLIT_RANGE)
      setSplitMode("fast")
      setForceSplitRange(false)
    } catch {
      showToast({ variant: "error", title: language.t("common.requestFailed") })
    }
  }

  async function parse() {
    const current = file()
    if (!current || analyzeImport.isPending) return
    if ((fallbackFixedLength() || (splitMode() === "ai" && forceSplitRange())) && !isValidSplitRange(splitRange())) {
      showToast({ variant: "error", title: language.t("novel.import.splitRangeInvalid") })
      return
    }
    const sourceInput = importSourceInput(current, {
      cleanEnabled: cleanEnabled(),
      encoding: encoding(),
      fallbackFixedLength: fallbackFixedLength(),
      splitRange: splitRange(),
      splitMode: splitMode(),
      forceSplitRange: forceSplitRange(),
    })
    try {
      const result = await analyzeImport.mutateAsync(sourceInput)
      const resetTitle = shouldResetImportTitle(preview())
      setPreview(result)
      if (resetTitle) setTitle(result.suggestedTitle || importFilenameToTitle(current.name))
      setStep(1)
    } catch (err) {
      showToast({ variant: "error", title: language.t("novel.import.parseFailed"), description: errorMessage(err) })
    }
  }

  function cancel() {
    // 取消不产生任何书籍数据：解析/确认全程不落库，直接离开即可
    navigate(`/${base64Encode(sdk().directory)}/`)
  }

  async function confirm() {
    const current = file()
    const currentPreview = preview()
    if (!current || !currentPreview) return
    const sourceInput = importSourceInput(current, {
      cleanEnabled: cleanEnabled(),
      encoding: encoding(),
      fallbackFixedLength: fallbackFixedLength(),
      splitRange: splitRange(),
      splitMode: splitMode(),
      forceSplitRange: forceSplitRange(),
    })
    try {
      const result = await applyImport.mutateAsync({
        previewToken: currentPreview.previewToken,
        title: title().trim(),
        ...sourceInput,
      })
      setReport(result)
      setStep(2)
      // AI 拆章（narrative-unit-split）：建书成功即自动经绑定会话建队启动逐章组章管线
      if ((result.splitMode ?? "fast") === "ai") {
        void startAiSplit(
          result.novelId,
          result.title,
          currentPreview.aiEstimate?.estimatedChapters ?? 0,
        )
      }
    } catch (err) {
      showToast({ variant: "error", title: language.t("novel.import.applyFailed"), description: errorMessage(err) })
    }
  }

  const canConfirm = () =>
    canConfirmImport({
      title: title(),
      preview: preview(),
      fallbackFixedLength: fallbackFixedLength(),
      analyzing: analyzeImport.isPending,
      applying: applyImport.isPending,
      splitMode: splitMode(),
    })

  // AI 整理：复用绑定会话委托链路（无未归档绑定会话则创建绑定），建队指令产出进既有审阅流
  async function sendTidy() {
    const current = report()
    if (!current || tidyPending()) return
    setTidyPending(true)
    try {
      await sendNovelSessionInstruction({
        sdk,
        novel,
        bindSession,
        novelID: current.novelId,
        prompt: buildImportPipelinePrompt({
          novelID: current.novelId,
          title: current.title,
          volumeCount: current.volumeCount,
          chapterCount: current.chapterCount,
        }),
      })
      setTidy({ kind: "ok", text: language.t("novel.import.tidySent") })
    } catch (err) {
      setTidy({ kind: "error", text: errorMessage(err) })
    } finally {
      setTidyPending(false)
    }
  }

  // AI 拆章建队（narrative-unit-split）：建书后自动调用，亦可手动重试
  async function startAiSplit(novelId: string, bookTitle: string, estimatedChapters: number) {
    if (tidyPending()) return
    setTidyPending(true)
    setAiSplitState("sending")
    try {
      const sessionID = await sendNovelSessionInstruction({
        sdk,
        novel,
        bindSession,
        novelID: novelId,
        prompt: buildAiSplitPrompt({
          novelID: novelId,
          title: bookTitle,
          estimatedChapters,
          forceSplitRange: forceSplitRange(),
          splitRange: splitRange(),
        }),
      })
      setAiSplitSessionID(sessionID)
      setAiSplitState("running")
      setTidy({ kind: "ok", text: language.t("novel.import.aiSplitStarted") })
      navigate("/" + base64Encode(sdk().directory) + "/novel/" + novelId + "/session/" + sessionID)
    } catch (err) {
      setAiSplitSessionID(undefined)
      setAiSplitState("error")
      setTidy({ kind: "error", text: errorMessage(err) })
    } finally {
      setTidyPending(false)
    }
  }

  function renderForceSplitControls() {
    return (
      <div class="flex flex-col gap-2">
        <Switch
          checked={forceSplitRange()}
          disabled={analyzeImport.isPending}
          onChange={(checked: boolean) => {
            setForceSplitRange(checked)
            // 仅预览页自动重分析；Step 0 改参数只更新本地状态，由用户点「开始解析」触发
            if (step() === 1 && preview() !== null) void parse()
          }}
        >
          {language.t("novel.import.forceSplitRange")}
        </Switch>
        <div class="flex items-center gap-2">
          <span class="text-xs text-v2-text-text-muted">{language.t("novel.import.splitRangeLabel")}</span>
          <TextInputV2
            type="number"
            numeric
            class="w-24"
            aria-label={language.t("novel.import.splitRangeLabel")}
            value={String(splitRange().min)}
            disabled={!forceSplitRange() || analyzeImport.isPending}
            onInput={(e) => setSplitRange({ ...splitRange(), min: Number(e.currentTarget.value) })}
            onBlur={() => {
              if (step() === 1 && forceSplitRange() && preview() !== null) void parse()
            }}
          />
          <span class="text-xs text-v2-text-text-muted">—</span>
          <TextInputV2
            type="number"
            numeric
            class="w-24"
            aria-label={language.t("novel.import.splitRangeLabel")}
            value={String(splitRange().max)}
            disabled={!forceSplitRange() || analyzeImport.isPending}
            onInput={(e) => setSplitRange({ ...splitRange(), max: Number(e.currentTarget.value) })}
            onBlur={() => {
              if (step() === 1 && forceSplitRange() && preview() !== null) void parse()
            }}
          />
        </div>
      </div>
    )
  }

  return (
    <div class="flex flex-col h-full items-center justify-center p-8">
      <div class="w-full max-w-2xl max-h-full overflow-y-auto">
        <div class="mb-6 flex">
          <ButtonV2 variant="ghost-muted" size="small" onClick={cancel}>
            ← {language.t("novel.bookshelf.open")}
          </ButtonV2>
        </div>
        {/* Step indicator */}
        <div class="flex items-center gap-2 mb-8">
          <For each={steps}>
            {(s, i) => (
              <>
                <div class="flex items-center gap-2">
                  <div
                    class={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                      i() <= step()
                        ? "bg-v2-background-bg-accent text-v2-text-text-contrast"
                        : "bg-v2-background-bg-layer-02 text-v2-text-text-muted"
                    }`}
                  >
                    {i() + 1}
                  </div>
                  <span class={`text-sm ${i() <= step() ? "text-v2-text-text-base" : "text-v2-text-text-muted"}`}>
                    {s.title}
                  </span>
                </div>
                {i() < steps.length - 1 && (
                  <div
                    class={`flex-1 h-px ${i() < step() ? "bg-v2-background-bg-accent" : "bg-v2-border-border-base"}`}
                  />
                )}
              </>
            )}
          </For>
        </div>

        {/* Step 0: 选择文件与解析选项 */}
        <Show when={step() === 0}>
          <div class="flex flex-col gap-4">
            <input
              ref={fileInput}
              type="file"
              accept={IMPORT_SUPPORTED_EXTENSIONS.join(",")}
              class="hidden"
              onChange={(e) => void pickFile(e.currentTarget.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileInput?.click()}
              class="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-v2-border-border-base bg-v2-background-bg-layer-02 px-6 py-10 text-v2-text-text-muted hover:border-v2-border-border-focus transition-colors"
            >
              <Icon name="file" size="large" />
              <span class="text-sm">{file()?.name ?? language.t("novel.import.pick")}</span>
              <span class="text-xs">{language.t("novel.import.pickHint")}</span>
            </button>

            <FieldV2>
              <FieldV2.Label>{language.t("novel.import.encoding")}</FieldV2.Label>
              <select
                value={encoding()}
                onChange={(e) => setEncoding(parseEncodingSelect(e.currentTarget.value))}
                class="h-8 px-2 rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-text-text-base text-sm outline-none focus:border-v2-border-border-focus transition-colors cursor-pointer"
              >
                <option value="auto">{language.t("novel.import.encoding.auto")}</option>
                <For each={ENCODING_OPTIONS}>
                  {(option) => <option value={option}>{language.t(`novel.import.encodings.${option}`)}</option>}
                </For>
              </select>
            </FieldV2>

            <div class="flex items-center gap-3">
              <Switch checked={cleanEnabled()} onChange={(checked: boolean) => setCleanEnabled(checked)}>
                {language.t("novel.import.clean")}
              </Switch>
              <span class="text-xs text-v2-text-text-muted">{language.t("novel.import.cleanHint")}</span>
            </div>

            <FieldV2>
              <FieldV2.Label>{language.t("novel.import.splitMode")}</FieldV2.Label>
              <select
                value={splitMode()}
                onChange={(e) => setSplitMode(e.currentTarget.value === "ai" ? "ai" : "fast")}
                class="h-8 px-2 rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-text-text-base text-sm outline-none focus:border-v2-border-border-focus transition-colors cursor-pointer"
              >
                <option value="fast">{language.t("novel.import.splitMode.fast")}</option>
                <option value="ai">{language.t("novel.import.splitMode.ai")}</option>
              </select>
            </FieldV2>
            <Show when={splitMode() === "ai"}>
              <div class="flex flex-col gap-3 p-3 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
                <p class="text-xs text-v2-text-text-muted">{language.t("novel.import.chapterFirstHint")}</p>
                {renderForceSplitControls()}
              </div>
            </Show>
          </div>
        </Show>

        {/* Step 1: 预览确认 */}
        <Show when={step() === 1}>
          <div class="flex flex-col gap-4">
            <FieldV2>
              <FieldV2.Label>{language.t("novel.import.bookTitle")}</FieldV2.Label>
              <TextInputV2 fluid value={title()} onInput={(e) => setTitle(e.currentTarget.value)} maxLength={60} />
              <FieldV2.Suffix class="text-right">{title().length}/60</FieldV2.Suffix>
            </FieldV2>

            <Show when={!isAi() && unrecognized()}>
              <div class="flex flex-col gap-3 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
                <p class="text-sm text-v2-text-text-base">{language.t("novel.import.unrecognized")}</p>
                <p class="text-xs text-v2-text-text-muted">{language.t("novel.import.unrecognizedHint")}</p>
              </div>
            </Show>

            {/* 兜底分章控件：未识别边界或已开启兜底时常驻，改范围失焦即重新分析；AI 拆章不适用 */}
            <Show when={!isAi() && (unrecognized() || fallbackFixedLength())}>
              <div class="flex flex-col gap-3 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
                <Switch
                    checked={fallbackFixedLength()}
                    disabled={analyzeImport.isPending}
                    onChange={(checked: boolean) => {
                      setFallbackFixedLength(checked)
                      void parse()
                    }}
                  >
                    {language.t("novel.import.fallbackFixedLength")}
                  </Switch>
                  <div class="flex items-center gap-2">
                    <span class="text-xs text-v2-text-text-muted">{language.t("novel.import.splitRangeLabel")}</span>
                    <TextInputV2
                      type="number"
                      numeric
                      class="w-24"
                      value={String(splitRange().min)}
                      disabled={!fallbackFixedLength() || analyzeImport.isPending}
                      onInput={(e) => setSplitRange({ ...splitRange(), min: Number(e.currentTarget.value) })}
                      onBlur={() => void parse()}
                    />
                    <span class="text-xs text-v2-text-text-muted">—</span>
                    <TextInputV2
                      type="number"
                      numeric
                      class="w-24"
                      value={String(splitRange().max)}
                      disabled={!fallbackFixedLength() || analyzeImport.isPending}
                      onInput={(e) => setSplitRange({ ...splitRange(), max: Number(e.currentTarget.value) })}
                      onBlur={() => void parse()}
                    />
                  </div>
              </div>
            </Show>

            {/* AI 拆章估算卡片：章数/调用量/token 量级，非最终章数；附强制字数范围开关 */}
            <Show when={isAi()}>
              <div class="flex flex-col gap-3 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
                <div class="text-sm font-medium text-v2-text-text-base">
                  {language.t("novel.import.aiEstimate.title")}
                </div>
                <p class="text-xs text-v2-text-text-muted">{language.t("novel.import.chapterFirstHint")}</p>
                {renderForceSplitControls()}
                <div class="flex items-center justify-between text-sm">
                  <span class="text-v2-text-text-muted">{language.t("novel.import.aiEstimate.chapters")}</span>
                  <span class="text-v2-text-text-base">{preview()?.aiEstimate?.estimatedChapters ?? 0}</span>
                </div>
                <div class="flex items-center justify-between text-sm">
                  <span class="text-v2-text-text-muted">{language.t("novel.import.aiEstimate.llmCalls")}</span>
                  <span class="text-v2-text-text-base">{preview()?.aiEstimate?.llmCalls ?? 0}</span>
                </div>
                <div class="flex items-center justify-between text-sm">
                  <span class="text-v2-text-text-muted">{language.t("novel.import.aiEstimate.tokens")}</span>
                  <span class="text-v2-text-text-base">{preview()?.aiEstimate?.tokenEstimate ?? 0}</span>
                </div>
                <p class="text-xs text-v2-text-text-muted">{language.t("novel.import.aiEstimate.hint")}</p>
              </div>
            </Show>

            <Show when={!isAi() && !unrecognized()}>
              <div class="flex flex-col gap-2 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02 max-h-64 overflow-y-auto">
                <For each={preview()?.volumes ?? []}>
                  {(volume) => (
                    <div class="flex flex-col gap-1">
                      <div class="text-sm font-medium text-v2-text-text-base">
                        {volume.title ?? language.t("novel.import.defaultVolume")}
                        <span class="text-xs text-v2-text-text-muted ml-2">
                          {language.t("novel.import.chapterCount", { count: volume.chapters.length })}
                        </span>
                      </div>
                      <For each={volume.chapters}>
                        {(chapter) => (
                          <div class="flex items-center justify-between pl-4 text-sm text-v2-text-text-muted">
                            <span class="truncate">{chapter.title}</span>
                            <span class="shrink-0 ml-2 text-xs">
                              {language.t("novel.import.wordCount", { count: chapter.wordCount })}
                            </span>
                          </div>
                        )}
                      </For>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            {/* 问题清单 */}
            <Show when={(preview()?.issues.length ?? 0) > 0}>
              <div class="flex flex-col gap-1 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
                <div class="text-sm font-medium text-v2-text-text-base">{language.t("novel.import.issues")}</div>
                <For each={preview()?.issues ?? []}>
                  {(issue) => (
                    <div class="text-sm text-v2-text-text-muted">
                      {language.t(ISSUE_TYPE_KEYS[issue.type])}：{issue.message}
                    </div>
                  )}
                </For>
              </div>
            </Show>

            {/* 清洗摘要 */}
            <Show when={cleanEnabled()}>
              <div class="flex flex-col gap-1 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
                <div class="text-sm font-medium text-v2-text-text-base">{language.t("novel.import.summary.title")}</div>
                <For each={SUMMARY_KEYS}>
                  {([key, labelKey]) => (
                    <div class="flex items-center justify-between text-sm">
                      <span class="text-v2-text-text-muted">{language.t(labelKey)}</span>
                      <span class="text-v2-text-text-base">{preview()?.cleanSummary[key] ?? 0}</span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        {/* Step 2: 导入报告 */}
        <Show when={step() === 2}>
          <div class="flex flex-col gap-4 p-6 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-02">
            <h3 class="text-base font-medium text-v2-text-text-base">{language.t("novel.import.report.title")}</h3>
            <div class="flex items-center gap-2">
              <span class="text-sm text-v2-text-text-muted">{language.t("novel.import.bookTitle")}:</span>
              <span class="text-sm font-medium text-v2-text-text-base">{report()?.title}</span>
            </div>
            <div class="flex items-center gap-4">
              <span class="text-sm text-v2-text-text-muted">
                {language.t("novel.import.report.volumes", { count: report()?.volumeCount ?? 0 })}
              </span>
              <span class="text-sm text-v2-text-text-muted">
                {language.t("novel.import.report.chapters", { count: report()?.chapterCount ?? 0 })}
              </span>
            </div>
            <Show when={(report()?.issues.length ?? 0) > 0}>
              <div class="flex flex-col gap-1">
                <div class="text-sm font-medium text-v2-text-text-base">{language.t("novel.import.issues")}</div>
                <For each={report()?.issues ?? []}>
                  {(issue) => (
                    <div class="text-sm text-v2-text-text-muted">
                      {language.t(ISSUE_TYPE_KEYS[issue.type])}：{issue.message}
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <Show when={report()?.splitMode === "ai"}>
              <p class="text-xs text-v2-text-text-muted">{language.t("novel.import.report.aiPipeline")}</p>
              <Show when={aiSplitState()}>
                {(state) => (
                  <div class="flex flex-col gap-3 p-4 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01">
                    <div class="flex items-center gap-2">
                      <Show when={state() === "sending"}>
                        <Spinner class="h-4 w-4 text-v2-text-text-muted" />
                      </Show>
                      <span
                        class={
                          state() === "error"
                            ? "text-sm font-medium text-v2-state-fg-danger"
                            : state() === "sending"
                              ? "text-sm font-medium text-v2-text-text-muted"
                              : "text-sm font-medium text-v2-state-fg-success"
                        }
                      >
                        {language.t("novel.import.aiSplitStatus." + state())}
                      </span>
                    </div>
                    <Show when={aiSplitSessionID()}>
                      {(sessionID) => (
                        <ButtonV2
                          variant="outline"
                          size="small"
                          onClick={() =>
                            navigate(
                              "/" + base64Encode(sdk().directory) + "/novel/" + report()?.novelId + "/session/" + sessionID(),
                            )
                          }
                        >
                          {language.t("novel.import.aiSplitWorkspace")}
                        </ButtonV2>
                      )}
                    </Show>
                  </div>
                )}
              </Show>
            </Show>

            <Show when={tidy()}>
              {(data) => (
                <div
                  class={`text-sm ${data().kind === "ok" ? "text-v2-state-fg-success" : "text-v2-state-fg-danger"}`}
                >
                  {data().text}
                </div>
              )}
            </Show>
          </div>
        </Show>

        {/* Navigation */}
        <div class="flex items-center justify-between mt-8">
          <Show
            when={step() === 1}
            fallback={
              <ButtonV2 variant="outline" size="large" onClick={cancel}>
                {language.t("novel.import.cancel")}
              </ButtonV2>
            }
          >
            <ButtonV2 variant="outline" size="large" onClick={() => setStep(0)}>
              {language.t("common.goBack")}
            </ButtonV2>
          </Show>
          <Show when={step() === 0}>
            <ButtonV2 variant="contrast" size="large" onClick={() => void parse()} disabled={!file() || analyzeImport.isPending}>
              {analyzeImport.isPending ? language.t("novel.import.parsing") : language.t("novel.import.parse")}
            </ButtonV2>
          </Show>
          <Show when={step() === 1}>
            <ButtonV2 variant="contrast" size="large" onClick={() => void confirm()} disabled={!canConfirm() || applyImport.isPending}>
              {applyImport.isPending ? language.t("novel.import.applying") : language.t("novel.import.confirm")}
            </ButtonV2>
          </Show>
          <Show when={step() === 2}>
            <div class="flex items-center gap-2">
              {/* AI 拆章书不提供既有 AI 整理入口，改为启动/重试 AI 拆章建队 */}
              <Show
                when={report()?.splitMode === "ai"}
                fallback={
                  <ButtonV2 variant="outline" size="large" onClick={() => void sendTidy()} disabled={tidyPending()}>
                    {tidyPending() ? language.t("novel.import.tidySending") : language.t("novel.import.tidy")}
                  </ButtonV2>
                }
              >
                <ButtonV2
                  variant="outline"
                  size="large"
                  onClick={() =>
                    void startAiSplit(
                      report()?.novelId ?? "",
                      report()?.title ?? "",
                      preview()?.aiEstimate?.estimatedChapters ?? 0,
                    )
                  }
                  disabled={tidyPending()}
                >
                  {tidyPending() ? language.t("novel.import.tidySending") : language.t("novel.import.aiSplitStart")}
                </ButtonV2>
              </Show>
              <ButtonV2
                variant="contrast"
                size="large"
                onClick={() => navigate(`/${base64Encode(sdk().directory)}/novel/${report()?.novelId}`)}
              >
                {language.t("novel.import.report.open")}
              </ButtonV2>
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
