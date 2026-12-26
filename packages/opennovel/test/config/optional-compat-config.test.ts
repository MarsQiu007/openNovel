import { describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { ConfigV1 } from "@opennovel-ai/core/config/v1/config"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

describe("ConfigV1 optionalCompat 共享字段契约", () => {
  test("toCodecJson decode 对 null 保留自有 undefined 键，与原生 optional 字段逐键一致", () => {
    const codec = Schema.toCodecJson(ConfigV1.Info)
    const decoded = Schema.decodeUnknownSync(codec)({ shell: null, compaction: { auto: null } })

    expect(Object.prototype.hasOwnProperty.call(decoded, "shell")).toBe(true)
    expect(decoded.shell).toBeUndefined()

    const nativeShell = Schema.decodeUnknownSync(
      Schema.toCodecJson(Schema.Struct({ shell: Schema.optional(Schema.String) })),
    )({ shell: null })
    expect(Object.prototype.hasOwnProperty.call(decoded, "shell")).toBe(
      Object.prototype.hasOwnProperty.call(nativeShell, "shell"),
    )

    expect(isRecord(decoded.compaction)).toBe(true)
    if (isRecord(decoded.compaction)) {
      expect(Object.prototype.hasOwnProperty.call(decoded.compaction, "auto")).toBe(true)
      expect(decoded.compaction.auto).toBeUndefined()
    }

    const decodedMissing = Schema.decodeUnknownSync(codec)({})
    expect(Object.prototype.hasOwnProperty.call(decodedMissing, "shell")).toBe(false)
  })

  test("普通 decode 与原生 Schema.optional 完全一致（含显式 undefined 键接受、null 拒绝、缺键无自有键）", () => {
    const plainEmpty = Schema.decodeUnknownSync(ConfigV1.Info)({})
    expect(Object.prototype.hasOwnProperty.call(plainEmpty, "shell")).toBe(false)
    expect(Option.isNone(Schema.decodeUnknownOption(ConfigV1.Info)({ shell: null }))).toBe(true)

    const plainUndef = Schema.decodeUnknownOption(ConfigV1.Info)({ shell: undefined })
    expect(Option.isSome(plainUndef)).toBe(true)
    if (Option.isSome(plainUndef)) {
      expect(Object.prototype.hasOwnProperty.call(plainUndef.value, "shell")).toBe(true)
    }

    const nativePlain = Schema.Struct({ shell: Schema.optional(Schema.String) })
    expect(Option.isNone(Schema.decodeUnknownOption(nativePlain)({ shell: null }))).toBe(true)
  })

  test("解码后再编码（handler 直接返回 payload 场景）在 JSON 中省略无值键而非输出 null", () => {
    const codec = Schema.toCodecJson(ConfigV1.Info)
    const decoded = Schema.decodeUnknownSync(codec)({ shell: null, username: "after-null" })
    const encoded = Schema.encodeUnknownSync(codec)(decoded)
    expect(encoded).toEqual({ username: "after-null" })
  })
})
