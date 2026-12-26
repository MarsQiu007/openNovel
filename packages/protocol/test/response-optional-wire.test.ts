import { describe, expect, test } from "bun:test"
import { isDeepStrictEqual } from "node:util"
import { Option, Schema } from "effect"
import { Location } from "@opennovel-ai/schema/location"
import { Project } from "@opennovel-ai/schema/project"
import { Session } from "@opennovel-ai/schema/session"
import { OpenNovelEvent } from "../src/groups/event"
import { IntegrationGroup } from "../src/groups/integration"
import { SessionMessagesResponse } from "../src/groups/message"
import { SessionsCursor, SessionsResponse } from "../src/groups/session"
import {
  ConflictError,
  InvalidRequestError,
  ServiceUnavailableError,
  UnknownError,
} from "../src/errors"
import {
  ChapterNotFoundError,
  NovelImportError,
  NovelNotFoundError,
  NovelValidationError,
  SettingImageNotFoundError,
  SettingImageValidationError,
  WorldMapNotFoundError,
  WorldMapValidationError,
} from "../src/groups/novel"
import { TechniqueNotFoundError, TechniqueValidationError } from "../src/groups/technique"
import { SyncErrorResponse } from "../src/groups/sync"
import { ProjectCopyError } from "../src/groups/project-copy"

type WireCodec = Schema.Codec<unknown, unknown>

function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function toWireCodec(value: unknown): WireCodec {
  if (!Schema.isSchema(value)) throw new Error("expected Effect schema")
  return Schema.make<WireCodec>(value.ast)
}

function endpointSuccessCodec(group: unknown, endpointName: string): WireCodec {
  if (!isObjectLike(group) || !("endpoints" in group) || !isObjectLike(group.endpoints)) {
    throw new Error("invalid group")
  }
  const endpoints = group.endpoints instanceof Map ? [...group.endpoints.values()] : Object.values(group.endpoints)
  for (const ep of endpoints) {
    if (!isObjectLike(ep) || !("name" in ep) || ep.name !== endpointName) continue
    if (!("success" in ep)) throw new Error(`endpoint missing success: ${endpointName}`)
    const first = ep.success instanceof Set ? ep.success.values().next().value : undefined
    return toWireCodec(first)
  }
  throw new Error(`endpoint not found: ${endpointName}`)
}

