import { describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { Model } from "../src/model"

describe("model capabilities", () => {
  test("systemUpdates is optional and preserves true / false on decode", () => {
    const decode = Schema.decodeUnknownSync(Model.Capabilities)
    const base = { tools: true, input: ["text"], output: ["text"] }

    expect(decode({ ...base, systemUpdates: true }).systemUpdates).toBe(true)
    expect(decode({ ...base, systemUpdates: false }).systemUpdates).toBe(false)
    expect(decode(base).systemUpdates).toBeUndefined()
  })

  test("encodes systemUpdates only when present", () => {
    const encode = Schema.encodeSync(Model.Capabilities)
    const base = { tools: true, input: ["text"], output: ["text"] }

    expect(encode({ ...base, systemUpdates: true })).toEqual({ ...base, systemUpdates: true })
    expect(encode(base)).toEqual(base)
  })

  test("JSON codec omits undefined systemUpdates instead of encoding null", () => {
    const codec = Schema.toCodecJson(Model.Capabilities)
    const encode = Schema.encodeUnknownSync(codec)
    const decode = Schema.decodeUnknownSync(codec)
    const base = { tools: true, input: ["text"], output: ["text"] }
    const decoded = decode(base)

    expect(encode({ ...decoded, systemUpdates: undefined })).toEqual(base)
    expect(encode({ ...decoded, systemUpdates: false })).toEqual({ ...base, systemUpdates: false })
    expect(Option.isSome(Schema.decodeUnknownOption(codec)({ ...base, systemUpdates: null }))).toBe(false)
  })
})
