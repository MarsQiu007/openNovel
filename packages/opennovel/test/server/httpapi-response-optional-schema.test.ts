import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ConfigHealth } from "@opennovel-ai/core/config/health"
import { Skill } from "@/skill"
import { Vcs } from "@/project/vcs"
import { InvalidRequestError, TimeoutError, UpstreamError } from "../../src/server/routes/instance/httpapi/errors"
import { FindFileQuery, LegacyContent } from "../../src/server/routes/instance/httpapi/groups/file"
import { ProviderAuthApiError } from "../../src/server/routes/instance/httpapi/groups/provider"
import {
  ToolInsightDiagnosticsResponse,
  ToolInsightStatusResponse,
} from "../../src/server/routes/instance/httpapi/groups/tool-insight"

function jsonOf(schema: Schema.Codec<unknown, unknown>, value: unknown): string {
  return JSON.stringify(Schema.encodeUnknownSync(Schema.toCodecJson(schema))(value))
}

describe("legacy response optional fields JSON codec", () => {
  test("LegacyContent omits undefined optional fields and keeps values, FindFileQuery still accepts null", () => {
    const empty = jsonOf(LegacyContent, {
      type: "text",
      content: "hello",
      diff: undefined,
      patch: undefined,
      encoding: undefined,
      mimeType: undefined,
    })
    expect(JSON.parse(empty)).toEqual({ type: "text", content: "hello" })

    const patchJson = jsonOf(LegacyContent, {
      type: "text",
      content: "hello",
      patch: { oldFileName: "a", newFileName: "b", oldHeader: undefined, newHeader: undefined, index: undefined, hunks: [] },
    })
    expect(JSON.parse(patchJson)).toEqual({
      type: "text",
      content: "hello",
      patch: { oldFileName: "a", newFileName: "b", hunks: [] },
    })

    expect(jsonOf(LegacyContent, { type: "binary", content: "x", encoding: "base64", mimeType: "image/png", diff: "d" })).toContain(
      '"encoding":"base64"',
    )

    const queryDecoded = Schema.decodeUnknownOption(Schema.toCodecJson(FindFileQuery))({ query: "abc", dirs: null })
    expect(queryDecoded._tag).toBe("Some")
  })

  test("ToolInsight responses omit undefined fields while keeping NullOr organizeError null values", () => {
    const statusText = jsonOf(ToolInsightStatusResponse, {
      enabled: true,
      root: undefined,
      model: undefined,
      counts: { pending: 0, organized: 0, failed: 1, pendingEvidence: 0 },
      recentFailure: {
        fingerprint: "fp",
        title: "t",
        failureKind: undefined,
        organizeError: null,
        updatedAt: "2026-01-01",
      },
    })
    const statusParsed = JSON.parse(statusText)
    expect(statusParsed).toEqual({
      enabled: true,
      counts: { pending: 0, organized: 0, failed: 1, pendingEvidence: 0 },
      recentFailure: { fingerprint: "fp", title: "t", organizeError: null, updatedAt: "2026-01-01" },
    })

    const diagText = jsonOf(ToolInsightDiagnosticsResponse, {
      entries: [
        {
          id: "1",
          ts: 1,
          tool: "bash",
          settlement: "error",
          sessionID: undefined,
          turnID: undefined,
          callID: undefined,
          novelID: undefined,
          disposition: undefined,
          errorCategory: undefined,
          errorSignature: undefined,
          occurrenceID: undefined,
          fingerprint: undefined,
          issue: {
            fingerprint: "fp",
            title: "t",
            organizeStatus: "failed",
            classification: "bug",
            failureKind: undefined,
            organizeError: null,
          },
          feedback: undefined,
          sessionMissing: undefined,
          content: { input: undefined, output: undefined, error: undefined },
        },
      ],
      nextCursor: undefined,
      total: 1,
    })
    const diagParsed = JSON.parse(diagText)
    expect(diagParsed).toEqual({
      entries: [
        {
          id: "1",
          ts: 1,
          tool: "bash",
          settlement: "error",
          issue: {
            fingerprint: "fp",
            title: "t",
            organizeStatus: "failed",
            classification: "bug",
            organizeError: null,
          },
          content: {},
        },
      ],
      total: 1,
    })
  })

  test("legacy and provider error classes omit undefined optional fields on wire codec", () => {
    expect(
      JSON.parse(
        jsonOf(InvalidRequestError, new InvalidRequestError({ message: "m", kind: undefined, field: undefined })),
      ),
    ).toEqual({ _tag: "InvalidRequestError", message: "m" })
    expect(
      JSON.parse(jsonOf(UpstreamError, new UpstreamError({ message: "u", service: undefined, status: undefined }))),
    ).toEqual({ _tag: "UpstreamError", message: "u" })
    expect(JSON.parse(jsonOf(UpstreamError, new UpstreamError({ message: "u", service: "api", status: 502 })))).toEqual({
      _tag: "UpstreamError",
      message: "u",
      service: "api",
      status: 502,
    })
    expect(JSON.parse(jsonOf(TimeoutError, new TimeoutError({ message: "t", operation: undefined })))).toEqual({
      _tag: "TimeoutError",
      message: "t",
    })
    expect(
      JSON.parse(
        jsonOf(
          ProviderAuthApiError,
          new ProviderAuthApiError({
            name: "BadRequest",
            data: { providerID: undefined, field: undefined, message: undefined, kind: undefined },
          }),
        ),
      ),
    ).toEqual({ name: "BadRequest", data: {} })
  })

  test("Skill.Info, Vcs.Info, Vcs.FileDiff and ConfigHealth.Issue omit undefined on JSON codec", () => {
    expect(JSON.parse(jsonOf(Skill.Info, { name: "s", description: undefined, location: "/l", content: "c" }))).toEqual({
      name: "s",
      location: "/l",
      content: "c",
    })
    expect(JSON.parse(jsonOf(Skill.Info, { name: "s", description: "d", location: "/l", content: "c" })).description).toBe("d")
    expect(JSON.parse(jsonOf(Vcs.Info, { branch: undefined, default_branch: undefined }))).toEqual({})
    expect(JSON.parse(jsonOf(Vcs.Info, { branch: "main", default_branch: "main" }))).toEqual({
      branch: "main",
      default_branch: "main",
    })
    expect(
      JSON.parse(jsonOf(Vcs.FileDiff, { file: "f", patch: undefined, additions: 1, deletions: 0, status: undefined })),
    ).toEqual({ file: "f", additions: 1, deletions: 0 })

    const issue = new ConfigHealth.Issue({
      id: "i1",
      severity: "warning",
      message: "m",
      file: "f",
      keyPath: undefined,
      fixSummary: undefined,
    })
    expect(JSON.parse(jsonOf(ConfigHealth.Issue, issue))).toEqual({
      id: "i1",
      severity: "warning",
      message: "m",
      file: "f",
    })
  })
})
