/**
 * 技法库面板：项目级技法资产列表、详情、维护和注入开关。
 *
 * 界面文案使用中文常量；数据由 technique API 提供，不在前端修改置信度等闭环字段。
 */
import { For, Show, createMemo, createSignal, type Component, type JSX } from "solid-js"
import { ButtonV2 } from "@opennovel-ai/ui/v2/button-v2"
import { SelectV2 } from "@opennovel-ai/ui/v2/select-v2"
import { Switch } from "@opennovel-ai/ui/v2/switch-v2"
import { Tag } from "@opennovel-ai/ui/v2/badge-v2"
import { TextInputV2 } from "@opennovel-ai/ui/v2/text-input-v2"
import { TextareaV2 } from "@opennovel-ai/ui/v2/textarea-v2"
import type { Technique, TechniqueFeedback } from "@opennovel-ai/schema/technique"
import {
  useTechniques,
  useTechniqueDetail,
  useTechniqueInjection,
  useCreateTechnique,
  useUpdateTechnique,
  useDeleteTechnique,
  useSetTechniqueInjection,
  useRescopeTechniques,
  useNovelDetail,
  useUpdateNovel,
} from "@/context/novel-queries"
import { useConfirmDelete } from "./confirm-dialog"
import { parseEvidenceText } from "./technique-utils"

type TechniqueLevel = Technique["level"]
type TechniqueStatus = Technique["status"]
type TechniqueScope = Technique["scope"]

type SelectOption<T extends string> = { value: T; label: string }

const LEVEL_OPTIONS: SelectOption<TechniqueLevel>[] = [
  { value: "paragraph", label: "段落" },
  { value: "sentence", label: "句子" },
  { value: "dialogue", label: "对话" },
  { value: "description", label: "描写" },
  { value: "transition", label: "过渡" },
]

const STATUS_OPTIONS: SelectOption<TechniqueStatus>[] = [
  { value: "unverified", label: "未验证" },
  { value: "verified", label: "已验证" },
  { value: "shadow", label: "影子" },
  { value: "archived", label: "归档" },
]

const ERROR_OPTIONS: SelectOption<"all" | TechniqueLevel | TechniqueStatus>[] = [
  { value: "all", label: "全部" },
]

const SCOPE_OPTIONS: SelectOption<TechniqueScope>[] = [
  { value: "general", label: "通用写法" },
  { value: "adult", label: "受限分级" },
]


function optionLabel<T extends string>(options: SelectOption<T>[], value: T | undefined, fallback = "未知") {
  return options.find((item) => item.value === value)?.label ?? fallback
}

/** 检测确认条忽略状态：按书存 localStorage，不进数据库与协议（提案非目标）。 */
function naturePromptDismissKey(novelID: string) {
  return `content-nature-prompt-dismissed:${novelID}`
}

/**
 * 书级内容性质检测确认条。
 * 显示条件（全为面板已有数据派生）：书为 general 且本书库技法列表存在受限分级条目且本地未忽略。
 * 确认经 novel.update 写列；暂不写本地忽略，同一书不再打扰。
 */
function ContentNaturePrompt(props: { novelID: string; bookNature: string; techniques: ReadonlyArray<Technique> }) {
  const updateNovel = useUpdateNovel()
  const rescope = useRescopeTechniques()
  const dismissed = createMemo(() => localStorage.getItem(naturePromptDismissKey(props.novelID)) === "1")
  const adultCount = createMemo(() => props.techniques.filter((item) => item.scope === "adult").length)
  const visible = createMemo(
    () => props.bookNature === "general" && adultCount() > 0 && !dismissed() && !updateNovel.isSuccess,
  )

  return (
    <Show when={visible()}>
      <div class="border-b border-v2-border-border-base bg-v2-background-bg-layer-02 px-4 py-3">
        <p class="text-xs text-v2-text-text-base">
          本书库有 {adultCount()} 条受限分级技法，在当前通用分级下不会进入续写候选。若其中包含叙事、对话、节奏等通用写法（导入书籍常见误标），可重判内容性质恢复召回；确为成人内容时再调整本书分级。
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <ButtonV2 size="small" variant="contrast" disabled={rescope.isPending} onClick={() => rescope.mutate()}>
            {rescope.isPending ? "正在入队…" : "重判内容性质"}
          </ButtonV2>
          <ButtonV2 size="small" variant="outline" disabled={updateNovel.isPending} onClick={() => updateNovel.mutate({ novelID: props.novelID, contentNature: "adult" })}>
            调整本书分级
          </ButtonV2>
          <ButtonV2 size="small" variant="ghost" onClick={() => localStorage.setItem(naturePromptDismissKey(props.novelID), "1")}>
            暂不
          </ButtonV2>
        </div>
        <Show when={rescope.data}>
          {(result) => (
            <p class="mt-2 text-xs text-v2-text-text-secondary">
              {result().queued
                ? `已将 ${result().pendingCount} 条受限分级技法加入后台重判队列，完成后自动刷新。`
                : "当前没有待重判的受限分级技法。"}
            </p>
          )}
        </Show>
        <Show when={updateNovel.error || rescope.error}>
          <p class="mt-2 text-xs text-v2-text-text-danger">{errorText(updateNovel.error ?? rescope.error)}</p>
        </Show>
      </div>
    </Show>
  )
}

