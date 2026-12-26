export * as ConfigConsoleStateV1 from "./console-state"

import { optionalCompat } from "@opennovel-ai/schema/schema"
import { Schema } from "effect"
import { NonNegativeInt } from "../../schema"

export class ConsoleState extends Schema.Class<ConsoleState>("ConsoleState")({
  consoleManagedProviders: Schema.mutable(Schema.Array(Schema.String)),
  activeOrgName: optionalCompat(Schema.String),
  switchableOrgCount: NonNegativeInt,
}) {}

export const emptyConsoleState: ConsoleState = ConsoleState.make({
  consoleManagedProviders: [],
  activeOrgName: undefined,
  switchableOrgCount: 0,
})
