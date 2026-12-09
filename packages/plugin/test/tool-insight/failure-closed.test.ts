import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { toolInsightIssuePath, toolInsightPaths } from "@opennovel-ai/novel-store"
import { appendEvidenceUnderLock } from "../../src/tool-insight/evidence-store.js"
import type { ToolInsightEvidence } from "../../src/tool-insight/evidence.js"
import { issueFingerprint, parseIssueDoc } from "../../src/tool-insight/issue-doc.js"
import {
  ingestEvidenceIssue,
  listPendingFingerprints,
  organizeUnderLock,
  requestReorganize,
} from "../../src/tool-insight/issue-store.js"
import { createToolInsightOrganizer } from "../../src/tool-insight/organizer.js"
import { toolInsightProjectSlug } from "../../src/tool-insight/settings.js"
import type { PluginContext } from "../../src/v2/effect/context.js"
import type {
  BackgroundSessionHandle,
  BackgroundSessionInput,
  BackgroundSessionResult,
  SessionDomain,
} from "../../src/v2/effect/session.js"

const locks = new Map<string, Promise<unknown>>()
const file = {
  withLock: (input: { key: string }, callback: () => Promise<unknown>) => {
    const chain = locks.get(input.key) ?? Promise.resolve()
    const run = chain.then(callback, callback)
    locks.set(
      input.key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    )
    return run
  },
}
const sleep = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const issue = { tool: "update_chapter", scenario: "tool_failure", errorCategory: "NotFoundError" }
const fingerprint = issueFingerprint(issue)
const output = { hypotheses: "新假设", suggestions: "新建议", acceptance: "新标准" }
const success = () => ({ status: "success", sections: output }) as const
const failure = (message: string) => ({ status: "failure", message }) as const

type State = ReturnType<typeof fixture>
function fixture(name: string) {
  const configDir = mkdtempSync(join(tmpdir(), `tool-insight-closed-${name}-cfg-`))
  const logRoot = mkdtempSync(join(tmpdir(), `tool-insight-closed-${name}-log-`))
  const projectDir = mkdtempSync(join(tmpdir(), `tool-insight-closed-${name}-project-`))
  writeFileSync(
    join(configDir, "opennovel.json"),
    JSON.stringify({ toolInsight: { enabled: true, directory: logRoot } }),
  )
  const paths = toolInsightPaths(join(logRoot, toolInsightProjectSlug(projectDir)))
  return { configDir, logRoot, projectDir, paths }
}
function cleanup(input: State) {
  for (const dir of [input.configDir, input.logRoot, input.projectDir]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {}
  }
}
function evidence(id: string): ToolInsightEvidence {
  return {
    id,
    ts: Date.now(),
    kind: "tool_failed",
    projectID: "project",
    sessionID: "ses_user",
    trigger: "auto",
    occurrenceID: `occurrence_${id}`,
    fields: { fingerprint, issue },
  }
}
async function seed(paths: State["paths"], id = "ev_1") {
  const record = evidence(id)
  await appendEvidenceUnderLock(file, paths, [record])
  const ingested = await ingestEvidenceIssue(file, paths, {
    fingerprint,
    evidenceID: id,
    occurrenceID: record.occurrenceID!,
    evidenceKind: record.kind,
    occurredAt: record.ts,
    facts: issue,
  })
  expect(ingested.documented).toBe(true)
}
function readDoc(paths: State["paths"]) {
  const parsed = parseIssueDoc(readFileSync(toolInsightIssuePath(paths, fingerprint), "utf-8"))
  if (parsed.error) throw new Error("expected parseable issue doc")
  return parsed
}
function fakeSession() {
  const inputs: BackgroundSessionInput[] = []
  const pending: Array<(result: BackgroundSessionResult) => void> = []
  const session: Pick<SessionDomain, "startBackground"> = {
    startBackground: async (input) => {
      inputs.push(input)
      const done = new Promise<BackgroundSessionResult>((resolve) => pending.push(resolve))
      const handle: BackgroundSessionHandle = { id: `ses_bg_${inputs.length}`, done, cancel: async () => {} }
      return handle
    },
  }
  return { inputs, session, resolve: (result: BackgroundSessionResult) => pending.shift()?.(result) }
}
const ctx = (configDir: string) =>
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- 测试只消费文件锁与配置目录
  ({ file, paths: { config: configDir }, event: {} }) as unknown as PluginContext
