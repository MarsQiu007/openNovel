import { describe, expect, test } from "bun:test"
import { DateTime, Effect } from "effect"
import { AgentV2 } from "@opennovel-ai/core/agent"
import { BackgroundJob } from "@opennovel-ai/core/background-job"
import { SessionPurpose } from "@opennovel-ai/core/plugin/session-purpose"
import { ProjectV2 } from "@opennovel-ai/core/project"
import { AbsolutePath } from "@opennovel-ai/core/schema"
import { SessionSchema } from "@opennovel-ai/core/session/schema"
import { collect } from "@opennovel-ai/core/session/compaction-live-work"
import { render, WORK_NOTE } from "@opennovel-ai/core/session/compaction-live-work-format"

const parentID = SessionSchema.ID.make("ses_parent")

const session = (
  id: string,
  updated: number,
  options: { readonly title?: string; readonly archived?: boolean; readonly agent?: boolean } = {},
) =>
  SessionSchema.Info.make({
    id: SessionSchema.ID.make(id),
    parentID,
    projectID: ProjectV2.ID.global,
    ...(options.agent === false ? {} : { agent: AgentV2.ID.make("writer") }),
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: {
      created: DateTime.makeUnsafe(0),
      updated: DateTime.makeUnsafe(updated),
      ...(options.archived === true ? { archived: DateTime.makeUnsafe(updated) } : {}),
    },
    title: options.title ?? "",
    location: { directory: AbsolutePath.make("/project") },
  })

const subagent = (child: string, parent = "ses_parent"): BackgroundJob.Recovery => ({
  kind: "subagent",
  parentSessionID: SessionSchema.ID.make(parent),
  childSessionID: SessionSchema.ID.make(child),
  agent: "writer",
  description: "test",
})

const shell = (sessionID: string, command = "npm test", shellID = "shell_1"): BackgroundJob.Recovery => ({
  kind: "shell",
  sessionID: SessionSchema.ID.make(sessionID),
  shellID,
  command,
})

const deps = (children: SessionSchema.Info[], recoveries: BackgroundJob.Recovery[] = [], active: string[] = []) => ({
  store: { list: () => Effect.succeed(children) },
  backgroundJobs: { runningBackground: Effect.succeed(recoveries) },
  execution: { active: Effect.succeed(new Set(active.map((id) => SessionSchema.ID.make(id)))) },
})