function statusVariant(status: TechniqueStatus) {
  if (status === "verified") return "success"
  if (status === "unverified") return "warning"
  if (status === "archived") return "danger"
  return "info"
}


function formatEvidenceText(technique: Technique) {
  return technique.evidence
    .map((item) => [item.sourceTitle, item.sourceLocation, item.excerpt, item.annotation].join(" | "))
    .join("\n")
}

function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  return "操作失败"
}

function formatDate(value: number | null | undefined) {
  if (!value) return "未使用"
  return new Date(value).toLocaleString()
}

export default function PanelTechniques(props: { novelID: string }) {
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [creating, setCreating] = createSignal(false)
  const query = useTechniques()
  const novelDetail = useNovelDetail(() => props.novelID)
  const injection = useTechniqueInjection()
  const setInjection = useSetTechniqueInjection()

  const techniques = createMemo(() => query.data ?? [])
  const selectedTechnique = createMemo(() => techniques().find((item) => item.id === selectedId()))

  const handleBack = () => {
    setSelectedId(null)
    setCreating(false)
  }

  return (
    <div class="flex h-full flex-col">
      <Show when={!selectedTechnique() && !creating()}>
        <div class="border-b border-v2-border-border-base px-4 py-3">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-medium text-v2-text-text-base">技法库</h3>
            <ButtonV2 size="small" icon="plus" onClick={() => setCreating(true)}>
              新建
            </ButtonV2>
          </div>
          <div class="mt-3 flex items-center justify-between gap-3 rounded-md bg-v2-background-bg-layer-02 px-3 py-2">
            <Switch
              checked={injection.data?.enabled ?? false}
              disabled={setInjection.isPending}
              onChange={(enabled: boolean) => setInjection.mutate({ enabled })}
            >
              技法注入
            </Switch>
            <span class="text-xs text-v2-text-text-muted">{injection.data?.enabled ? "开启" : "关闭"}</span>
          </div>
          <Show when={setInjection.error}>
            <p class="mt-2 text-xs text-v2-text-text-danger">{errorText(setInjection.error)}</p>
          </Show>
        </div>
        {/* 书级内容性质检测确认条：书为常规且本书库已出现受限分级技法时一次性询问，非阻塞 */}
        <ContentNaturePrompt
          novelID={props.novelID}
          bookNature={novelDetail.data?.contentNature ?? "general"}
          techniques={techniques()}
        />
      </Show>

      <Show
        when={!query.isLoading}
        fallback={
          <div class="flex flex-1 items-center justify-center p-6">
            <p class="text-sm text-v2-text-text-muted">正在加载技法库…</p>
          </div>
        }
      >
        <Show when={!selectedTechnique() && !creating()} fallback={
          <TechniqueDetail
            technique={selectedTechnique()}
            onBack={handleBack}
            onCreate={() => setCreating(true)}
          />
        }>
          <Show when={!query.error} fallback={
            <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6">
              <p class="text-sm text-v2-text-text-muted">{errorText(query.error)}</p>
              <ButtonV2 size="small" variant="outline" onClick={() => void query.refetch()}>重试</ButtonV2>
            </div>
          }>
            <TechniqueList techniques={techniques()} onSelect={setSelectedId} />
          </Show>
        </Show>
      </Show>
    </div>
  )
}

