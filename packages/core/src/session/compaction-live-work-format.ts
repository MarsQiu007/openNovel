import { Option, Schema } from "effect"
import { SessionCompactionWork } from "@opennovel-ai/schema/session-compaction-work"

export const MAX_SUBAGENTS = 20
export const MAX_IDLE_SUBAGENTS = 10
export const MAX_BACKGROUND = 20
export const MAX_TITLE_CHARS = 120
export const MAX_COMMAND_CHARS = 200

export const WORK_NOTE =
  "<subagents> lists this session's direct subagent sessions with ID, agent (when known), running/idle status and title; running means active execution or running background work, idle means otherwise. <background-work> lists this session's running shell jobs with shell ID and command. Both lists were captured when this compaction completed; if they disagree with the summary, the work lists are newer."

const singleLine = (value: string) => value.replace(/\s+/g, " ").trim()

export const truncateText = (value: string, max: number) => {
  const text = singleLine(value)
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const subagentLine = (entry: SessionCompactionWork.SubagentEntry) => {
  const details = [entry.agent, entry.status].filter((value): value is string => value !== undefined).join(", ")
  return `- ${entry.id} (${details})${entry.title ? `: ${singleLine(entry.title)}` : ""}`
}

/** Pure provider-visible rendering shared by checkpoint projection and watermark estimation. */
export const render = (metadata: Readonly<Record<string, unknown>> | undefined): string => {
  if (metadata === undefined) return ""
  const subagents =
    metadata.subagents === undefined
      ? undefined
      : Option.getOrUndefined(Schema.decodeUnknownOption(SessionCompactionWork.Subagents)(metadata.subagents))?.filter(
          (entry) => singleLine(entry.id).length > 0,
        )
  const background =
    metadata.background === undefined
      ? undefined
      : Option.getOrUndefined(
          Schema.decodeUnknownOption(SessionCompactionWork.Backgrounds)(metadata.background),
        )?.filter((entry) => singleLine(entry.command).length > 0)
  if ((subagents?.length ?? 0) === 0 && (background?.length ?? 0) === 0) return ""
  const blocks = [
    ...(subagents && subagents.length > 0
      ? [`<subagents>\n${subagents.map(subagentLine).join("\n")}\n</subagents>`]
      : []),
    ...(background && background.length > 0
      ? [
          `<background-work>\n${background.map((entry) => `- ${entry.kind} (${entry.shellID}): ${singleLine(entry.command)}`).join("\n")}\n</background-work>`,
        ]
      : []),
  ]
  return `${WORK_NOTE}\n\n${blocks.join("\n\n")}`
}
