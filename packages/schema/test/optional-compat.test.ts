import { describe, expect, test } from "bun:test"
import { Option, Schema, SchemaRepresentation } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { optionalCompat } from "../src/schema"

const nativeStruct = Schema.Struct({ x: Schema.optional(Schema.String) })
const compatStruct = Schema.Struct({ x: optionalCompat(Schema.String) })
const nestedSchema = Schema.Struct({
  shell: optionalCompat(Schema.String),
  items: Schema.Array(Schema.Struct({ label: optionalCompat(Schema.String) })),
  child: Schema.Struct({ note: optionalCompat(Schema.String) }).pipe(Schema.optional),
})

describe("optionalCompat", () => {
  test("toCodecJson decode matches native Schema.optional key presence and values", () => {
    const nativeJson = Schema.toCodecJson(nativeStruct)
    const compatJson = Schema.toCodecJson(compatStruct)
    const decodeNative = Schema.decodeUnknownSync(nativeJson)
    const decodeCompat = Schema.decodeUnknownSync(compatJson)

    for (const input of [{}, { x: null }, { x: "ok" }]) {
      const nativeOut = decodeNative(input)
      const compatOut = decodeCompat(input)
      expect(Object.keys(compatOut)).toEqual(Object.keys(nativeOut))
      expect(compatOut).toEqual(nativeOut)
    }

    const fromNull = decodeCompat({ x: null })
    expect(Object.prototype.hasOwnProperty.call(fromNull, "x")).toBe(true)
    expect(fromNull.x).toBeUndefined()
    expect(Object.keys(decodeCompat({}))).toEqual([])
    expect(Option.isNone(Schema.decodeUnknownOption(compatJson)({ x: 123 }))).toBe(true)
  })

  test("toCodecJson encode omits undefined while native JSON codec would emit null", () => {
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

  test("plain decode and encode match native behavior on all JSON and undefined-key inputs", () => {
    const nativePlainDecode = Schema.decodeUnknownSync(nativeStruct)
    const plainDecode = Schema.decodeUnknownSync(compatStruct)
    const plainEncode = Schema.encodeSync(compatStruct)
    expect(Object.keys(plainDecode({}))).toEqual(Object.keys(nativePlainDecode({})))
    expect(Option.isNone(Schema.decodeUnknownOption(compatStruct)({ x: null }))).toBe(true)
    const plainUndef = plainDecode({ x: undefined })
    expect(Object.prototype.hasOwnProperty.call(plainUndef, "x")).toBe(true)
    expect(plainUndef.x).toBeUndefined()
    expect(plainEncode({ x: undefined })).toEqual({})
    expect(plainEncode({ x: "a" })).toEqual({ x: "a" })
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

  test("OpenAPI and code-document metadata match native Schema.optional with outer and inner annotations", () => {
    const bases = [
      Schema.String,
      Schema.Int,
      Schema.Union([Schema.Int, Schema.Boolean]),
      Schema.Struct({ a: Schema.String }),
      Schema.Array(Schema.String),
      Schema.NullOr(Schema.String),
    ]

    const specShape = Schema.Struct({
      paths: Schema.Struct({
        "/e": Schema.Struct({
          get: Schema.Struct({
            responses: Schema.Struct({
              "200": Schema.Struct({
                content: Schema.Struct({
                  "application/json": Schema.Struct({
                    schema: Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Unknown) }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    })

    const specFor = (field: Schema.Top) => {
      const api = HttpApi.make("MetaProbe").add(
        HttpApiGroup.make("g").add(HttpApiEndpoint.get("e", "/e", { success: Schema.Struct({ f: field }) })),
      )
      return Schema.decodeUnknownSync(specShape)(OpenApi.fromApi(api)).paths["/e"].get.responses["200"].content[
        "application/json"
      ].schema.properties.f
    }

    for (const base of bases) {
      for (const inner of [false, true]) {
        const b = inner ? base.annotate({ description: "INNER_DESC" }).annotateKey({ description: "INNER_KEY_DESC" }) : base
        for (const wrap of [
          (s: Schema.Top) => s,
          (s: Schema.Top) => s.annotate({ description: "OUTER_DESC" }),
          (s: Schema.Top) => s.annotateKey({ description: "KEY_DESC" }),
        ]) {
          const f = wrap(b)
          expect(specFor(optionalCompat(f))).toEqual(specFor(Schema.optional(f)))
          const docCompat = SchemaRepresentation.toCodeDocument(SchemaRepresentation.fromASTs([Schema.Struct({ f: optionalCompat(f) }).ast]))
          const docNative = SchemaRepresentation.toCodeDocument(SchemaRepresentation.fromASTs([Schema.Struct({ f: Schema.optional(f) }).ast]))
          expect(docCompat.codes[0].Type).toBe(docNative.codes[0].Type)
        }
      }
    }

    const unionDescSpec = specFor(optionalCompat(Schema.Union([Schema.Int, Schema.Boolean]).annotate({ description: "OUTER_DESC" })))
    expect(JSON.stringify(unionDescSpec)).toContain("OUTER_DESC")
  })
})