function organizer(state: State, session: ReturnType<typeof fakeSession>) {
  return createToolInsightOrganizer({
    ctx: ctx(state.configDir),
    projectDirectory: state.projectDir,
    session: session.session,
  })
}

describe("整理失败关闭与代次隔离", () => {
  test("锁内失败收尾保留 pending，failed 守卫与启动枚举都不再调用模型", async () => {
    const state = fixture("guard")
    try {
      await seed(state.paths)
      expect(await organizeUnderLock(file, state.paths, { fingerprint }, async () => failure("原始失败原因"))).toEqual({
        applied: false,
        reason: "failure-recorded",
      })
      expect(readDoc(state.paths).meta).toMatchObject({
        organize_status: "failed",
        organize_error: "原始失败原因",
        pending_evidence_ids: ["ev_1"],
        organize_revision: 0,
      })
      expect(listPendingFingerprints(state.paths)).toEqual([])
      let calls = 0
      const guarded = await organizeUnderLock(file, state.paths, { fingerprint }, async () => {
        calls++
        return success()
      })
      expect(guarded).toEqual({ applied: false, reason: "failed-closed" })
      expect(calls).toBe(0)
      expect(readDoc(state.paths).meta.organize_error).toBe("原始失败原因")
    } finally {
      cleanup(state)
    }
  })

  test("显式解锁只推进 document 锁内的 revision，旧成功返回 superseded", async () => {
    const state = fixture("old-success")
    try {
      await seed(state.paths)
      const attempted = await organizeUnderLock(file, state.paths, { fingerprint }, async () => {
        expect(await requestReorganize(file, state.paths, { fingerprint })).toEqual({ queued: true })
        expect(readDoc(state.paths).meta).toMatchObject({
          organize_revision: 1,
          organize_status: "pending",
          pending_evidence_ids: ["ev_1"],
        })
        return success()
      })
      expect(attempted).toEqual({ applied: false, reason: "superseded" })
      const current = readDoc(state.paths)
      expect(current.meta).toMatchObject({
        organize_revision: 1,
        organize_status: "pending",
        pending_evidence_ids: ["ev_1"],
        organized_evidence_ids: [],
      })
      expect(current.sections["原因假设"]).not.toBe(output.hypotheses)
    } finally {
      cleanup(state)
    }
  })

  test("旧失败晚到也不得覆盖新解锁的现场", async () => {
    const state = fixture("old-failure")
    try {
      await seed(state.paths)
      const attempted = await organizeUnderLock(file, state.paths, { fingerprint }, async () => {
        await requestReorganize(file, state.paths, { fingerprint })
        return failure("旧尝试失败")
      })
      expect(attempted).toEqual({ applied: false, reason: "superseded" })
      expect(readDoc(state.paths).meta).toMatchObject({
        organize_revision: 1,
        organize_status: "pending",
        organize_error: null,
        pending_evidence_ids: ["ev_1"],
      })
    } finally {
      cleanup(state)
    }
  })

  test("失败后 recoverOnce、新证据及另一个实例恢复均不新增发车", async () => {
    const state = fixture("recover")
    try {
      await seed(state.paths)
      const fake = fakeSession()
      const first = organizer(state, fake)
      first.enqueue(fingerprint, "ses_user")
      await sleep()
      fake.resolve({ status: "failure", reason: "持续失败" })
      await sleep(60)
      expect(fake.inputs).toHaveLength(1)
      expect(readDoc(state.paths).meta.organize_status).toBe("failed")
      await first.recoverOnce()
      first.enqueue(fingerprint, "ses_user")
      await seed(state.paths, "ev_2")
      first.enqueue(fingerprint, "ses_user")
      await organizer(state, fake).recoverOnce()
      await sleep(60)
      expect(fake.inputs).toHaveLength(1)
      expect(readDoc(state.paths).meta).toMatchObject({
        organize_status: "failed",
        organize_error: "持续失败",
        pending_evidence_ids: ["ev_1", "ev_2"],
      })
    } finally {
      cleanup(state)
    }
  })

  test("新证据与旧失败收尾竞争后，排队尝试被 failed-closed 阻断", async () => {
    const state = fixture("failure-race")
    try {
      await seed(state.paths)
      const fake = fakeSession()
      const running = organizer(state, fake)
      running.enqueue(fingerprint, "ses_user")
      await sleep()
      await seed(state.paths, "ev_2")
      running.enqueue(fingerprint, "ses_user")
      fake.resolve({ status: "failure", reason: "旧尝试最终失败" })
      await sleep(80)
      expect(fake.inputs).toHaveLength(1)
      expect(readDoc(state.paths).meta).toMatchObject({
        organize_status: "failed",
        organize_error: "旧尝试最终失败",
        pending_evidence_ids: ["ev_1", "ev_2"],
      })
    } finally {
      cleanup(state)
    }
  })

  test("两个整理实例竞争同一 pending 只发车一次", async () => {
    const state = fixture("two-instances")
    try {
      await seed(state.paths)
      const first = fakeSession()
      const second = fakeSession()
      organizer(state, first).enqueue(fingerprint, "ses_user")
      organizer(state, second).enqueue(fingerprint, "ses_user")
      await sleep()
      expect(first.inputs.length + second.inputs.length).toBe(1)
      const active = first.inputs.length === 1 ? first : second
      active.resolve({ status: "success", text: JSON.stringify(output) })
      await sleep(80)
      expect(first.inputs.length + second.inputs.length).toBe(1)
      expect(readDoc(state.paths).meta.organize_status).toBe("organized")
    } finally {
      cleanup(state)
    }
  })

  test("旧尝试仍等待父会话时，显式复位无需等待 organize 锁", async () => {
    const state = fixture("waiting-parent")
    try {
      await seed(state.paths)
      const fake = fakeSession()
      organizer(state, fake).enqueue(fingerprint, "ses_user")
      await sleep()
      await requestReorganize(file, state.paths, { fingerprint })
      expect(readDoc(state.paths).meta).toMatchObject({ organize_revision: 1, organize_status: "pending" })
      fake.resolve({ status: "failure", reason: "父会话等待后的旧失败" })
      await sleep(60)
      expect(readDoc(state.paths).meta).toMatchObject({
        organize_revision: 1,
        organize_status: "pending",
        organize_error: null,
      })
    } finally {
      cleanup(state)
    }
  })

  test("document 锁不可用时保持未终态 pending，不伪造失败关闭", async () => {
    const state = fixture("inner-lock")
    try {
      await seed(state.paths)
      const before = readFileSync(toolInsightIssuePath(state.paths, fingerprint), "utf-8")
      const failDocument = {
        withLock: (input: { key: string }, callback: () => Promise<unknown>) =>
          input.key.endsWith(":document")
            ? Promise.reject(new Error("lock unavailable"))
            : file.withLock(input, callback),
      }
      const result = await organizeUnderLock(failDocument, state.paths, { fingerprint }, async () => success())
      expect(result).toEqual({ applied: false, reason: "lock-failed" })
      expect(readFileSync(toolInsightIssuePath(state.paths, fingerprint), "utf-8")).toBe(before)
    } finally {
      cleanup(state)
    }
  })
})
