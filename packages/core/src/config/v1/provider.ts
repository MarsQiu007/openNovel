export * as ConfigProviderV1 from "./provider"

import { optionalCompat } from "@opennovel-ai/schema/schema"
import { Schema } from "effect"
import { PositiveInt } from "../../schema"

export const ModelStatus = Schema.Literals(["alpha", "beta", "deprecated", "active"])

export const Model = Schema.Struct({
  id: optionalCompat(Schema.String),
  name: optionalCompat(Schema.String),
  family: optionalCompat(Schema.String),
  release_date: optionalCompat(Schema.String),
  attachment: optionalCompat(Schema.Boolean),
  reasoning: optionalCompat(Schema.Boolean),
  temperature: optionalCompat(Schema.Boolean),
  tool_call: optionalCompat(Schema.Boolean),
  interleaved: optionalCompat(
    Schema.Union([
      Schema.Literal(true),
      Schema.Struct({
        field: Schema.Literals(["reasoning", "reasoning_content", "reasoning_details"]),
      }),
    ]),
  ),
  cost: optionalCompat(
    Schema.Struct({
      input: Schema.Finite,
      output: Schema.Finite,
      cache_read: optionalCompat(Schema.Finite),
      cache_write: optionalCompat(Schema.Finite),
      context_over_200k: optionalCompat(
        Schema.Struct({
          input: Schema.Finite,
          output: Schema.Finite,
          cache_read: optionalCompat(Schema.Finite),
          cache_write: optionalCompat(Schema.Finite),
        }),
      ),
    }),
  ),
  limit: optionalCompat(
    Schema.Struct({
      context: Schema.Finite,
      input: optionalCompat(Schema.Finite),
      output: Schema.Finite,
    }),
  ),
  modalities: optionalCompat(
    Schema.Struct({
      input: optionalCompat(Schema.mutable(Schema.Array(Schema.Literals(["text", "audio", "image", "video", "pdf"])))),
      output: optionalCompat(
        Schema.mutable(Schema.Array(Schema.Literals(["text", "audio", "image", "video", "pdf"]))),
      ),
    }),
  ),
  experimental: optionalCompat(Schema.Boolean),
  status: optionalCompat(ModelStatus),
  provider: optionalCompat(
    Schema.Struct({ npm: optionalCompat(Schema.String), api: optionalCompat(Schema.String) }),
  ),
  options: optionalCompat(Schema.Record(Schema.String, Schema.Any)),
  headers: optionalCompat(Schema.Record(Schema.String, Schema.String)),
  variants: optionalCompat(
    Schema.Record(
      Schema.String,
      Schema.StructWithRest(
        Schema.Struct({
          disabled: optionalCompat(Schema.Boolean).annotate({ description: "Disable this variant for the model" }),
        }),
        [Schema.Record(Schema.String, Schema.Any)],
      ),
    ).annotate({ description: "Variant-specific configuration" }),
  ),
})

export const Info = Schema.Struct({
  api: optionalCompat(Schema.String),
  name: optionalCompat(Schema.String),
  env: optionalCompat(Schema.mutable(Schema.Array(Schema.String))),
  id: optionalCompat(Schema.String),
  npm: optionalCompat(Schema.String),
  whitelist: optionalCompat(Schema.mutable(Schema.Array(Schema.String))),
  blacklist: optionalCompat(Schema.mutable(Schema.Array(Schema.String))),
  options: optionalCompat(
    Schema.StructWithRest(
      Schema.Struct({
        apiKey: optionalCompat(Schema.String),
        baseURL: optionalCompat(Schema.String),
        enterpriseUrl: optionalCompat(Schema.String).annotate({
          description: "GitHub Enterprise URL for copilot authentication",
        }),
        setCacheKey: optionalCompat(Schema.Boolean).annotate({
          description: "Enable promptCacheKey for this provider (default false)",
        }),
        timeout: optionalCompat(
          Schema.Union([PositiveInt, Schema.Literal(false)]).annotate({
            description: "Timeout in milliseconds for full requests to this provider. Set to false to disable timeout.",
          }),
        ).annotate({
          description: "Timeout in milliseconds for full requests to this provider. Set to false to disable timeout.",
        }),
        headerTimeout: optionalCompat(
          Schema.Union([PositiveInt, Schema.Literal(false)]).annotate({
            description:
              "Timeout in milliseconds to wait for response headers. Provider integrations may set defaults. Set to false to disable timeout.",
          }),
        ).annotate({
          description:
            "Timeout in milliseconds to wait for response headers. Provider integrations may set defaults. Set to false to disable timeout.",
        }),
        chunkTimeout: optionalCompat(PositiveInt).annotate({
          description:
            "Timeout in milliseconds between streamed SSE chunks for this provider. If no chunk arrives within this window, the request is aborted.",
        }),
      }),
      [Schema.Record(Schema.String, Schema.Any)],
    ),
  ),
  models: optionalCompat(Schema.Record(Schema.String, Model)),
}).annotate({ identifier: "ProviderConfig" })
export type Info = Schema.Schema.Type<typeof Info>
