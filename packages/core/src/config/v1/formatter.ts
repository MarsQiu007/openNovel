export * as ConfigFormatterV1 from "./formatter"

import { optionalCompat } from "@opennovel-ai/schema/schema"
import { Schema } from "effect"

export const Entry = Schema.Struct({
  disabled: optionalCompat(Schema.Boolean),
  command: optionalCompat(Schema.mutable(Schema.Array(Schema.String))),
  environment: optionalCompat(Schema.Record(Schema.String, Schema.String)),
  extensions: optionalCompat(Schema.mutable(Schema.Array(Schema.String))),
})

export const Info = Schema.Union([Schema.Boolean, Schema.Record(Schema.String, Entry)])
export type Info = Schema.Schema.Type<typeof Info>
