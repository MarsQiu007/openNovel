import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { optionalCompat } from "../src/schema"

const nativeStruct = Schema.Struct({ x: Schema.optional(Schema.String) })
const compatStruct = Schema.Struct({ x: optionalCompat(Schema.String) })
const nestedSchema = Schema.Struct({
  shell: optionalCompat(Schema.String),
  items: Schema.Array(Schema.Struct({ label: optionalCompat(Schema.String) })),
  child: Schema.Struct({ note: optionalCompat(Schema.String) }).pipe(Schema.optional),
})

describe("optionalCompat", () => {
  test("toCodecJson decode matches native Schema.optional key presence and values for all JSON inputs", () => {
    const nativeCodec = Schema.toCodecJson(nativeStruct)
    const compatCodec = Schema.toCodecJson(compatStruct)
    const decodeNative = Schema.decodeUnknownSync(nativeCodec)
    const decodeCompat = Schema.decodeUnknownSync(compatCodec)

    for (const input of [{}, { x: null }, { x: "ok" }]) {
      const nativeOut = decodeNative(input)
      const compatOut = decodeCompat(input)
      expect(Object.keys(compatOut)).toEqual(Object.keys(nativeOut))
      expect(compatOut).toEqual(nativeOut)
    }

    const fromNull = decodeCompat({ x: null })
    expect(Object.prototype.hasOwnProperty.call(fromNull, "x")).toBe(true)
    expect(fromNull.x).toBeUndefined()
    const fromMissing = decodeCompat({})
    expect(Object.prototype.hasOwnProperty.call(fromMissing, "x")).toBe(false)
  })

  test("toCodecJson encode omits undefined while native roundtrip would emit null", () => {
    const compatCodec = Schema.toCodecJson(compatStruct)
    const nativeCodec = Schema.toCodecJson(nativeStruct)
    const encodeCompat = Schema.encodeUnknownSync(compatCodec)
    const decodeCompat = Schema.decodeUnknownSync(compatCodec)
    const encodeNative = Schema.encodeUnknownSync(nativeCodec)
    const decodeNative = Schema.decodeUnknownSync(nativeCodec)

    expect(encodeCompat({ x: undefined })).toEqual({})
    expect(encodeCompat({})).toEqual({})
    expect(encodeCompat({ x: "ok" })).toEqual({ x: "ok" })

    expect(encodeCompat(decodeCompat({ x: null }))).toEqual({})
    expect(encodeNative(decodeNative({ x: null }))).toEqual({ x: null })
  })

  test("plain decode handles omitted keys without creating own undefined key and encode omits undefined", () => {
    const plainDecode = Schema.decodeUnknownSync(compatStruct)
    const plainEncode = Schema.encodeSync(compatStruct)
    expect(Object.keys(plainDecode({}))).toEqual([])
    expect(plainEncode({ x: undefined })).toEqual({})
    expect(plainEncode({ x: "a" })).toEqual({ x: "a" })
    expect(plainDecode({ x: null })).toEqual({ x: undefined })
  })

  test("works for nested structs, arrays and Schema.Class instances without emitting null", () => {
    const nestedCodec = Schema.toCodecJson(nestedSchema)
    const encoded = Schema.encodeUnknownSync(nestedCodec)({
      shell: undefined,
      items: [{ label: undefined }, { label: "one" }],
      child: { note: undefined },
    })
    expect(encoded).toEqual({ items: [{}, { label: "one" }], child: {} })

    class SampleClass extends Schema.Class<SampleClass>("OptionalCompatSampleClass")({
      name: Schema.String,
      shell: optionalCompat(Schema.String),
    }) {}
    const instance = new SampleClass({ name: "demo", shell: undefined })
    expect(Schema.encodeUnknownSync(Schema.toCodecJson(SampleClass))(instance)).toEqual({ name: "demo" })
  })
})
