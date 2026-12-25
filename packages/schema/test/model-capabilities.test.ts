import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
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
})
