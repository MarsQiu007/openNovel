import { Option, Schema, SchemaAST } from "effect"

type PropertySig = { readonly name: PropertyKey; readonly type: SchemaAST.AST }

type WireCodec = Schema.Codec<unknown, unknown>

const STRING_POOL = [
  ...["wrk_", "ses_", "msg_", "evt_", "prj_", "pty_", "usr_", "org_", "agt_", "prt_", "call_", "tl_", "per_", "que_", "qst_"].flatMap(
    (p) => [`${p}01j00000000000000000000000`, `${p}test`, `${p}01J00000000000000000000000`],
  ),
  "s",
  "test",
  "a",
  "0",
  "01j00000000000000000000000",
  "01J00000000000000000000000",
  "00000000-0000-0000-0000-000000000000",
  "0000000000000000000000000000000000000000000000000000000000000000",
  "https://example.com",
  "/tmp/test",
  "directory",
  "test/model",
  "provider/model",
  "openai",
  "gpt-4o",
  "a".repeat(100),
]
const NUM_POOL = [1, 0, 10, 100, 1700000000000, -1, 1.5]

function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function toCodec(value: unknown): WireCodec | undefined {
  if (!Schema.isSchema(value)) return undefined
  return Schema.make<WireCodec>(value.ast)
}

function toUnknownList(value: unknown): unknown[] {
  if (value instanceof Set) return [...value]
  if (value instanceof Map) return [...value.values()]
  if (Array.isArray(value)) return value
  if (isRecord(value)) return Object.values(value)
  return []
}

function toCodecList(value: unknown): WireCodec[] {
  const direct = toCodec(value)
  if (direct) return [direct]
  return toUnknownList(value).flatMap(toCodecList)
}

function isStreamSchema(value: unknown): boolean {
  return Schema.isSchema(value) && "~effect/httpapi/HttpApiSchema/Stream" in value
}

function arrayElementType(node: SchemaAST.AST): SchemaAST.AST | undefined {
  if (!SchemaAST.isArrays(node)) return undefined
  return node.rest[0] ?? node.elements[0]
}

function isNullableAst(node: SchemaAST.AST): boolean {
  if (SchemaAST.isNull(node)) return true
  return SchemaAST.isUnion(node) && node.types.some(isNullableAst)
}

function isUndefinedAst(node: SchemaAST.AST): boolean {
  if (SchemaAST.isUndefined(node)) return true
  return SchemaAST.isUnion(node) && node.types.some(isUndefinedAst)
}

function isOptionalField(node: SchemaAST.AST): boolean {
  return node.context?.isOptional === true || isUndefinedAst(node)
}

function unwrapObjects(node: SchemaAST.AST): SchemaAST.Objects | undefined {
  if (SchemaAST.isObjects(node)) return node
  if (SchemaAST.isDeclaration(node)) {
    for (const t of node.typeParameters) {
      const r = unwrapObjects(t)
      if (r) return r
    }
    return undefined
  }
  if (SchemaAST.isSuspend(node)) {
    const t = node.thunk()
    return SchemaAST.isAST(t) ? unwrapObjects(t) : undefined
  }
  return undefined
}

function literalOf(type: SchemaAST.AST): unknown {
  if (SchemaAST.isLiteral(type)) return type.literal
  if (SchemaAST.isUnion(type)) return type.types.map(literalOf).find((v) => typeof v === "string")
  return undefined
}

function pickArm(types: readonly SchemaAST.AST[], value: unknown): SchemaAST.AST | undefined {
  if (isRecord(value)) {
    for (const key of ["type", "_tag"]) {
      if (typeof value[key] !== "string") continue
      const target = value[key]
      const match = types.find((arm) => {
        const obj = unwrapObjects(arm)
        const ps = obj?.propertySignatures.find((p: PropertySig) => String(p.name) === key)
        return ps ? literalOf(ps.type) === target : false
      })
      if (match) return match
    }
  }
  return types.find((t) => !SchemaAST.isUndefined(t) && !SchemaAST.isNull(t))
}

function validLeafValues(node: SchemaAST.AST, pool: readonly unknown[]): unknown[] {
  const decode = Schema.decodeUnknownOption(Schema.make<Schema.Decoder<unknown>>(node))
  const valid = pool.filter((v) => Option.isSome(decode(v)))
  return valid.length > 0 ? valid.slice(0, 3) : [pool.at(0)]
}