function TechniqueList(props: { techniques: ReadonlyArray<Technique>; onSelect: (id: string) => void }) {
  const [search, setSearch] = createSignal("")
  const [level, setLevel] = createSignal<"all" | TechniqueLevel>("all")
  const [status, setStatus] = createSignal<"all" | TechniqueStatus>("all")

  const levelFilterOptions = [...ERROR_OPTIONS, ...LEVEL_OPTIONS] as SelectOption<"all" | TechniqueLevel>[]
  const statusFilterOptions = [...ERROR_OPTIONS, ...STATUS_OPTIONS] as SelectOption<"all" | TechniqueStatus>[]

  const filtered = createMemo(() => {
    const keyword = search().trim().toLowerCase()
    return props.techniques.filter((item) => {
      if (level() !== "all" && item.level !== level()) return false
      if (status() !== "all" && item.status !== status()) return false
      if (!keyword) return true
      const haystack = [item.name, item.principle, item.instruction, ...item.sceneTypes].join("\n").toLowerCase()
      return haystack.includes(keyword)
    })
  })

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="space-y-2 border-b border-v2-border-border-base px-4 py-3">
        <TextInputV2
          value={search()}
          onInput={(event) => setSearch(event.currentTarget.value)}
          placeholder="搜索名称、原理、指令或场景"
          appearance="base"
          fluid
        />
        <div class="grid grid-cols-2 gap-2">
          <SelectV2
            options={levelFilterOptions}
            value={(item) => item.value}
            label={(item) => item.label}
            current={levelFilterOptions.find((item) => item.value === level())}
            onSelect={(item) => setLevel(item?.value ?? "all")}
          />
          <SelectV2
            options={statusFilterOptions}
            value={(item) => item.value}
            label={(item) => item.label}
            current={statusFilterOptions.find((item) => item.value === status())}
            onSelect={(item) => setStatus(item?.value ?? "all")}
          />
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <Show
          when={filtered().length > 0}
          fallback={<p class="p-6 text-center text-sm text-v2-text-text-muted">还没有技法</p>}
        >
          <For each={filtered()}>
            {(technique) => (
              <button
                type="button"
                class="w-full border-b border-v2-border-border-base px-4 py-3 text-left transition hover:bg-v2-background-bg-layer-02"
                onClick={() => props.onSelect(technique.id)}
              >
                <div class="flex items-start justify-between gap-2">
                  <span class="text-sm font-medium text-v2-text-text-base">{technique.name}</span>
                  <Tag variant={statusVariant(technique.status)}>{optionLabel(STATUS_OPTIONS, technique.status)}</Tag>
                </div>
                <Show when={technique.principle}>
                  <p class="mt-1 line-clamp-2 text-xs text-v2-text-text-muted">{technique.principle}</p>
                </Show>
                <div class="mt-2 flex flex-wrap items-center gap-1.5">
                  <span class="text-xs text-v2-text-text-muted">置信度 {Math.round(technique.confidence * 100)}%</span>
                  <span class="text-xs text-v2-text-text-muted">{optionLabel(LEVEL_OPTIONS, technique.level)}</span>
                  <For each={technique.sceneTypes.slice(0, 3)}>
                    {(scene) => <Tag variant="neutral">{scene}</Tag>}
                  </For>
                </div>
              </button>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}

function TechniqueDetail(props: {
  technique: Technique | undefined
  onBack: () => void
  onCreate: () => void
}) {
  const [editing, setEditing] = createSignal(false)
  const query = useTechniqueDetail(() => props.technique?.id ?? null)
  const confirmDelete = useConfirmDelete()
  const deleteTechnique = useDeleteTechnique()

  const feedbacks = createMemo(() => query.data?.feedbacks ?? [])
  const feedbackSummary = createMemo(() => {
    const list = feedbacks()
    const used = list.filter((item) => item.wasUsed).length
    const average = list.length > 0 ? list.reduce((sum, item) => sum + item.score, 0) / list.length : 0
    return {
      total: list.length,
      used,
      rate: list.length > 0 ? Math.round((used / list.length) * 100) : null,
      average: Math.round(average * 100),
    }
  })

  const handleDelete = () => {
    const technique = props.technique
    if (!technique) return
    confirmDelete({
      title: "删除技法",
      message: `确定要删除「${technique.name}」吗？此操作不可逆。`,
      onConfirm: () => {
        deleteTechnique.mutate(
          { techniqueID: technique.id },
          { onSuccess: () => { props.onBack(); setEditing(false) } },
        )
      },
    })
  }

  return (
    <Show
      when={props.technique}
      fallback={
        <div class="min-h-0 flex-1">
          <TechniqueForm mode="create" onDone={props.onBack} />
        </div>
      }
    >
      {(technique) => (
        <div class="flex min-h-0 flex-1 flex-col">
          <div class="border-b border-v2-border-border-base px-4 py-3">
            <div class="flex items-center gap-2">
              <ButtonV2 size="small" variant="ghost-muted" icon="chevron-down" onClick={props.onBack}>
                返回
              </ButtonV2>
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-v2-text-text-base">{technique().name}</span>
            </div>
            <div class="mt-2 flex items-center gap-2">
              <Tag variant={statusVariant(technique().status)}>{optionLabel(STATUS_OPTIONS, technique().status)}</Tag>
              <Show when={technique().scope === "adult"}>
                <Tag variant="warning">受限分级</Tag>
              </Show>
              <span class="text-xs text-v2-text-text-muted">
                {optionLabel(LEVEL_OPTIONS, technique().level)} · 置信度 {Math.round(technique().confidence * 100)}%
              </span>
            </div>
          </div>

          <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <Show when={!editing()} fallback={
              <TechniqueForm mode="edit" technique={technique()} onDone={() => setEditing(false)} />
            }>
              <div class="space-y-4">
                <DetailField label="原理" value={technique().principle || "未填写"} />
                <DetailField label="适用时机" value={technique().whenToUse?.trim() || "未标注"} />
                <DetailField label="指令" value={technique().instruction} />
                <div>
                  <h4 class="text-xs font-medium uppercase tracking-wider text-v2-text-text-muted">问题标签</h4>
                  <Show
                    when={(technique().problemTags?.length ?? 0) > 0}
                    fallback={<p class="mt-1 text-sm text-v2-text-text-muted">未标注</p>}
                  >
                    <div class="mt-1 flex flex-wrap gap-1.5">
                      <For each={technique().problemTags ?? []}>{(tag) => <Tag variant="neutral">{tag}</Tag>}</For>
                    </div>
                  </Show>
                </div>
                <DetailField label="常见误用" value={technique().commonMisuse || "未填写"} />
                <DetailField
                  label="使用统计"
                  value={`累计使用 ${technique().usageCount} 次 · 最近使用 ${
                    technique().lastUsedAt ? formatDate(technique().lastUsedAt) : "尚未使用"
                  }`}
                />
                <div>
                  <h4 class="text-xs font-medium uppercase tracking-wider text-v2-text-text-muted">场景标签</h4>
                  <div class="mt-1 flex flex-wrap gap-1.5">
                    <For each={technique().sceneTypes}>{(scene) => <Tag variant="neutral">{scene}</Tag>}</For>
                  </div>
                </div>
                <div>
                  <h4 class="text-xs font-medium uppercase tracking-wider text-v2-text-text-muted">证据</h4>
                  <Show
                    when={technique().evidence.length > 0}
                    fallback={<p class="mt-1 text-sm text-v2-text-text-muted">暂无证据</p>}
                  >
                    <For each={technique().evidence}>
                      {(evidence) => (
                        <div class="mt-2 rounded-md bg-v2-background-bg-layer-02 p-3">
                          <p class="text-xs text-v2-text-text-muted">
                            {[evidence.sourceTitle, evidence.sourceLocation].filter(Boolean).join(" · ")}
                          </p>
                          <p class="mt-1 text-sm text-v2-text-text-base">{evidence.excerpt}</p>
                          <Show when={evidence.annotation}>
                            <p class="mt-1 text-xs text-v2-text-text-muted">{evidence.annotation}</p>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
                <div>
                  <h4 class="text-xs font-medium uppercase tracking-wider text-v2-text-text-muted">反馈记录</h4>
                  <Show
                    when={feedbackSummary().total > 0}
                    fallback={<p class="mt-1 text-sm text-v2-text-text-muted">暂无反馈</p>}
                  >
                    <p class="mt-1 text-sm text-v2-text-text-muted">
                      共 {feedbackSummary().total} 条 · 实际使用 {feedbackSummary().used} 条
                      {feedbackSummary().rate !== null ? `（使用率 ${feedbackSummary().rate}%）` : ""} · 平均评分{" "}
                      {feedbackSummary().average}%
                    </p>
                    <For each={feedbacks()}>
                      {(feedback) => (
                        <div class="mt-2 rounded-md bg-v2-background-bg-layer-02 p-3">
                          <div class="flex items-center justify-between">
                            <span class="text-sm text-v2-text-text-base">
                              评分 {Math.round(feedback.score * 100)}%{feedback.wasUsed ? " · 已使用" : ""}
                            </span>
                            <span class="text-xs text-v2-text-text-muted">{formatDate(feedback.createdAt)}</span>
                          </div>
                          <Show when={feedback.comment}>
                            <p class="mt-1 text-xs text-v2-text-text-muted">{feedback.comment}</p>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
              </div>
            </Show>
          </div>

          <Show when={!editing()}>
            <div class="flex items-center gap-2 border-t border-v2-border-border-base px-4 py-3">
              <ButtonV2 size="small" variant="outline" onClick={() => setEditing(true)}>编辑</ButtonV2>
              <ButtonV2 size="small" variant="danger" onClick={handleDelete}>删除</ButtonV2>
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}

function DetailField(props: { label: string; value: string }) {
  return (
    <div>
      <h4 class="text-xs font-medium uppercase tracking-wider text-v2-text-text-muted">{props.label}</h4>
      <p class="mt-1 whitespace-pre-wrap text-sm text-v2-text-text-base">{props.value}</p>
    </div>
  )
}

function TechniqueForm(props: {
  mode: "create" | "edit"
  technique?: Technique
  onDone: () => void
}) {
  const [name, setName] = createSignal(props.technique?.name ?? "")
  const [principle, setPrinciple] = createSignal(props.technique?.principle ?? "")
  const [instruction, setInstruction] = createSignal(props.technique?.instruction ?? "")
  const [scenes, setScenes] = createSignal(props.technique?.sceneTypes.join(", ") ?? "general")
  const [level, setLevel] = createSignal<TechniqueLevel>(props.technique?.level ?? "paragraph")
  const [status, setStatus] = createSignal<TechniqueStatus>(props.technique?.status ?? "unverified")
  const [scope, setScope] = createSignal<TechniqueScope>(props.technique?.scope ?? "general")
  const [commonMisuse, setCommonMisuse] = createSignal(props.technique?.commonMisuse ?? "")
  const [whenToUse, setWhenToUse] = createSignal(props.technique?.whenToUse ?? "")
  const [problemTags, setProblemTags] = createSignal((props.technique?.problemTags ?? []).join(", "))
  const [evidence, setEvidence] = createSignal(props.technique ? formatEvidenceText(props.technique) : "")
  const [touched, setTouched] = createSignal(false)

  const createTechnique = useCreateTechnique()
  const updateTechnique = useUpdateTechnique()
  const saving = createTechnique.isPending || updateTechnique.isPending
  const mutationError = createMemo(() => createTechnique.error ?? updateTechnique.error)
  const nameInvalid = () => touched() && name().trim().length === 0
  const instructionInvalid = () => touched() && instruction().trim().length === 0

  const submit = () => {
    setTouched(true)
    if (!name().trim() || !instruction().trim()) return
    const payload = {
      name: name().trim(),
      instruction: instruction().trim(),
      principle: principle().trim(),
      sceneTypes: scenes().split(/[，,]/).map((item) => item.trim()).filter(Boolean),
      level: level(),
      status: status(),
      scope: scope(),
      commonMisuse: commonMisuse().trim(),
      whenToUse: whenToUse().trim(),
      problemTags: problemTags().split(/[，,]/).map((item) => item.trim()).filter(Boolean),
      evidence: parseEvidenceText(evidence()),
    }
    if (props.mode === "create") {
      createTechnique.mutate(payload, { onSuccess: props.onDone })
      return
    }
    const technique = props.technique
    if (!technique) return
    updateTechnique.mutate({ ...payload, techniqueID: technique.id }, { onSuccess: props.onDone })
  }

  return (
    <div class="space-y-3">
      <FormField label="名称">
        <TextInputV2 value={name()} onInput={(event) => setName(event.currentTarget.value)} invalid={nameInvalid()} fluid />
        <Show when={nameInvalid()}>
          <p class="mt-1 text-xs text-v2-text-text-danger">名称必填</p>
        </Show>
      </FormField>
      <FormField label="原理">
        <TextareaV2 value={principle()} onInput={(event) => setPrinciple(event.currentTarget.value)} rows={3} fluid />
      </FormField>
      <FormField label="指令">
        <TextareaV2
          value={instruction()}
          onInput={(event) => setInstruction(event.currentTarget.value)}
          invalid={instructionInvalid()}
          rows={5}
          fluid
        />
        <Show when={instructionInvalid()}>
          <p class="mt-1 text-xs text-v2-text-text-danger">指令必填</p>
        </Show>
      </FormField>
      <FormField label="适用时机">
        <TextInputV2 value={whenToUse()} onInput={(event) => setWhenToUse(event.currentTarget.value)} fluid />
      </FormField>
      <FormField label="问题标签（用逗号分隔）">
        <TextInputV2 value={problemTags()} onInput={(event) => setProblemTags(event.currentTarget.value)} fluid />
      </FormField>
      <FormField label="场景标签（用逗号分隔）">
        <TextInputV2 value={scenes()} onInput={(event) => setScenes(event.currentTarget.value)} fluid />
      </FormField>
      <div class="grid grid-cols-2 gap-2">
        <FormField label="内容性质">
          <SelectV2
            options={SCOPE_OPTIONS}
            value={(item) => item.value}
            label={(item) => item.label}
            current={SCOPE_OPTIONS.find((item) => item.value === scope())}
            onSelect={(item) => { const value = item?.value; if (value) setScope(value) }}
          />
          <Show when={scope() === "adult"}>
            <p class="mt-1 text-xs text-v2-text-text-muted">
              仅同分级书与同分级章节召回：书需在创建时声明（取消"常规向内容"勾选或经检测确认），且当前章节判断匹配时该技法才进入写作候选，其他书与其他章节不可见。
            </p>
          </Show>
        </FormField>
        <FormField label="层级">
          <SelectV2
            options={LEVEL_OPTIONS}
            value={(item) => item.value}
            label={(item) => item.label}
            current={LEVEL_OPTIONS.find((item) => item.value === level())}
            onSelect={(item) => { const value = item?.value; if (value) setLevel(value) }}
          />
        </FormField>
        <FormField label="状态">
          <SelectV2
            options={STATUS_OPTIONS}
            value={(item) => item.value}
            label={(item) => item.label}
            current={STATUS_OPTIONS.find((item) => item.value === status())}
            onSelect={(item) => { const value = item?.value; if (value) setStatus(value) }}
          />
        </FormField>
      </div>
      <Show when={props.mode === "edit"}>
        <p class="text-xs text-v2-text-text-muted">保存后按内容性质控制写作候选，所有技法都保存在本书库。</p>
      </Show>
      <FormField label="常见误用">
        <TextareaV2 value={commonMisuse()} onInput={(event) => setCommonMisuse(event.currentTarget.value)} rows={3} fluid />
      </FormField>
      <FormField label="证据（每行：来源 | 位置 | 摘录 | 注释）">
        <TextareaV2 value={evidence()} onInput={(event) => setEvidence(event.currentTarget.value)} rows={4} fluid />
      </FormField>

      <Show when={mutationError()}>
        <p class="text-xs text-v2-text-text-danger">{errorText(mutationError())}</p>
      </Show>

      <div class="flex items-center gap-2">
        <ButtonV2 size="small" onClick={submit} disabled={saving}>
          {props.mode === "create" ? "创建" : "保存"}
        </ButtonV2>
        <ButtonV2 size="small" variant="ghost" onClick={props.onDone}>取消</ButtonV2>
      </div>
    </div>
  )
}

function FormField(props: { label: string; children: JSX.Element }) {
  return (
    <label class="block">
      <span class="mb-1 block text-xs font-medium text-v2-text-text-muted">{props.label}</span>
      {props.children}
    </label>
  )
}