export * as ConfigCommandV1 from "./command"

import { optionalCompat } from "@opennovel-ai/schema/schema"
import { Schema } from "effect"

export const Info = Schema.Struct({
  template: Schema.String,
  description: optionalCompat(Schema.String),
  agent: optionalCompat(Schema.String),
  model: optionalCompat(Schema.String),
  variant: optionalCompat(Schema.String),
  subtask: optionalCompat(Schema.Boolean),
})
export type Info = Schema.Schema.Type<typeof Info>
