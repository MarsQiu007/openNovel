import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ModelV2 } from "@opennovel-ai/core/model"
import { ProviderV2 } from "@opennovel-ai/core/provider"

const decode = Schema.decodeUnknownSync(ModelV2.Ref)

describe("ModelV2.Ref", () => {
  test("accepts a model selection without a variant", () => {
    expect(decode({ id: "claude-sonnet", providerID: "anthropic" })).toEqual({
      id: ModelV2.ID.make("claude-sonnet"),
      providerID: ProviderV2.ID.make("anthropic"),
    })
  })

  test("preserves an explicit model variant", () => {
    expect(decode({ id: "claude-sonnet", providerID: "anthropic", variant: "high" })).toEqual({
      id: ModelV2.ID.make("claude-sonnet"),
      providerID: ProviderV2.ID.make("anthropic"),
      variant: ModelV2.VariantID.make("high"),
    })
  })

  test("inputWindow takes the smallest known positive window", () => {
    expect(ModelV2.inputWindow({ context: 1_000_000, input: 400_000, output: 64_000 })).toBe(400_000)
    expect(ModelV2.inputWindow({ context: 400_000, input: 500_000, output: 64_000 })).toBe(400_000)
    expect(ModelV2.inputWindow({ context: 1_000_000, output: 64_000 })).toBe(1_000_000)
    expect(ModelV2.inputWindow({ context: 1_000, input: 2_000, output: 64_000 })).toBe(1_000)
    expect(ModelV2.inputWindow({ context: 432_000, input: 1_000_000, output: 64_000 })).toBe(432_000)
    expect(ModelV2.inputWindow({ context: 0, output: 64_000 })).toBeUndefined()
    expect(ModelV2.inputWindow({ context: 0, input: 0, output: 64_000 })).toBeUndefined()
  })
})
