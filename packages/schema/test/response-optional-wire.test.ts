import { describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { SessionEvent } from "../src/session-event"
import { SessionMessage } from "../src/session-message"

const usage = {
  input: 10,
  output: 20,
  reasoning: 0,
  cache: { read: 0, write: 0 },
}

describe("session response optional wire encoding", () => {
  test("Compaction JSON codec omits undefined error/cause/usage while plain encode/decode stays unchanged", () => {
    const schema = SessionMessage.Compaction
    const jsonCodec = Schema.toCodecJson(schema)
    const wireBase = {
      id: "msg_01j00000000000000000000000",
      type: "compaction" as const,
      reason: "auto" as const,
      summary: "summary",
      recent: "recent",
      status: "completed" as const,
      time: { created: 1700000000000 },
    }
    const decoded = Schema.decodeUnknownSync(jsonCodec)(wireBase)

    const encoded = Schema.encodeUnknownSync(jsonCodec)({
      ...decoded,
      error: undefined,
      cause: undefined,
      usage: undefined,
    })
    expect(encoded).toEqual(wireBase)
    expect(JSON.stringify(encoded)).not.toContain("null")

    const withValues = Schema.decodeUnknownSync(jsonCodec)(
      Schema.encodeUnknownSync(jsonCodec)({
        ...decoded,
        error: { type: "compaction.failed", message: "boom" },
        cause: "user",
        usage,
      }),
    )
    expect(withValues.error).toEqual({ type: "compaction.failed", message: "boom" })
    expect(withValues.cause).toBe("user")
    expect(withValues.usage).toEqual(usage)

    const plainEncode = Schema.encodeUnknownSync(schema)
    const plainDecoded = Schema.decodeUnknownSync(schema)(wireBase)
    expect(plainEncode({ ...plainDecoded, usage: undefined, error: undefined })).toEqual(plainEncode(plainDecoded))
    expect(Option.isSome(Schema.decodeUnknownOption(schema)({ ...wireBase, usage: null }))).toBe(false)
  })

  test("Compaction.Ended event JSON codec omits undefined data.usage and keeps explicit values", () => {
    const ended = SessionEvent.Compaction.Ended
    const jsonCodec = Schema.toCodecJson(ended)
    const wire = {
      type: ended.type,
      id: "evt_01j00000000000000000000000",
      data: {
        sessionID: "ses_01j00000000000000000000000",
        messageID: "msg_01j00000000000000000000000",
        timestamp: 1700000000000,
        reason: "auto" as const,
        text: "summary",
        recent: "recent",
      },
    }
    const decoded = Schema.decodeUnknownSync(jsonCodec)(wire)

    const withoutUsage = Schema.encodeUnknownSync(jsonCodec)({
      ...decoded,
      data: { ...decoded.data, usage: undefined },
    })
    expect(JSON.stringify(withoutUsage)).not.toContain("usage")
    expect(JSON.stringify(withoutUsage)).not.toContain("null")

    const withUsage = Schema.encodeUnknownSync(jsonCodec)({
      ...decoded,
      data: { ...decoded.data, usage },
    })
    const roundtrip = Schema.decodeUnknownSync(jsonCodec)(withUsage)
    expect(roundtrip.data.usage).toEqual(usage)

    const fromJson = Schema.fromJsonString(ended)
    const sseText = Schema.encodeSync(fromJson)({ ...decoded, data: { ...decoded.data, usage: undefined } })
    expect(sseText).not.toContain('"usage":null')
    expect(Option.isSome(Schema.decodeUnknownOption(fromJson)(sseText))).toBe(true)
  })
})
