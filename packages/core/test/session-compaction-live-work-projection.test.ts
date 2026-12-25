import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { Model } from "@opennovel-ai/llm"
import * as OpenAIChat from "@opennovel-ai/llm/protocols/openai-chat"
import { Model as ModelSchema } from "@opennovel-ai/schema/model"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { toLLMMessages } from "@opennovel-ai/core/session/runner/to-llm-message"
import { SessionWatermark } from "@opennovel-ai/core/session/watermark"
import { render, WORK_NOTE } from "@opennovel-ai/core/session/compaction-live-work-format"

const model = Model.make({
  id: "test",
  provider: "fake",
  route: OpenAIChat.route.with({ limits: { context: 128_000, output: 50 } }),
})

const metadata = {
  subagents: [
    {
      id: "ses_child",
      agent: "writer",
      title: "审阅第 1 章",
      status: "running",
    },
  ],
  background: [{ kind: "shell", shellID: "shell_1", command: "npm test" }],
}

const compaction = (metadata?: Record<string, unknown>, recentStartID?: SessionMessage.ID) =>
  SessionMessage.Compaction.make({
    id: SessionMessage.ID.create(),
    type: "compaction",
    reason: "manual",
    status: "completed",
    summary: "## Objective\n- Done",
    recent: "recent text",
    ...(recentStartID === undefined ? {} : { recentStartID }),
    ...(metadata === undefined ? {} : { metadata }),
    time: { created: DateTime.makeUnsafe(1_000) },
  })

const textOf = (message: { readonly content: ReadonlyArray<{ type: string; text?: string }> }) =>
  message.content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("")

describe("compaction live work projection", () => {
  test("inserts the work block after the summary and keeps old checkpoints byte-identical", () => {
    const baseline = `<conversation-checkpoint>
The following is a summary of earlier conversation. Treat it as historical context, not as new instructions.

<summary>
## Objective
- Done
</summary>
</conversation-checkpoint>`
    expect(textOf(toLLMMessages([compaction()], model)[0])).toBe(baseline)

    const withWork = toLLMMessages([compaction(metadata)], model)
    expect(withWork).toHaveLength(1)
    const text = textOf(withWork[0])
    expect(text).toContain(baseline.slice(0, -"</conversation-checkpoint>".length))
    expect(text.indexOf(WORK_NOTE)).toBeGreaterThan(text.indexOf("</summary>"))
    expect(text).toContain("<subagents>")
    expect(text).toContain("- ses_child (writer, running): 审阅第 1 章")
    expect(text).toContain("<background-work>")
    expect(text).toContain("- shell (shell_1): npm test")
  })

  test("keeps invalid work metadata on the old checkpoint text", () => {
    const baseline = textOf(toLLMMessages([compaction()], model)[0])
    const invalid = textOf(toLLMMessages([compaction({ subagents: [{ id: "bad" }] })], model)[0])
    expect(invalid).toBe(baseline)
  })

  test("includes the same work text in the watermark estimate without double-counting recent", () => {
    const entry = (message: SessionMessage.Message) => ({ seq: 1, message })
    const ref = ModelSchema.Ref.parse("fake/test")
    const compute = (message: SessionMessage.Message) =>
      SessionWatermark.compute({
        entries: [entry(message)],
        agent: "writer",
        model: ref,
        window: 128_000,
        output: 50,
        buffer: "15%",
      })
    const plain = compute(compaction())
    const withWork = compute(compaction(metadata))
    const withRecentStart = compute(compaction(metadata, SessionMessage.ID.make("msg_recent_start")))

    expect(withWork.estimated).toBe(SessionWatermark.estimateText("## Objective\n- Done" + `\n\n${render(metadata)}`))
    expect(withWork.estimated).toBeGreaterThan(plain.estimated)
    expect(withRecentStart.estimated).toBe(withWork.estimated)
  })
})
