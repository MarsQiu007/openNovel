/**
 * 工具洞察（工具改进日志）设置：经典与 V2 设置页复用同一组件（v2 属性切换
 * 区块与行原语，同 SettingsSync 的双版本复用方式）。提供启用开关、日志目录、
 * 归因模型来源与快捷配置、待整理/失败状态摘要、一次性确认失败恢复与只读诊断入口。
 * 全局开关与目录经既有全局配置通道读写；归因模型写入 agents["insight-organizer"].model，
 * 不引入第二条模型事实源。组件文案按仓库约束使用内联简体中文，不改动 i18n locale 文件。
 */
import { type Component, type JSX, createMemo, createSignal, For, Show } from "solid-js"
import { createQuery, useQueryClient } from "@tanstack/solid-query"
import { Switch } from "@opennovel-ai/ui/switch"
import { TextField } from "@opennovel-ai/ui/text-field"
import { Button } from "@opennovel-ai/ui/button"
import { Tag } from "@opennovel-ai/ui/v2/badge-v2"
import { ButtonV2 } from "@opennovel-ai/ui/v2/button-v2"
import { TextInputV2 } from "@opennovel-ai/ui/v2/text-input-v2"
import { useDialog } from "@opennovel-ai/ui/context/dialog"
import { useModels } from "@/context/models"
import { useServer } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { useDirectoryPicker } from "./directory-picker"
import { ToolInsightDiagnostics, ToolInsightRecoveryDialog } from "./settings-tool-insight-diagnostics"
import {
  describeModelSource,
  failureKindLabel,
  isAbsoluteDirectoryPath,
  resolveDirectoryCommit,
} from "./settings-tool-insight-logic"
import { SettingsList } from "./settings-list"
import { SettingsListV2 } from "./settings-v2/parts/list"
import { SettingsRowV2 } from "./settings-v2/parts/row"

const ORGANIZE_AGENT = "insight-organizer"
const FOLLOW_VALUE = "__follow__"

function describeError(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const message = Reflect.get(error, "data")
    if (typeof message === "object" && message !== null) {
      const text = Reflect.get(message, "message")
      if (typeof text === "string") return text
    }
  }
  if (error instanceof Error) return error.message
  return String(error)
}

