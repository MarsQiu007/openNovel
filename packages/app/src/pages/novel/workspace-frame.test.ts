import { describe, expect, test } from "bun:test"
import type { NovelSessionOption } from "@/context/novel-queries"
import { settleWorkspaceSessionMemory } from "./workspace-session-memory"

const tree = (...ids: string[]): NovelSessionOption[] =>
  ids.map((sessionID) => ({ sessionID, title: sessionID, updatedAt: 1, children: [] }))

describe("workspace frame session memory", () => {
  test("完整树确认当前会话归档后清除旧记忆", () => {
    expect(
      settleWorkspaceSessionMemory({
        rememberedSessionID: "archived",
        currentSessionID: "archived",
        sessions: tree("main"),
        fetching: false,
      }),
    ).toBeUndefined()
  })

  test("archived:null 后当前路由重新入树时恢复按书记忆", () => {
    expect(
      settleWorkspaceSessionMemory({
        rememberedSessionID: undefined,
        currentSessionID: "resumed",
        sessions: tree("main", "resumed"),
        fetching: false,
      }),
    ).toBe("resumed")
  })

  test("刷新未完成时不提前改写记忆", () => {
    expect(
      settleWorkspaceSessionMemory({
        rememberedSessionID: "remembered",
        currentSessionID: "resumed",
        sessions: tree("resumed"),
        fetching: true,
      }),
    ).toBe("remembered")
  })
})