describe("protocol response optional fields JSON codec", () => {
  test("SessionsResponse and SessionMessagesResponse encode empty cursors as empty object without null", () => {
    const emptyCursor = { previous: undefined, next: undefined }
    expect(Schema.encodeUnknownSync(Schema.toCodecJson(SessionsResponse))({ data: [], cursor: emptyCursor })).toEqual({
      data: [],
      cursor: {},
    })
    expect(
      Schema.encodeUnknownSync(Schema.toCodecJson(SessionMessagesResponse))({ data: [], cursor: emptyCursor }),
    ).toEqual({ data: [], cursor: {} })

    const cursorStr = SessionsCursor.make({
      workspace: undefined,
      search: "protocol",
      order: "desc" as const,
      anchor: { id: Session.ID.make("ses_test"), time: 1, direction: "next" as const },
    })
    const withValues = Schema.encodeUnknownSync(Schema.toCodecJson(SessionsResponse))({
      data: [],
      cursor: { previous: cursorStr, next: cursorStr },
    })
    expect(isDeepStrictEqual(withValues, { data: [], cursor: { previous: cursorStr, next: cursorStr } })).toBe(true)
  })

  test("integration.get endpoint wire codec omits data when undefined", () => {
    const codec = endpointSuccessCodec(IntegrationGroup, "integration.get")
    const location = Schema.decodeUnknownSync(Location.Info)({
      directory: "/tmp/proj",
      project: { id: Project.ID.make("prj_test"), directory: "/tmp/proj" },
    })
    const withoutData = Schema.encodeUnknownOption(codec)({ location, data: undefined })
    expect(Option.isSome(withoutData)).toBe(true)
    if (Option.isNone(withoutData)) throw new Error("expected encode success")
    expect(isRecord(withoutData.value) && !("data" in withoutData.value)).toBe(true)
    expect(JSON.stringify(withoutData.value)).not.toContain("null")

    const decodedMissing = Schema.decodeUnknownOption(codec)({
      location: {
        directory: "/tmp/proj",
        project: { id: Project.ID.make("prj_test"), directory: "/tmp/proj" },
      },
    })
    expect(Option.isSome(decodedMissing)).toBe(true)
  })

  test("OpenNovelEvent omits undefined metadata/durable/location on plain and JSON codec encode", () => {
    const base = Schema.decodeUnknownSync(OpenNovelEvent)({
      id: "evt_01j00000000000000000000000",
      type: "server.connected",
      data: {},
    })
    const input = { ...base, metadata: undefined, durable: undefined, location: undefined }
    const plain = Schema.encodeUnknownSync(OpenNovelEvent)(input)
    const json = Schema.encodeUnknownSync(Schema.toCodecJson(OpenNovelEvent))(input)
    for (const out of [plain, json]) {
      expect(JSON.stringify(out)).not.toContain("metadata")
      expect(JSON.stringify(out)).not.toContain("durable")
      expect(JSON.stringify(out)).not.toContain("location")
      expect(JSON.stringify(out)).not.toContain("null")
    }
  })

  test("all protocol error classes omit undefined optional fields and preserve required fields", () => {
    const cases: [string, unknown, unknown, unknown][] = [
      ["InvalidRequestError", InvalidRequestError, new InvalidRequestError({ message: "m", kind: undefined, field: undefined }), { _tag: "InvalidRequestError", message: "m" }],
      ["ConflictError", ConflictError, new ConflictError({ message: "m", resource: undefined }), { _tag: "ConflictError", message: "m" }],
      ["ServiceUnavailableError", ServiceUnavailableError, new ServiceUnavailableError({ message: "m", service: undefined }), { _tag: "ServiceUnavailableError", message: "m" }],
      ["UnknownError", UnknownError, new UnknownError({ message: "m", ref: undefined }), { _tag: "UnknownError", message: "m" }],
      [
        "NovelNotFoundError",
        NovelNotFoundError,
        new NovelNotFoundError({ name: "NovelNotFoundError", data: { message: "m", novelId: undefined } }),
        { name: "NovelNotFoundError", data: { message: "m" } },
      ],
      [
        "ChapterNotFoundError",
        ChapterNotFoundError,
        new ChapterNotFoundError({ name: "ChapterNotFoundError", data: { message: "m", novelId: undefined, chapterId: undefined } }),
        { name: "ChapterNotFoundError", data: { message: "m" } },
      ],
      [
        "NovelValidationError",
        NovelValidationError,
        new NovelValidationError({ name: "NovelValidationError", data: { message: "m", field: undefined } }),
        { name: "NovelValidationError", data: { message: "m" } },
      ],
      [
        "WorldMapNotFoundError",
        WorldMapNotFoundError,
        new WorldMapNotFoundError({ name: "WorldMapNotFoundError", data: { message: "m", mapId: undefined } }),
        { name: "WorldMapNotFoundError", data: { message: "m" } },
      ],
      [
        "WorldMapValidationError",
        WorldMapValidationError,
        new WorldMapValidationError({ name: "WorldMapValidationError", data: { message: "m", field: undefined } }),
        { name: "WorldMapValidationError", data: { message: "m" } },
      ],
      [
        "SettingImageNotFoundError",
        SettingImageNotFoundError,
        new SettingImageNotFoundError({ name: "SettingImageNotFoundError", data: { message: "m", imageId: undefined } }),
        { name: "SettingImageNotFoundError", data: { message: "m" } },
      ],
      [
        "SettingImageValidationError",
        SettingImageValidationError,
        new SettingImageValidationError({ name: "SettingImageValidationError", data: { message: "m", code: undefined } }),
        { name: "SettingImageValidationError", data: { message: "m" } },
      ],
      [
        "NovelImportError",
        NovelImportError,
        new NovelImportError({ name: "NovelImportError", data: { message: "m", reason: undefined } }),
        { name: "NovelImportError", data: { message: "m" } },
      ],
      [
        "TechniqueNotFoundError",
        TechniqueNotFoundError,
        new TechniqueNotFoundError({ name: "TechniqueNotFoundError", data: { message: "m", techniqueId: undefined } }),
        { name: "TechniqueNotFoundError", data: { message: "m" } },
      ],
      [
        "TechniqueValidationError",
        TechniqueValidationError,
        new TechniqueValidationError({ name: "TechniqueValidationError", data: { message: "m", techniqueId: undefined } }),
        { name: "TechniqueValidationError", data: { message: "m" } },
      ],
      [
        "SyncErrorResponse",
        SyncErrorResponse,
        new SyncErrorResponse({ name: "SyncErrorResponse", data: { message: "m", code: undefined } }),
        { name: "SyncErrorResponse", data: { message: "m" } },
      ],
      [
        "ProjectCopyError",
        ProjectCopyError,
        new ProjectCopyError({ name: "ProjectCopyError", data: { message: "m", forceRequired: undefined } }),
        { name: "ProjectCopyError", data: { message: "m" } },
      ],
    ]

    for (const [label, schema, instance, expected] of cases) {
      const jsonCodec = Schema.toCodecJson(toWireCodec(schema))
      const encoded = Schema.encodeUnknownOption(jsonCodec)(instance)
      expect(Option.isSome(encoded), label).toBe(true)
      if (Option.isSome(encoded)) {
        expect(isDeepStrictEqual(encoded.value, expected), label).toBe(true)
      }
    }
  })
})
