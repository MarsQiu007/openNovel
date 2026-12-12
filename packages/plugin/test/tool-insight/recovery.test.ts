/**
 * 失败归因恢复测试（tool-insight-trustworthy-loop 任务 2.1–2.4）：
 * 预检失败分类、有限退避、一次确认恢复批次（保留已 organized 证据）、串行逐项结算。
 */
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "bun:test"
import { toolInsightIssuePath, toolInsightPaths } from "@opennovel-ai/novel-store"
import { appendEvidenceUnderLock } from "../../src/tool-insight/evidence-store.js"
import type { ToolInsightEvidence } from "../../src/tool-insight/evidence.js"
import { issueFingerprint, parseIssueDoc } from "../../src/tool-insight/issue-doc.js"
import { ingestEvidenceIssue, organizeUnderLock } from "../../src/tool-insight/issue-store.js"
import { createToolInsightOrganizer } from "../../src/tool-insight/organizer.js"
import { previewFailedRecovery } from "../../src/tool-insight/recovery.js"
import { createToolInsightTool } from "../../src/tool-insight/tool.js"
import type { ToolContext } from "../../src/v2/effect/tool.js"
import { toolInsightProjectSlug } from "../../src/tool-insight/settings.js"
import type { PluginContext } from "../../src/v2/effect/context.js"
import type { BackgroundSessionInput, BackgroundSessionResult, SessionDomain } from "../../src/v2/effect/session.js"

const locks = new Map<string, Promise<unknown>>()
const file = {
  withLock: (input: { key: string }, callback: () => Promise<unknown>) => {
    const chain = locks.get(input.key) ?? Promise.resolve()
    const run = chain.then(callback, callback)
    locks.set(input.key, run.then(() => undefined, () => undefined))
    return run
  },
}
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 })
})

const facts = { tool: "import_split_extract", scenario: "tool_failure", errorCategory: "content_rejected" }
const fingerprint = issueFingerprint(facts)
const validOutput = JSON.stringify({ hypotheses: "假设", suggestions: "建议", acceptance: "验收" })

function setup(name: string) {
  const configDir = mkdtempSync(join(tmpdir(), `ti-rec-${name}-cfg-`))
  const logRoot = mkdtempSync(join(tmpdir(), `ti-rec-${name}-log-`))
  const projectDir = mkdtempSync(join(tmpdir(), `ti-rec-${name}-proj-`))
  dirs.push(configDir, logRoot, projectDir)
  writeFileSync(join(configDir, "opennovel.json"), JSON.stringify({ toolInsight: { enabled: true, directory: logRoot } }))
  const paths = toolInsightPaths(join(logRoot, toolInsightProjectSlug(projectDir)))
  return { configDir, logRoot, projectDir, paths }
}

async function seed(state: ReturnType<typeof setup>, id: string, fp = fingerprint, issue = facts) {
  const record: ToolInsightEvidence = {
    id, ts: Date.now(), kind: "tool_failed", projectID: "p", sessionID: "ses_u", trigger: "auto",
    occurrenceID: `oci_${id}`, fields: { fingerprint: fp, issue },
  }
  await appendEvidenceUnderLock(file, state.paths, [record])
  await ingestEvidenceIssue(file, state.paths, { fingerprint: fp, evidenceID: id, occurrenceID: record.occurrenceID!, evidenceKind: record.kind, occurredAt: record.ts, facts: issue })
}

function readMeta(state: ReturnType<typeof setup>, fp = fingerprint) {
  const parsed = parseIssueDoc(readFileSync(toolInsightIssuePath(state.paths, fp), "utf8"))
  if (parsed.error) throw new Error("文档不可解析")
  return parsed.meta
}

function makeOrganizer(state: ReturnType<typeof setup>, run: (input: BackgroundSessionInput, attempt: number) => Promise<BackgroundSessionResult>) {
  const calls: BackgroundSessionInput[] = []
  const session: Pick<SessionDomain, "startBackground"> = {
    startBackground: async (input) => {
      calls.push(input)
      const done = run(input, calls.length)
      return { id: "ses_bg", done, cancel: async () => {} }
    },
  }
  const ctx = { file, paths: { config: state.configDir }, event: {} } as unknown as PluginContext
  const organizer = createToolInsightOrganizer({ ctx, projectDirectory: state.projectDir, session, retryDelayMs: 0 })
  return { organizer, calls }
}