function wireSamples(node: SchemaAST.AST, depth = 0): unknown[] {
  if (depth > 14) return [{}]
  switch (node._tag) {
    case "String":
      return validLeafValues(node, STRING_POOL)
    case "Number":
      return validLeafValues(node, NUM_POOL)
    case "Boolean":
      return [true]
    case "BigInt":
      return ["1"]
    case "Literal":
      return [node.literal]
    case "Null":
      return [null]
    case "Undefined":
    case "Void":
      return [undefined, null]
    case "Unknown":
    case "Any":
      return [{}]
    case "Arrays": {
      const el = arrayElementType(node)
      const candidates: unknown[][] = [[]]
      if (el) {
        const vs = wireSamples(el, depth + 1).slice(0, 48)
        for (const v of vs) candidates.push([v])
        if (vs.length > 0) candidates.push([vs[0], vs[0], vs[0]])
      }
      const decode = Schema.decodeUnknownOption(Schema.make<Schema.Decoder<unknown>>(node))
      const valid = candidates.filter((c) => Option.isSome(decode(c)))
      return valid.length > 0 ? valid : [[]]
    }
    case "Objects": {
      const fields = node.propertySignatures.map((ps) => ({ name: String(ps.name), vs: wireSamples(ps.type, depth + 1) }))
      const maxLen = Math.min(64, Math.max(1, ...fields.map((f) => f.vs.length)))
      return Array.from({ length: maxLen }, (_, i) =>
        Object.fromEntries(
          fields.flatMap((f) => {
            const v = f.vs[Math.min(i, f.vs.length - 1)]
            return v === undefined ? [] : [[f.name, v] as const]
          }),
        ),
      )
    }
    case "Union": {
      const arms = node.types.filter((t) => !SchemaAST.isUndefined(t) && !SchemaAST.isVoid(t))
      if (arms.length === 0) return [undefined]
      const perArm = arms.map((arm) => wireSamples(arm, depth + 1).slice(0, 4))
      const maxPer = Math.max(1, ...perArm.map((a) => a.length))
      return Array.from({ length: maxPer }).flatMap((_, i) => perArm.flatMap((a) => (i < a.length ? [a[i]] : []))).slice(0, 64)
    }
    case "Suspend": {
      const t = node.thunk()
      return SchemaAST.isAST(t) ? wireSamples(t, depth + 1) : [{}]
    }
    case "Declaration": {
      if (node.typeParameters.length > 0) {
        const obj = unwrapObjects(node)
        if (obj) return wireSamples(obj, depth + 1)
      }
      return validLeafValues(node, [1700000000000, 1, 0, "2024-01-01T00:00:00.000Z", "s", null, new Uint8Array()])
    }
    default: {
      const obj = unwrapObjects(node)
      return obj ? wireSamples(obj, depth + 1) : validLeafValues(node, [1, 1700000000000, "s", {}, null])
    }
  }
}

function typeSamples(codec: WireCodec): { tAst: SchemaAST.AST; samples: unknown[] } {
  const tAst = Schema.toType(codec).ast
  const decode = Schema.decodeUnknownOption(codec)
  const samples: unknown[] = []
  for (const w of wireSamples(codec.ast)) {
    if (samples.length >= 256) break
    const decoded = decode(w)
    if (Option.isSome(decoded)) samples.push(decoded.value)
  }
  return { tAst, samples }
}

function copyWithPrototype(value: object): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  Object.setPrototypeOf(out, Reflect.getPrototypeOf(value))
  Object.assign(out, value)
  return out
}

function setUndefinedAtDepth(node: SchemaAST.AST, value: unknown, objDepth: number, targetDepth: number, depth = 0): unknown {
  if (depth > 40 || value === undefined || value === null) return value
  switch (node._tag) {
    case "Objects": {
      if (typeof value !== "object") return value
      const out = copyWithPrototype(value)
      for (const ps of node.propertySignatures) {
        const name = String(ps.name)
        const ft = ps.type
        if (objDepth === targetDepth && isOptionalField(ft) && !isNullableAst(ft)) out[name] = undefined
        else if (name in out) out[name] = setUndefinedAtDepth(ft, out[name], objDepth + 1, targetDepth, depth + 1)
      }
      return out
    }
    case "Arrays": {
      if (!Array.isArray(value)) return value
      const el = arrayElementType(node)
      return el ? value.map((item) => setUndefinedAtDepth(el, item, objDepth, targetDepth, depth + 1)) : value
    }
    case "Union": {
      const arm = pickArm(node.types, value)
      return arm ? setUndefinedAtDepth(arm, value, objDepth, targetDepth, depth + 1) : value
    }
    case "Suspend": {
      const t = node.thunk()
      return SchemaAST.isAST(t) ? setUndefinedAtDepth(t, value, objDepth, targetDepth, depth + 1) : value
    }
    case "Declaration": {
      const objParam = unwrapObjects(node)
      return objParam && typeof value === "object" ? setUndefinedAtDepth(objParam, value, objDepth, targetDepth, depth + 1) : value
    }
    default:
      return value
  }
}

