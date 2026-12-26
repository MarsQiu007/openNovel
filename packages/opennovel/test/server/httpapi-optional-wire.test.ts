import { describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { LocationQuery } from "@opennovel-ai/protocol/groups/location"
import { SessionsQuery } from "@opennovel-ai/protocol/groups/session"
import { UpdateTechniqueInput } from "@opennovel-ai/schema/technique"
import { Api } from "@opennovel-ai/server/api"
import { PublicApi } from "@/server/routes/instance/httpapi/public"
import { checkApi, type GroupWireCheck } from "../lib/wire-optional-check"

function registerApiGuard(prefix: string, apiGroups: Record<string, unknown>, mustInclude: string[], minChecked: number) {
  const results: GroupWireCheck[] = checkApi(apiGroups)
  const active = results.filter((r) => r.checked > 0)
  const allLabels = results.flatMap((r) => r.labels)
  const totalChecked = results.reduce((sum, r) => sum + r.checked, 0)
  const totalUnsampled = results.flatMap((r) => r.unsampled)

  describe(`${prefix} 非流式 wire 可选字段省略键守卫`, () => {
    test(`${prefix} 守卫非空转且关键分页端点受检`, () => {
      expect(totalChecked).toBeGreaterThan(minChecked)
      for (const label of mustInclude) expect(allLabels).toContain(label)
    })

    test(`${prefix} 全部受检 codec 采样覆盖率 100%`, () => {
      expect(totalUnsampled).toEqual([])
    })

    for (const r of active) {
      test(`${r.key}: 零 undefined->null 泄漏`, () => {
        expect(r.leaks).toEqual([])
      })
    }
  })
}

registerApiGuard("v2 Api", Api.groups, ["success GET /api/session", "success GET /api/session/:sessionID/message"], 100)
registerApiGuard(
  "legacy PublicApi",
  PublicApi.groups,
  ["success GET /api/session", "success GET /global/config"],
  100,
)

describe("请求入参可选字段 null 解码兼容", () => {
  test("代表性非共享请求 payload/query 传 null 仍按既有行为解码", () => {
    const cases: [string, Schema.Codec<unknown, unknown>, unknown][] = [
      ["LocationQuery.directory", LocationQuery, { directory: null }],
      ["SessionsQuery.limit", SessionsQuery, { limit: null }],
      ["SessionsQuery.archived", SessionsQuery, { archived: null }],
      ["UpdateTechniqueInput.name", UpdateTechniqueInput, { name: null }],
    ]
    for (const [label, schema, input] of cases) {
      const decoded = Schema.decodeUnknownOption(Schema.toCodecJson(schema))(input)
      expect(Option.isSome(decoded), label).toBe(true)
    }
  })
})
