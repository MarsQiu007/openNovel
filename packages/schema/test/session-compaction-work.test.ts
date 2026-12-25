import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionID } from "../src/session-id"
import { SessionCompactionWork } from "../src/session-compaction-work"

describe("session compaction work snapshot", () => {
  test("accepts subagent and background entries with optional metadata", () => {
    const decode = Schema.decodeUnknownSync(SessionCompactionWork.Snapshot)
    const decoded = decode({
      subagents: [{ id: SessionID.make("ses_child"), status: "running", agent: "writer", title: "审阅第 1 章" }],
      background: [{ kind: "shell", shellID: "shell_1", command: "npm test" }],
    })

    expect(String(decoded.subagents?.[0]?.id)).toBe("ses_child")
    expect(decoded.background?.[0]?.kind).toBe("shell")
    expect(decode({}).subagents).toBeUndefined()
  })

  test("does not require subagents or background", () => {
    const decode = Schema.decodeUnknownSync(SessionCompactionWork.Snapshot)
    expect(decode({ subagents: [] }).subagents).toEqual([])
    expect(decode({ background: [] }).background).toEqual([])
  })

  test("rejects invalid status or background kind", () => {
    const decode = Schema.decodeUnknownSync(SessionCompactionWork.Snapshot)
    expect(() =>
      decode({ subagents: [{ id: SessionID.make("ses_child"), status: "sleeping" as "running" }] }),
    ).toThrow()
    expect(() => decode({ background: [{ kind: "video", shellID: "x", command: "y" }] })).toThrow()
  })
})
