export * as ConfigSkillsV1 from "./skills"

import { optionalCompat } from "@opennovel-ai/schema/schema"
import { Schema } from "effect"

export const Info = Schema.Struct({
  paths: optionalCompat(Schema.Array(Schema.String)).annotate({
    description: "Additional paths to skill folders",
  }),
  urls: optionalCompat(Schema.Array(Schema.String)).annotate({
    description: "URLs to fetch skills from (e.g., https://example.com/.well-known/skills/)",
  }),
})
export type Info = Schema.Schema.Type<typeof Info>