describe("归因失败元数据与有限退避", () => {
  test("401 归类为 auth 且不重试，pending 保留", async () => {
    const state = setup("auth")
    await seed(state, "ev_1")
    const { organizer, calls } = makeOrganizer(state, async () => ({ status: "failure", reason: "HTTP 401 Unauthorized: invalid api key" }))
    organizer.enqueue(fingerprint)
    await organizer.idle()
    expect(calls).toHaveLength(1)
    const meta = readMeta(state)
    expect(meta.organize_status).toBe("failed")
    expect(meta.failure_kind).toBe("auth")
    expect(meta.attempt_count).toBe(1)
    expect(meta.pending_evidence_ids).toEqual(["ev_1"])
  })

  test("429 临时故障在单次整理内最多退避重试 1 次", async () => {
    const state = setup("retry")
    await seed(state, "ev_1")
    const { organizer, calls } = makeOrganizer(state, async (_input, attempt) =>
      attempt === 1 ? { status: "failure", reason: "HTTP 429 Too Many Requests" } : { status: "success", text: validOutput })
    organizer.enqueue(fingerprint)
    await organizer.idle()
    expect(calls).toHaveLength(2)
    const meta = readMeta(state)
    expect(meta.organize_status).toBe("organized")
    expect(meta.organized_evidence_ids).toEqual(["ev_1"])
    expect(meta.failure_kind).toBeUndefined()
  })

  test("无效 JSON 归类为 invalid_output 且不重试", async () => {
    const state = setup("badjson")
    await seed(state, "ev_1")
    const { organizer, calls } = makeOrganizer(state, async () => ({ status: "success", text: "不是 JSON" }))
    organizer.enqueue(fingerprint)
    await organizer.idle()
    expect(calls).toHaveLength(1)
    const meta = readMeta(state)
    expect(meta.organize_status).toBe("failed")
    expect(meta.failure_kind).toBe("invalid_output")
  })

  test("宿主预检结构化错误透传为 model_unavailable / permission_not_ready", async () => {
    const state = setup("precheck")
    await seed(state, "ev_1")
    const { organizer, calls } = makeOrganizer(state, async () => ({ status: "failure", reason: "无已配置模型", failureKind: "model_unavailable" }))
    organizer.enqueue(fingerprint)
    await organizer.idle()
    expect(calls).toHaveLength(1)
    expect(readMeta(state).failure_kind).toBe("model_unavailable")
  })
})

describe("失败恢复确认批次", () => {
  test("预览零写入并给出最大请求数；未确认不修改任何状态", async () => {
    const state = setup("preview")
    await seed(state, "ev_1")
    await organizeUnderLock(file, state.paths, { fingerprint }, async () => ({ status: "failure", message: "HTTP 401", failureKind: "auth" }))
    const before = readFileSync(toolInsightIssuePath(state.paths, fingerprint), "utf8")
    const preview = previewFailedRecovery(state.paths)
    expect(preview.totalFingerprints).toBe(1)
    expect(preview.maxModelRequests).toBe(2)
    expect(readFileSync(toolInsightIssuePath(state.paths, fingerprint), "utf8")).toBe(before)
  })

  test("恢复仅继续剩余 pending，不重跑已 organized 证据，且多项串行结算", async () => {
    const state = setup("batch")
    await seed(state, "ev_old")
    await organizeUnderLock(file, state.paths, { fingerprint }, async () => ({ status: "success", sections: { hypotheses: "旧", suggestions: "旧", acceptance: "旧" } }))
    await seed(state, "ev_new")
    await organizeUnderLock(file, state.paths, { fingerprint }, async () => ({ status: "failure", message: "HTTP 401", failureKind: "auth" }))
    const secondFacts = { tool: "save_technique", scenario: "tool_failure", errorCategory: "content_rejected" }
    const secondFp = issueFingerprint(secondFacts)
    await seed(state, "ev_2", secondFp, secondFacts)
    await organizeUnderLock(file, state.paths, { fingerprint: secondFp }, async () => ({ status: "failure", message: "HTTP 429", failureKind: "retryable" }))

    const active = readMeta(state)
    expect(active.organize_status).toBe("failed")
    expect(active.organized_evidence_ids).toEqual(["ev_old"])
    expect(active.pending_evidence_ids).toEqual(["ev_new"])
    const revisionBefore = active.organize_revision

    const seenPending: string[][] = []
    const { organizer } = makeOrganizer(state, async (input) => {
      seenPending.push(input.prompt.includes("ev_new") ? ["ev_new"] : [])
      return input.prompt.includes("save_technique")
        ? { status: "failure", reason: "HTTP 401" }
        : { status: "success", text: validOutput }
    })
    const report = await organizer.resumeFailed()
    expect(report.items).toHaveLength(2)
    expect(report.items.map((item) => item.status).sort()).toEqual(["failed", "organized"])
    const after = readMeta(state)
    expect(after.organize_status).toBe("organized")
    expect(after.organized_evidence_ids).toEqual(["ev_old", "ev_new"])
    expect(after.organize_revision).toBe(revisionBefore)
    expect(after.occurrence_count).toBe(2)
  })
})

