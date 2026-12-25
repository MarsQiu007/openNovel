import { DateTime, Effect } from "effect"
import { SessionCompactionWork } from "@opennovel-ai/schema/session-compaction-work"
import { BackgroundJob } from "../background-job"
import { SessionPurpose } from "../plugin/session-purpose"
import { SessionExecution } from "./execution"
import { SessionSchema } from "./schema"
import { SessionStore } from "./store"
import {
  MAX_BACKGROUND,
  MAX_COMMAND_CHARS,
  MAX_IDLE_SUBAGENTS,
  MAX_SUBAGENTS,
  MAX_TITLE_CHARS,
  truncateText,
} from "./compaction-live-work-format"

export type Dependencies = {
  readonly store: Pick<SessionStore.Interface, "list">
  readonly backgroundJobs: Pick<BackgroundJob.Interface, "runningBackground">
  readonly execution: Pick<SessionExecution.Interface, "active">
}

export const collect = Effect.fn("SessionCompactionLiveWork.collect")(function* (
  dependencies: Dependencies,
  sessionID: SessionSchema.ID,
) {
  const children = yield* dependencies.store.list({ parentID: sessionID })
  const active = yield* dependencies.execution.active
  const running = yield* dependencies.backgroundJobs.runningBackground
  // 工具归因等内部后台会话也带 parentID 但只活到归档前，不能作为可复用的 subagent 交给模型
  const visible = children.filter(
    (child) => child.time.archived === undefined && SessionPurpose.lookup(child.id) === undefined,
  )
  const isRunning = (child: SessionSchema.Info) =>
    active.has(child.id) ||
    running.some((recovery) =>
      recovery.kind === "subagent"
        ? recovery.parentSessionID === child.id || recovery.childSessionID === child.id
        : recovery.sessionID === child.id,
    )
  const sorted = [...visible].sort(
    (left, right) => DateTime.toEpochMillis(right.time.updated) - DateTime.toEpochMillis(left.time.updated),
  )
  const runningChildren = sorted.filter(isRunning)
  const idleChildren = sorted.filter((child) => !isRunning(child)).slice(0, MAX_IDLE_SUBAGENTS)
  const subagents = [...runningChildren, ...idleChildren].slice(0, MAX_SUBAGENTS).map((child) => {
    const title = child.title.length > 0 ? truncateText(child.title, MAX_TITLE_CHARS) : undefined
    const agent = child.agent === undefined ? undefined : String(child.agent)
    return {
      id: child.id,
      status: isRunning(child) ? ("running" as const) : ("idle" as const),
      ...(agent === undefined ? {} : { agent }),
      ...(title === undefined ? {} : { title }),
    } satisfies SessionCompactionWork.SubagentEntry
  })
  const background = running
    .filter(
      (recovery): recovery is Extract<BackgroundJob.Recovery, { kind: "shell" }> =>
        recovery.kind === "shell" && recovery.sessionID === sessionID,
    )
    .slice(0, MAX_BACKGROUND)
    .map((recovery) => ({
      kind: "shell" as const,
      shellID: recovery.shellID,
      command: truncateText(recovery.command, MAX_COMMAND_CHARS),
    }))
  return {
    ...(subagents.length === 0 ? {} : { subagents }),
    ...(background.length === 0 ? {} : { background }),
  } satisfies SessionCompactionWork.Snapshot
})
