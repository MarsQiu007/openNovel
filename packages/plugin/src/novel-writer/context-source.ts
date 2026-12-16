/**
 * novel-writer/context SystemContext 源（V2 注入，design §4）。
 *
 * 取代 V1 system.transform hook 的三段注入：值携带三段渲染文本（模式契约 /
 * 灵魂 / 小说上下文快照）与快照所属小说；baseline 按 V1 同序同文拼装；
 * update 分支——mode/soul/小说归属变化（罕见、语义关键）渲染全量新文本，
 * 仅快照变化（每个写作步骤都变）渲染一行变更通知，避免每轮把数千 token
 * 快照重灌进历史（完整快照的权威通道是流水线的 assemble_context_snapshot）。
 *
 * 读取全部降级：DB/文件失败只跳过对应段，不阻断会话（对齐 V1 hook 降级策略）。
 */
import { Effect, Option, Schema } from "effect"
import type { SessionDomain, SystemContextSource } from "../v2/effect/index.js"
import { getSoul } from "./session-store.js"
import { chooseSoul, readGlobalSoulFile } from "./soul.js"
import { recordMetrics } from "./evaluate/metrics.js"
import {
  loadNovelSnapshot,
  renderModeSection,
  renderSnapshotSection,
  renderSoulSection,
} from "./tools/context-render.js"
import { resolveSessionNovel } from "./tools/session-novel.js"

/** novel-writer/context 源值：三段渲染文本 + 快照所属小说。 */
export const NovelContextValue = Schema.Struct({
  mode: Schema.String,
  soul: Schema.optional(Schema.String),
  novelId: Schema.optional(Schema.String),
  snapshot: Schema.optional(Schema.String),
  /** 角色签名：活跃角色/角色名单/称谓/退场角色变化时触发全量重渲（9.x character-context-visibility） */
  charactersKey: Schema.optional(Schema.String),
})
export type NovelContextValue = typeof NovelContextValue.Type

const SNAPSHOT_UPDATED_NOTICE = "【小说写作上下文快照已更新】需要最新细节请调用 assemble_context_snapshot 获取完整快照。"

type LoadedSnapshot = NonNullable<Awaited<ReturnType<typeof loadNovelSnapshot>>>

/** 角色信息签名：活跃角色、全量角色名单与称谓、称谓绑定、退场角色；不含随章纲变化的 outlineRelevant。 */
function buildCharactersKey(snapshot: LoadedSnapshot): string {
  const active = snapshot.activeCharacters
    .map((c) =>
      [
        c.name,
        c.role,
        c.description,
        c.location,
        c.mood,
        c.summary,
        (c.aliases ?? []).join("/"),
        c.profile ? JSON.stringify(c.profile) : "",
      ].join("\u0000"),
    )
    .join("\u0001")
  const binding = snapshot.characterBindingView
  const whitelist = (binding?.characters ?? [])
    .map((c) => [c.name, (c.aliases ?? []).join("/")].join("\u0000"))
    .join("\u0001")
  const bindings = (binding?.aliasBindings ?? []).map((b) => `${b.alias}->${b.characterName}`).join("\u0001")
  const ambiguous = (binding?.ambiguousAliases ?? []).join("/")
  return [active, whitelist, bindings, ambiguous, snapshot.departedCharacters.join("/")].join("\u0002")
}

async function loadValue(
  deps: { session: SessionDomain; directory: string; configDir: string },
  sessionID: string | undefined,
): Promise<Option.Option<NovelContextValue>> {
  // 项目目录解析失败（实际不可达）：按 unavailable 处理，避免渲染残缺 baseline
  const mode = renderModeSection(deps.directory)
  if (!mode) return Option.none()

  const novelId = sessionID
    ? await resolveSessionNovel(deps.session, sessionID, deps.directory).catch(() => undefined)
    : undefined
  const novelSoul = novelId ? (await getSoul(novelId, deps.directory).catch(() => undefined))?.content : undefined
  const globalSoul = await readGlobalSoulFile(deps.configDir)
  const soul = chooseSoul(novelSoul, globalSoul)
  const snapshot = novelId ? await loadNovelSnapshot(novelId, deps.directory).catch(() => undefined) : undefined
  const snapshotSection = snapshot ? renderSnapshotSection(snapshot) : undefined
  // 自评价埋点：快照渲染段体积（C4 拼接信号；增量渲染分支的触发面）
  if (snapshotSection) {
    recordMetrics(deps.directory, { domain: "c4-context", key: "context.snapshot.chars", delta: snapshotSection.length })
  }

  const charactersKey = snapshot ? buildCharactersKey(snapshot) : undefined
  return Option.some({
    mode,
    ...(soul ? { soul: renderSoulSection(soul) } : {}),
    ...(novelId ? { novelId } : {}),
    ...(snapshotSection ? { snapshot: snapshotSection } : {}),
    ...(charactersKey !== undefined ? { charactersKey } : {}),
  })
}

/** V1 同序同文三段拼装：模式契约 → 灵魂 → 快照。directory 供自评价埋点（C4 全量渲染计数） */
function renderBaseline(value: NovelContextValue, directory?: string): string {
  if (directory) recordMetrics(directory, { domain: "c4-context", key: "context.render.full", delta: 1 })
  return [value.mode, value.soul, value.snapshot].filter((s): s is string => s !== undefined).join("\n\n")
}

/** update 分支：语义变化全量重渲（计 full），仅快照变化走一行通知（计 incremental） */
function renderUpdate(previous: NovelContextValue, current: NovelContextValue, directory?: string): string {
  if (
    previous.mode !== current.mode ||
    previous.soul !== current.soul ||
    previous.novelId !== current.novelId ||
    previous.charactersKey !== current.charactersKey
  ) {
    if (directory) recordMetrics(directory, { domain: "c4-context", key: "context.render.full", delta: 1 })
    return renderBaseline(current)
  }
  if (directory) recordMetrics(directory, { domain: "c4-context", key: "context.render.incremental", delta: 1 })
  return SNAPSHOT_UPDATED_NOTICE
}

export function createNovelContextSource(deps: {
  session: SessionDomain
  directory: string
  configDir: string
}): SystemContextSource<NovelContextValue> {
  return {
    key: "novel-writer/context",
    codec: NovelContextValue,
    load: (context) => Effect.promise(() => loadValue(deps, context.sessionID)),
    baseline: (value) => renderBaseline(value, deps.directory),
    update: (previous, current) => renderUpdate(previous, current, deps.directory),
  }
}