describe("38 份认证失败问题隔离夹具验收（任务 6.1）", () => {
  test("一次确认恢复 38 份认证失败问题（含部分已 organized）：原始证据/信号哈希、出现次数与已整理历史不变", async () => {
    const state = setup("batch38")
    const items: Array<{ fp: string; oldId: string; newId: string; occurrenceBefore: number }> = []
    for (let index = 0; index < 38; index++) {
      const itemFacts = { ...facts, fact: `第 ${index + 1} 类参数缺失` }
      const fp = issueFingerprint(itemFacts)
      const oldId = `ev_${index}_old`
      const newId = `ev_${index}_new`
      await seed(state, oldId, fp, itemFacts)
      await organizeUnderLock(file, state.paths, { fingerprint: fp }, async () => ({
        status: "success",
        sections: { hypotheses: "旧假设", suggestions: "旧建议", acceptance: "旧验收" },
      }))
      await seed(state, newId, fp, itemFacts)
      await organizeUnderLock(file, state.paths, { fingerprint: fp }, async () => ({
        status: "failure",
        message: "HTTP 401 Unauthorized",
        failureKind: "auth",
      }))
      const before = readMeta(state, fp)
      expect(before.organize_status).toBe("failed")
      expect(before.organized_evidence_ids).toEqual([oldId])
      expect(before.pending_evidence_ids).toEqual([newId])
      items.push({ fp, oldId, newId, occurrenceBefore: before.occurrence_count })
    }

    const evidenceBefore = readFileSync(state.paths.evidence)
    const hashBefore = createHash("sha256").update(evidenceBefore).digest("hex")
    const preview = previewFailedRecovery(state.paths)
    expect(preview.totalFingerprints).toBe(38)
    expect(preview.maxModelRequests).toBe(76)

    const { organizer, calls } = makeOrganizer(state, async () => ({ status: "success", text: validOutput }))
    const report = await organizer.resumeFailed({ fingerprints: preview.targets.map((target) => target.fingerprint) })

    expect(report.items).toHaveLength(38)
    expect(report.items.every((item) => item.status === "organized")).toBe(true)
    expect(calls).toHaveLength(38)
    for (const item of items) {
      const after = readMeta(state, item.fp)
      expect(after.organize_status).toBe("organized")
      expect(after.organized_evidence_ids).toEqual([item.oldId, item.newId])
      expect(after.pending_evidence_ids).toEqual([])
      expect(after.occurrence_count).toBe(item.occurrenceBefore)
      const parsed = parseIssueDoc(readFileSync(toolInsightIssuePath(state.paths, item.fp), "utf8"))
      expect(parsed.error).toBeUndefined()
      if (parsed.error) throw new Error("文档不可解析")
      expect(parsed.sections["原因假设"]).toBe("假设")
      const call = calls.find((input) => input.prompt.includes(item.newId))
      expect(call).toBeDefined()
      const jsonlPart = call!.prompt.split("# 本批脱敏证据")[1] ?? ""
      expect(jsonlPart).toContain(`"id":"${item.newId}"`)
      expect(jsonlPart).not.toContain(`"id":"${item.oldId}"`)
    }
    expect(createHash("sha256").update(readFileSync(state.paths.evidence)).digest("hex")).toBe(hashBefore)
  })
})

describe("tool_insight resume_failed 工具入口", () => {
  test("未确认零写入；确认后按固定快照调用恢复服务", async () => {
    const state = setup("tool")
    await seed(state, "ev_1")
    await organizeUnderLock(file, state.paths, { fingerprint }, async () => ({ status: "failure", message: "HTTP 401", failureKind: "auth" }))
    const before = readFileSync(toolInsightIssuePath(state.paths, fingerprint), "utf8")
    const resumedCalls: Array<readonly string[] | undefined> = []
    const tool = createToolInsightTool({
      configDir: state.configDir,
      file,
      enqueue: () => {},
      retest: {} as never,
      resumeFailed: async (input) => {
        resumedCalls.push(input?.fingerprints)
        return { items: [{ fingerprint, status: "organized" as const }] }
      },
    })
    const baseCtx = { sessionID: "ses_u", agent: "director", messageID: "m1", directory: state.projectDir, ask: async () => {} }

    const rejected = await tool.execute(
      { action: "resume_failed" },
      { ...baseCtx, confirmReorganize: async () => false } satisfies ToolContext,
    )
    expect(typeof rejected === "string" ? rejected : rejected.output).toContain("未确认")
    expect(resumedCalls).toHaveLength(0)
    expect(readFileSync(toolInsightIssuePath(state.paths, fingerprint), "utf8")).toBe(before)

    let seenMax: number | undefined
    const accepted = await tool.execute(
      { action: "resume_failed" },
      {
        ...baseCtx,
        confirmReorganize: async (input) => {
          seenMax = input.maxRequests
          expect(input.fingerprints).toEqual([fingerprint])
          return true
        },
      } satisfies ToolContext,
    )
    expect(seenMax).toBe(2)
    expect(resumedCalls).toEqual([[fingerprint]])
    expect(typeof accepted === "string" ? accepted : accepted.output).toContain("已整理")
  })
})
