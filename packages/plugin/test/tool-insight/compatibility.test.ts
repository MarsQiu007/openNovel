/**
 * 兼容边界测试（tool-insight-trustworthy-loop 任务 1.2）：
 * 旧问题文档、旧信号、新可选元数据与未知新枚举共存时不崩溃、不改写原始文件；
 * 空状态查询与重启对账后原始 JSONL 哈希保持不变。
 */
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { toolInsightPaths } from "@opennovel-ai/novel-store"
import { createIssueMeta, issueFingerprint, parseIssueDoc, renderIssueDoc } from "../../src/tool-insight/issue-doc.js"
import { parseSignal, readSignals } from "../../src/tool-insight/signal-store.js"
import { previewFailedRecovery } from "../../src/tool-insight/recovery.js"
import { createToolInsightOrganizer } from "../../src/tool-insight/organizer.js"
import { toolInsightProjectSlug } from "../../src/tool-insight/settings.js"
import type { PluginContext } from "../../src/v2/effect/context.js"

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")
const locks = new Map<string, Promise<unknown>>()
const file = {
  withLock: (input: { key: string }, callback: () => Promise<unknown>) => {
    const chain = locks.get(input.key) ?? Promise.resolve()
    const run = chain.then(callback, callback)
    locks.set(input.key, run.then(() => undefined, () => undefined))
    return run
  },
}

function fixture(name: string) {
  const configDir = mkdtempSync(join(tmpdir(), `ti-compat-${name}-cfg-`))
  const logRoot = mkdtempSync(join(tmpdir(), `ti-compat-${name}-log-`))
  const projectDir = mkdtempSync(join(tmpdir(), `ti-compat-${name}-proj-`))
  writeFileSync(join(configDir, "opennovel.json"), JSON.stringify({ toolInsight: { enabled: true, directory: logRoot } }))
  const paths = toolInsightPaths(join(logRoot, toolInsightProjectSlug(projectDir)))
  return { configDir, logRoot, projectDir, paths }
}

describe("问题文档兼容读取", () => {
  test("旧文档缺少新增元数据仍可解析，新增可选元数据可往返", () => {
    const facts = { tool: "import_split_commit", scenario: "tool_failure", errorCategory: "param_error" }
    const fingerprint = issueFingerprint(facts)
    const legacy = renderIssueDoc(createIssueMeta({ fingerprint, facts, now: new Date(1) }), {})
    const oldParsed = parseIssueDoc(legacy)
    expect(oldParsed.error).toBeUndefined()
    if (oldParsed.error) return
    expect(oldParsed.meta.failure_kind).toBeUndefined()

    const next = {
      ...oldParsed.meta,
      organize_status: "failed" as const,
      organize_error: "HTTP 401 Unauthorized",
      failure_kind: "auth" as const,
      failure_detail: "提供方凭证无效",
      attempt_count: 1,
      next_retry_at: "2026-12-12T01:00:00.000Z",
    }
    const roundTrip = parseIssueDoc(renderIssueDoc(next, oldParsed.sections))
    expect(roundTrip.error).toBeUndefined()
    if (roundTrip.error) return
    expect(roundTrip.meta.failure_kind).toBe("auth")
    expect(roundTrip.meta.attempt_count).toBe(1)
  })

  test("未来版本未知 failure_kind 不判损坏、不阻塞读取", () => {
    const facts = { tool: "t", scenario: "s", errorCategory: "unknown" }
    const meta = { ...createIssueMeta({ fingerprint: issueFingerprint(facts), facts, now: new Date(1) }), failure_kind: "future_kind" }
    const parsed = parseIssueDoc(renderIssueDoc(meta as never, {}))
    expect(parsed.error).toBeUndefined()
  })
})

describe("负反馈信号兼容读取", () => {
  test("旧信号按 legacy 展示，新待确认信号可解析，未知未来枚举安全跳过", () => {
    const legacy = { id: "sig_1", ts: 1, projectID: "p", sessionID: "s", promptMessageID: "m", targetScope: "writing", feedbackCategory: "result_rejected", occurrenceID: "o1" }
    expect(parseSignal(legacy)).toMatchObject({ id: "sig_1", targetScope: "writing" })
    const unclassified = { ...legacy, id: "sig_2", targetScope: "unclassified", feedbackCategory: "other", clarification_required: true, confidence: 0.2, classification_basis: "未明确对象" }
    expect(parseSignal(unclassified)).toMatchObject({ id: "sig_2", targetScope: "unclassified", clarification_required: true })
    expect(parseSignal({ ...legacy, id: "sig_3", targetScope: "future_scope" })).toBeUndefined()
  })
})

describe("只读预览与空状态对账", () => {
  test("空目录预览与启动对账零落盘", async () => {
    const state = fixture("empty")
    try {
      const preview = previewFailedRecovery(state.paths)
      expect(preview).toEqual({ targets: [], totalFingerprints: 0, maxModelRequests: 0 })
      const ctx = { file, paths: { config: state.configDir }, event: {} } as unknown as PluginContext
      const organizer = createToolInsightOrganizer({ ctx, projectDirectory: state.projectDir, session: { startBackground: async () => { throw new Error("不应发车") } } })
      await organizer.recoverOnce()
      expect(() => readFileSync(state.paths.evidence, "utf8")).toThrow()
      expect(() => readFileSync(state.paths.signals, "utf8")).toThrow()
    } finally {
      for (const dir of [state.configDir, state.logRoot, state.projectDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 })
    }
  })

  test("读取与重启对账后原始 evidence/signals 哈希不变", async () => {
    const state = fixture("hashes")
    try {
      const { mkdirSync } = await import("node:fs")
      mkdirSync(state.paths.root, { recursive: true })
      const evidenceText = JSON.stringify({ id: "evi_orphan", ts: 1, kind: "user_report", projectID: "p", trigger: "user", fields: { note: "无归属键" } }) + "\n"
      const signalsText = JSON.stringify({ id: "sig_1", ts: 1, projectID: "p", sessionID: "s", promptMessageID: "m", targetScope: "writing", feedbackCategory: "result_rejected", occurrenceID: "o1" }) + "\n"
      writeFileSync(state.paths.evidence, evidenceText, "utf8")
      writeFileSync(state.paths.signals, signalsText, "utf8")
      const beforeEvidence = sha256(readFileSync(state.paths.evidence, "utf8"))
      const beforeSignals = sha256(readFileSync(state.paths.signals, "utf8"))

      readSignals(state.paths)
      previewFailedRecovery(state.paths)
      const ctx = { file, paths: { config: state.configDir }, event: {} } as unknown as PluginContext
      const organizer = createToolInsightOrganizer({ ctx, projectDirectory: state.projectDir, session: { startBackground: async () => { throw new Error("不应发车") } } })
      await organizer.recoverOnce()

      expect(sha256(readFileSync(state.paths.evidence, "utf8"))).toBe(beforeEvidence)
      expect(sha256(readFileSync(state.paths.signals, "utf8"))).toBe(beforeSignals)
    } finally {
      for (const dir of [state.configDir, state.logRoot, state.projectDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 })
    }
  })
})