export const SettingsToolInsight: Component<{ v2?: boolean }> = (props) => {
  const serverSync = useServerSync()
  const serverSDK = useServerSDK()
  const server = useServer()
  const models = useModels()
  const dialog = useDialog()
  const queryClient = useQueryClient()
  const pickDirectory = useDirectoryPicker()

  const setting = createMemo(() => serverSync().data.config.toolInsight)
  const directory = createMemo(() => setting()?.directory ?? "")

  // 手动输入草稿：undefined 表示未编辑，显示已保存值；失焦或回车提交
  const [directoryDraft, setDirectoryDraft] = createSignal<string>()
  const shownDirectory = () => directoryDraft() ?? directory()
  const directoryInvalid = createMemo(() => shownDirectory().trim() !== "" && !isAbsoluteDirectoryPath(shownDirectory().trim()))

  const projects = createMemo(() => server.projects.list())
  const [pickedProject, setPickedProject] = createSignal<string>()
  const activeProject = createMemo(() => {
    const list = projects()
    const picked = pickedProject()
    return list.some((item) => item.worktree === picked) ? picked! : (list[0]?.worktree ?? "")
  })

  const client = createMemo(() => {
    const dir = activeProject()
    if (!dir) return undefined
    return serverSDK().createClient({ directory: dir, throwOnError: true })
  })

  const statusQuery = createQuery(() => ({
    queryKey: ["tool-insight", "status", serverSDK().url, activeProject()],
    enabled: !!client() && (setting()?.enabled ?? false),
    queryFn: async () => {
      const result = await client()!.toolInsight.status()
      return result.data
    },
  }))

  const refreshStatus = () => {
    void queryClient.invalidateQueries({ queryKey: ["tool-insight"] })
  }

  const agentModel = createMemo(() => {
    const agents = serverSync().data.config.agent
    if (typeof agents !== "object" || agents === null) return undefined
    const entry = agents[ORGANIZE_AGENT]
    if (typeof entry !== "object" || entry === null) return undefined
    const model = entry.model
    return typeof model === "string" && model !== "" ? model : undefined
  })

  const modelOptions = createMemo(() => {
    const seen = new Set<string>()
    const options: Array<{ value: string; label: string }> = []
    for (const m of models.list()) {
      const value = `${m.provider.id}/${m.id}`
      if (seen.has(value)) continue
      seen.add(value)
      options.push({ value, label: `${m.provider.name} / ${m.name}` })
    }
    const current = agentModel()
    if (current && !seen.has(current)) options.push({ value: current, label: current })
    return options
  })

  const [savingModel, setSavingModel] = createSignal(false)
  const onModelChange = async (value: string) => {
    if (savingModel()) return
    setSavingModel(true)
    try {
      await serverSync().updateConfig({
        agent: { [ORGANIZE_AGENT]: { model: value === FOLLOW_VALUE ? "" : value } },
      })
      refreshStatus()
    } catch (error) {
      showToast({ variant: "error", title: "归因模型保存失败", description: describeError(error) })
    } finally {
      setSavingModel(false)
    }
  }

  const [diagnosticsOpen, setDiagnosticsOpen] = createSignal(false)
  const [focusFingerprint, setFocusFingerprint] = createSignal<{ fingerprint: string; nonce: number }>()
  const openRecovery = () => {
    const current = client()
    if (!current) return
    void dialog.show(() => <ToolInsightRecoveryDialog client={current} onSettled={refreshStatus} />)
  }

  const save = (input: { enabled: boolean; directory: string }) =>
    serverSync()
      .updateConfig({ toolInsight: { enabled: input.enabled, directory: input.directory } })
      .then(() => refreshStatus())
      .catch((error) => showToast({ variant: "error", title: "工具改进日志设置保存失败", description: describeError(error) }))

  const onToggle = (checked: boolean) => void save({ enabled: checked, directory: directory() })

  const commitDirectory = () => {
    const outcome = resolveDirectoryCommit({ saved: directory(), draft: directoryDraft() })
    if (outcome.action === "invalid") return // 行内错误提示已可见，保留草稿供修改
    setDirectoryDraft(undefined)
    if (outcome.action === "save") void save({ enabled: setting()?.enabled ?? false, directory: outcome.value })
  }

  const chooseDirectory = () => {
    const conn = server.current
    if (!conn) return
    pickDirectory({
      server: conn,
      title: "选择工具改进日志目录",
      multiple: false,
      onSelect: (result) => {
        const selected = Array.isArray(result) ? result[0] : result
        if (!selected) return // 取消或空选择：保持原值
        setDirectoryDraft(undefined)
        void save({ enabled: setting()?.enabled ?? false, directory: selected })
      },
    })
  }

  const PickButton = () =>
    props.v2 ? (
      <ButtonV2 variant="neutral" class="shrink-0 whitespace-nowrap" onClick={chooseDirectory}>
        选择…
      </ButtonV2>
    ) : (
      <Button variant="secondary" size="small" onClick={chooseDirectory}>
        选择…
      </Button>
    )

  const ActionButton: Component<{ children: JSX.Element; onClick: () => void; disabled?: boolean }> = (p) =>
    props.v2 ? (
      <ButtonV2 variant="neutral" disabled={p.disabled} onClick={p.onClick}>
        {p.children}
      </ButtonV2>
    ) : (
      <Button variant="secondary" size="small" disabled={p.disabled} onClick={p.onClick}>
        {p.children}
      </Button>
    )

  const List = props.v2 ? SettingsListV2 : SettingsList

  const Section: Component<{ children: JSX.Element }> = (p) => (
    <div classList={{ "settings-v2-section": props.v2, "flex flex-col gap-1": !props.v2 }}>
      <h3 classList={{ "settings-v2-section-title": props.v2, "text-14-medium text-text-strong pb-2": !props.v2 }}>
        工具改进日志
      </h3>
      {p.children}
    </div>
  )

  const Row: Component<{ title: string; description: string; children: JSX.Element }> = (p) => {
    if (props.v2) {
      return (
        <SettingsRowV2 title={p.title} description={p.description}>
          {p.children}
        </SettingsRowV2>
      )
    }
    return (
      <div class="flex flex-wrap items-center gap-4 py-3 border-b border-border-weak-base last:border-none sm:flex-nowrap">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-14-medium text-text-strong">{p.title}</span>
          <span class="text-12-regular text-text-weak">{p.description}</span>
        </div>
        <div class="flex w-full justify-end sm:w-auto sm:shrink-0">{p.children}</div>
      </div>
    )
  }

  const modelSummary = createMemo(() => describeModelSource(statusQuery.data?.model))
  const counts = createMemo(() => statusQuery.data?.counts ?? { pending: 0, organized: 0, failed: 0, pendingEvidence: 0 })
  const recentFailure = createMemo(() => statusQuery.data?.recentFailure)

  return (
    <Section>
      <List>
        <Row
          title="启用工具改进日志"
          description="记录写作过程中的工具问题，并支持在隔离临时项目中自动复测；默认关闭，不产生模型请求，日志只保存在本机。"
        >
          <div data-action="settings-tool-insight-enabled">
            <Switch checked={setting()?.enabled ?? false} onChange={onToggle} />
          </div>
        </Row>
        <Row title="日志目录" description="留空使用默认位置（项目自评价目录下的 tool-insight 子目录）。">
          <Show
            when={props.v2}
            fallback={
              <div class="flex items-center gap-2" data-action="settings-tool-insight-directory">
                <TextField
                  value={shownDirectory()}
                  placeholder="留空使用默认位置"
                  spellcheck={false}
                  onChange={(value) => setDirectoryDraft(value)}
                  onBlur={commitDirectory}
                  onKeyDown={(event: KeyboardEvent) => {
                    if (event.key === "Enter") commitDirectory()
                  }}
                  validationState={directoryInvalid() ? "invalid" : undefined}
                  error={directoryInvalid() ? "请输入绝对路径，或留空使用默认位置" : undefined}
                  class="w-64"
                />
                <PickButton />
              </div>
            }
          >
            <div
              class="flex w-full items-start justify-end gap-2 sm:w-auto"
              data-action="settings-tool-insight-directory"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-1.5 sm:w-64 sm:flex-none">
                <TextInputV2
                  value={shownDirectory()}
                  placeholder="留空使用默认位置"
                  spellcheck={false}
                  invalid={directoryInvalid()}
                  onInput={(event) => setDirectoryDraft(event.currentTarget.value)}
                  onBlur={commitDirectory}
                  onKeyDown={(event: KeyboardEvent) => {
                    if (event.key === "Enter") commitDirectory()
                  }}
                />
                <Show when={directoryInvalid()}>
                  <span class="text-11-regular text-v2-state-fg-danger">请输入绝对路径，或留空使用默认位置</span>
                </Show>
              </div>
              <PickButton />
            </div>
          </Show>
        </Row>
        <Show when={setting()?.enabled}>
          <Show
            when={activeProject()}
            fallback={
              <Row title="项目日志状态" description="工具改进日志按项目隔离存储。">
                <span class="text-12-regular text-text-weak">打开一个项目后可查看归因状态与诊断记录</span>
              </Row>
            }
          >
            <Show when={projects().length > 1}>
              <Row title="查看项目" description="切换要查看状态与诊断记录的项目。">
                <select
                  class="h-8 max-w-64 rounded-md border border-border-weak-base bg-surface-base px-2 text-12-regular text-text-strong"
                  value={activeProject()}
                  onChange={(e) => {
                    setPickedProject(e.currentTarget.value)
                    setDiagnosticsOpen(false)
                  }}
                >
                  <For each={projects()}>{(project) => <option value={project.worktree}>{project.worktree}</option>}</For>
                </select>
              </Row>
            </Show>
            <Row title="归因模型" description={modelSummary().hint}>
              <div class="flex flex-wrap items-center justify-end gap-2" data-action="settings-tool-insight-model">
                <select
                  class="h-8 max-w-64 rounded-md border border-border-weak-base bg-surface-base px-2 text-12-regular text-text-strong"
                  value={agentModel() ?? FOLLOW_VALUE}
                  disabled={savingModel()}
                  onChange={(e) => void onModelChange(e.currentTarget.value)}
                >
                  <option value={FOLLOW_VALUE}>跟随全局默认</option>
                  <For each={modelOptions()}>{(option) => <option value={option.value}>{option.label}</option>}</For>
                </select>
                <span class="max-w-56 truncate text-11-regular text-text-weak" title={modelSummary().title}>
                  当前：{statusQuery.isLoading ? "读取中…" : modelSummary().title}
                </span>
              </div>
            </Row>
            <Row
              title="整理状态与诊断"
              description={`恢复需当次确认，诊断默认脱敏且不写日志。日志根：${statusQuery.data?.root ?? "读取中…"}`}
            >
              <div class="flex flex-col items-end gap-1.5" data-action="settings-tool-insight-status">
                <div class="flex flex-wrap items-center justify-end gap-1.5">
                  <Tag variant="warning">待整理 {counts().pending}</Tag>
                  <Tag variant="success">已整理 {counts().organized}</Tag>
                  <Tag variant={counts().failed > 0 ? "danger" : "neutral"}>失败 {counts().failed}</Tag>
                  <Tag variant="neutral">待整理证据 {counts().pendingEvidence}</Tag>
                </div>
                <div class="flex flex-wrap items-center justify-end gap-2">
                  <ActionButton onClick={refreshStatus} disabled={statusQuery.isFetching}>
                    刷新
                  </ActionButton>
                  <ActionButton onClick={openRecovery} disabled={counts().failed === 0}>
                    失败恢复
                  </ActionButton>
                  <ActionButton onClick={() => setDiagnosticsOpen((open) => !open)}>
                    {diagnosticsOpen() ? "收起诊断" : "诊断查询"}
                  </ActionButton>
                </div>
              </div>
            </Row>
            <Show when={recentFailure()}>
              {(failure) => (
                <div class="flex flex-col gap-1 rounded-md border border-border-weak-base bg-surface-base px-3 py-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <Tag variant="danger">{failureKindLabel(failure().failureKind)}</Tag>
                    <button
                      type="button"
                      class="text-left text-12-medium text-text-strong hover:underline"
                      title="在诊断中查看该问题"
                      onClick={() => {
                        setFocusFingerprint({ fingerprint: failure().fingerprint, nonce: Date.now() })
                        setDiagnosticsOpen(true)
                      }}
                    >
                      {failure().title}
                    </button>
                    <span class="ml-auto text-11-regular text-text-weak">{new Date(failure().updatedAt).toLocaleString("zh-CN")}</span>
                  </div>
                  <Show when={failure().organizeError}>
                    <span class="break-all text-11-regular text-text-weak">{failure().organizeError}</span>
                  </Show>
                  <Show when={failure().failureKind === "auth"}>
                    <span class="text-11-regular text-text-weak">
                      本地存在凭证配置不代表远端凭证有效；请在上方更换可用模型或在提供方设置中更新凭证后重试。
                    </span>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={diagnosticsOpen() && client()}>
              <ToolInsightDiagnostics client={client()!} v2={props.v2} focusFingerprint={focusFingerprint()} />
            </Show>
          </Show>
        </Show>
      </List>
    </Section>
  )
}