describe("compaction live work collection", () => {
  test("lists running subagents first with nested and shell work recognized", async () => {
    const children = [
      session("ses_active", 10, { title: "直接执行" }),
      session("ses_direct_job", 20, { title: "后台子代理" }),
      session("ses_nested", 30, { title: "嵌套子代理" }),
      session("ses_shell", 40, { title: "shell owner" }),
      session("ses_idle_new", 50, { title: "空闲新" }),
      session("ses_idle_old", 5, { title: "空闲旧" }),
      session("ses_archived", 100, { title: "归档", archived: true }),
    ]
    const snapshot = await Effect.runPromise(
      collect(
        deps(
          children,
          [subagent("ses_direct_job"), subagent("ses_grandchild", "ses_nested"), shell("ses_shell")],
          ["ses_active"],
        ),
        parentID,
      ),
    )
    const subagents = snapshot.subagents ?? []
    expect(subagents.map((entry) => String(entry.id))).toEqual([
      "ses_shell",
      "ses_nested",
      "ses_direct_job",
      "ses_active",
      "ses_idle_new",
      "ses_idle_old",
    ])
    expect(subagents.find((entry) => String(entry.id) === "ses_active")?.status).toBe("running")
    expect(subagents.find((entry) => String(entry.id) === "ses_nested")?.status).toBe("running")
    expect(subagents.some((entry) => String(entry.id) === "ses_archived")).toBe(false)
  })

  test("limits total and idle subagents", async () => {
    const children = Array.from({ length: 25 }, (_, index) => session(`ses_${index}`, index))
    const idleOnly = await Effect.runPromise(collect(deps(children), parentID))
    expect(idleOnly.subagents).toHaveLength(10)
    expect(idleOnly.subagents?.map((entry) => String(entry.id))).toEqual(
      Array.from({ length: 10 }, (_, index) => `ses_${24 - index}`),
    )
    const snapshot = await Effect.runPromise(
      collect(
        deps(
          children,
          [],
          children.slice(0, 15).map((child) => String(child.id)),
        ),
        parentID,
      ),
    )
    expect(snapshot.subagents).toHaveLength(20)
    const idle = (snapshot.subagents ?? []).filter((entry) => entry.status === "idle")
    expect(idle).toHaveLength(5)
    expect(idle.map((entry) => String(entry.id))).toEqual(Array.from({ length: 5 }, (_, index) => `ses_${24 - index}`))
  })

  test("lists only this session's non-subagent background shells, bounded and truncated", async () => {
    const command = `npm test\n${"x".repeat(300)}`
    const snapshot = await Effect.runPromise(
      collect(
        deps(
          [session("ses_child", 1)],
          [
            shell("ses_parent", command, "shell_parent"),
            shell("ses_child", "child command", "shell_child"),
            subagent("ses_child"),
          ],
        ),
        parentID,
      ),
    )
    expect(snapshot.background).toEqual([
      { kind: "shell", shellID: "shell_parent", command: expect.stringContaining("npm test") },
    ])
    expect(snapshot.background?.[0]?.command.length).toBeLessThanOrEqual(200)
    expect(snapshot.background?.[0]?.command.endsWith("…")).toBe(true)
    expect(snapshot.background?.[0]?.command).not.toContain("\n")
  })

  test("excludes internal purpose child sessions even while running", async () => {
    const internal = session(SessionSchema.ID.create(), 30, { title: "内部归因整理" })
    const normal = session(SessionSchema.ID.create(), 20, { title: "写作子代理" })
    SessionPurpose.register(internal.id, "tool-insight")

    const snapshot = await Effect.runPromise(
      collect(deps([internal, normal], [], [String(internal.id), String(normal.id)]), parentID),
    )
    expect(snapshot.subagents?.map((entry) => String(entry.id))).toEqual([String(normal.id)])

    const onlyInternal = await Effect.runPromise(collect(deps([internal], [], [String(internal.id)]), parentID))
    expect(onlyInternal).toEqual({})
  })

  test("truncates titles and omits empty lists", async () => {
    const longTitle = `标题\n${"字".repeat(300)}`
    const snapshot = await Effect.runPromise(collect(deps([session("ses_child", 1, { title: longTitle })]), parentID))
    expect(snapshot.subagents?.[0]?.title?.length).toBeLessThanOrEqual(120)
    expect(snapshot.subagents?.[0]?.title?.endsWith("…")).toBe(true)
    expect(snapshot.background).toBeUndefined()
    expect(await Effect.runPromise(collect(deps([]), parentID))).toEqual({})
  })

  test("renders the snapshot with the fixed note and optional fields", () => {
    const text = render({
      subagents: [
        { id: SessionSchema.ID.make("ses_child"), agent: "writer", title: "标题", status: "running" },
        { id: SessionSchema.ID.make("ses_child2"), status: "idle" },
      ],
      background: [{ kind: "shell", shellID: "shell_1", command: "npm test" }],
    })
    expect(text).toContain(WORK_NOTE)
    expect(text).toContain("<subagents>")
    expect(text).toContain("- ses_child (writer, running): 标题")
    expect(text).toContain("- ses_child2 (idle)")
    expect(text).toContain("- shell (shell_1): npm test")
    expect(text).toContain("<background-work>")
    expect(render(undefined)).toBe("")
    expect(render({ subagents: [{ id: "bad" }] })).toBe("")
  })
})
