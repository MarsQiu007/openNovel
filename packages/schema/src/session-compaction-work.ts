export * as SessionCompactionWork from "./session-compaction-work"

import { Schema } from "effect"
import { optional } from "./schema"
import { SessionID } from "./session-id"

export interface SubagentEntry extends Schema.Schema.Type<typeof SubagentEntry> {}
export const SubagentEntry = Schema.Struct({
  id: SessionID,
  agent: Schema.String.pipe(optional),
  title: Schema.String.pipe(optional),
  status: Schema.Literals(["running", "idle"]),
}).annotate({ identifier: "Session.CompactionWork.Subagent" })

export interface BackgroundEntry extends Schema.Schema.Type<typeof BackgroundEntry> {}
export const BackgroundEntry = Schema.Struct({
  kind: Schema.Literal("shell"),
  shellID: Schema.String,
  command: Schema.String,
}).annotate({ identifier: "Session.CompactionWork.Background" })

export const Subagents = Schema.Array(SubagentEntry)
export const Backgrounds = Schema.Array(BackgroundEntry)

export interface Snapshot extends Schema.Schema.Type<typeof Snapshot> {}
export const Snapshot = Schema.Struct({
  subagents: Subagents.pipe(optional),
  background: Backgrounds.pipe(optional),
}).annotate({ identifier: "Session.CompactionWork.Snapshot" })