function collectNullLeaks(typeNode: SchemaAST.AST, cand: unknown, enc: unknown, path: string, depth = 0): string[] {
  if (depth > 40 || !isRecord(cand) || !isRecord(enc)) return []
  switch (typeNode._tag) {
    case "Objects":
      return typeNode.propertySignatures.flatMap((ps) => {
        const name = String(ps.name)
        const cOwn = Object.prototype.hasOwnProperty.call(cand, name)
        const eOwn = Object.prototype.hasOwnProperty.call(enc, name)
        if (cOwn && cand[name] === undefined && eOwn && enc[name] === null) {
          return [path ? `${path}.${name}` : name]
        }
        if (name in cand && name in enc) {
          return collectNullLeaks(ps.type, cand[name], enc[name], path ? `${path}.${name}` : name, depth + 1)
        }
        return []
      })
    case "Arrays": {
      if (!Array.isArray(cand) || !Array.isArray(enc)) return []
      const el = arrayElementType(typeNode)
      if (!el) return []
      return Array.from({ length: Math.min(cand.length, enc.length) }).flatMap((_, i) =>
        collectNullLeaks(el, cand[i], enc[i], `${path}[]`, depth + 1),
      )
    }
    case "Union": {
      const arm = pickArm(typeNode.types, cand)
      return arm ? collectNullLeaks(arm, cand, enc, path, depth + 1) : []
    }
    case "Suspend": {
      const t = typeNode.thunk()
      return SchemaAST.isAST(t) ? collectNullLeaks(t, cand, enc, path, depth + 1) : []
    }
    case "Declaration": {
      const objParam = unwrapObjects(typeNode)
      return objParam ? collectNullLeaks(objParam, cand, enc, path, depth + 1) : []
    }
    default:
      return []
  }
}

export type GroupWireCheck = {
  key: string
  checked: number
  labels: string[]
  leaks: string[]
  unsampled: string[]
}

export function checkGroup(group: unknown): GroupWireCheck {
  const rawKey = isObjectLike(group) && "key" in group && typeof group.key === "string" ? group.key : "unknown-group"
  const key = rawKey.split("/").at(-1) ?? rawKey
  const endpoints = isObjectLike(group) && "endpoints" in group ? toUnknownList(group.endpoints) : []
  const leaks = new Set<string>()
  const unsampled = new Set<string>()
  const labels: string[] = []
  for (const rawEp of endpoints) {
    if (!isRecord(rawEp)) continue
    const method = typeof rawEp.method === "string" ? rawEp.method : "?"
    const path = typeof rawEp.path === "string" ? rawEp.path : typeof rawEp.name === "string" ? rawEp.name : "?"
    if (path === "/global/event") continue
    const successCodecs = toUnknownList(rawEp.success).flatMap((item): WireCodec[] => {
      if (isStreamSchema(item)) return []
      const codec = toCodec(item)
      return codec ? [codec] : []
    })
    const targets: [string, WireCodec][] = [
      ...successCodecs.map((s): [string, WireCodec] => ["success", s]),
      ...toCodecList(rawEp.error).map((s): [string, WireCodec] => ["error", s]),
    ]
    for (const [kind, codec] of targets) {
      const label = `${kind} ${method} ${path}`
      labels.push(label)
      const { tAst, samples } = typeSamples(codec)
      if (samples.length === 0) {
        unsampled.add(label)
        continue
      }
      const perCodec = new Set<string>()
      for (let d = 0; d <= 10; d++) {
        for (const base of samples) {
          const cand = setUndefinedAtDepth(tAst, base, 0, d)
          const encoded = Schema.encodeUnknownOption(codec)(cand)
          if (Option.isNone(encoded)) continue
          for (const p of collectNullLeaks(tAst, cand, encoded.value, "")) perCodec.add(p)
        }
      }
      for (const p of perCodec) leaks.add(`${label} :: ${p}`)
    }
  }
  return { key, checked: labels.length, labels, leaks: [...leaks].sort(), unsampled: [...unsampled].sort() }
}

export function checkApi(apiGroups: Record<string, unknown>): GroupWireCheck[] {
  return Object.values(apiGroups).map(checkGroup)
}
