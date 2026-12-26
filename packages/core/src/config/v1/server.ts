export * as ConfigServerV1 from "./server"

import { optionalCompat } from "@opennovel-ai/schema/schema"
import { Schema } from "effect"
import { PositiveInt } from "../../schema"

export const Server = Schema.Struct({
  port: optionalCompat(PositiveInt).annotate({
    description: "Port to listen on",
  }),
  hostname: optionalCompat(Schema.String).annotate({ description: "Hostname to listen on" }),
  mdns: optionalCompat(Schema.Boolean).annotate({ description: "Enable mDNS service discovery" }),
  mdnsDomain: optionalCompat(Schema.String).annotate({
    description: "Custom domain name for mDNS service (default: opennovel.local)",
  }),
  cors: optionalCompat(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Additional domains to allow for CORS",
  }),
}).annotate({ identifier: "ServerConfig" })
export type Server = Schema.Schema.Type<typeof Server>
