import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "bun:test"
import { toolInsightPaths } from "@opennovel-ai/novel-store"
import { closeDb, getDb, NovelTable, tagNovelSession } from "../../src/novel-writer/session-store.js"
import { appendEvidenceUnderLock, appendSignalUnderLock } from "../../src/tool-insight/evidence-store.js"
import { getToolInsightStatus, queryToolInsightDiagnostics, type DiagnosticSessionSource } from "../../src/tool-insight/diagnostics.js"
import { issueFingerprint } from "../../src/tool-insight/issue-doc.js"
import { ingestEvidenceIssue, organizeUnderLock } from "../../src/tool-insight/issue-store.js"
import { toolInsightProjectSlug } from "../../src/tool-insight/settings.js"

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
  for (const dir of dirs) closeDb(dir)
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch {}
  }
})

async function seed() {
  const projectDir = mkdtempSync(join(tmpdir(), "ti-diag-proj-"))
  const logRoot = mkdtempSync(join(tmpdir(), "ti-diag-log-"))
  dirs.push(projectDir, logRoot)
  const paths = toolInsightPaths(join(logRoot, toolInsightProjectSlug(projectDir)))
  const db = getDb(projectDir)
  db.insert(NovelTable).values([
    { id: "novel_1", title: "第一本书", genre: "玄幻" },
    { id: "novel_2", title: "第二本书", genre: "都市" },
  ]).run()
  await tagNovelSession("ses_1", "novel_1", projectDir)
  await tagNovelSession("ses_2", "novel_2", projectDir)

  const facts1 = { tool: "import_split_commit", scenario: "tool_failure", errorCategory: "param_error" }
  const fp1 = issueFingerprint(facts1)
  const facts2 = { tool: "save_technique", scenario: "tool_failure", errorCategory: "content_rejected" }
  const fp2 = issueFingerprint(facts2)
  await appendEvidenceUnderLock(file, paths, [
    { id: "evi_1", ts: 100, kind: "tool_failed", projectID: "p", sessionID: "ses_1", callID: "call_1", trigger: "auto", occurrenceID: "oci_1", fields: { tool: "import_split_commit", fingerprint: fp1, issue: facts1, disposition: "invalid_invocation" } },
    { id: "evi_2", ts: 200, kind: "tool_failed", projectID: "p", sessionID: "ses_1", callID: "call_2", trigger: "auto", occurrenceID: "oci_2", fields: { tool: "save_technique", fingerprint: fp2, issue: facts2, disposition: "guard_rejected" } },
    { id: "evi_9", ts: 300, kind: "tool_failed", projectID: "p", sessionID: "ses_deleted", callID: "call_9", trigger: "auto", occurrenceID: "oci_9", fields: { tool: "import_split_extract", fingerprint: fp1, issue: facts1 } },
    { id: "evi_3", ts: 400, kind: "tool_failed", projectID: "p", sessionID: "ses_2", callID: "call_3", trigger: "auto", occurrenceID: "oci_3", fields: { tool: "other_tool", fingerprint: fp2, issue: facts2 } },
  ])
  await ingestEvidenceIssue(file, paths, { fingerprint: fp1, evidenceID: "evi_1", occurrenceID: "oci_1", evidenceKind: "tool_failed", occurredAt: 100, facts: facts1 })
  await organizeUnderLock(file, paths, { fingerprint: fp1 }, async () => ({ status: "failure", message: "HTTP 401", failureKind: "auth" }))
  await appendSignalUnderLock(file, paths, [{
    id: "sig_1", ts: 150, projectID: "p", sessionID: "ses_1", promptMessageID: "m_u1",
    targetScope: "unclassified", feedbackCategory: "other", occurrenceID: "oci_s1",
    classification_basis: "未明确对象", confidence: 0.2, clarification_required: true,
  }])
  const source: DiagnosticSessionSource = {
    listToolCalls: async ({ sessionID }) => ({
      calls: sessionID === "ses_2" ? [] : [
        { sessionID: "ses_1", turnID: "msg_a1", callID: "call_1", tool: "import_split_commit", status: "error", ts: 100, input: { content: "正文秘密内容" }, error: "参数错误" },
        { sessionID: "ses_1", turnID: "msg_a1", callID: "call_2", tool: "save_technique", status: "completed", ts: 200, input: { name: "技法" }, output: "已拒绝" },
      ],
      missingSessionIDs: sessionID === "ses_deleted" ? ["ses_deleted"] : [],
    }),
  }
  return { projectDir, logRoot, paths, source, fp1 }
}

describe("只读诊断关联", () => {
  test("默认只返回元数据不泄露正文；includeContent 才返回本地会话内容", async () => {
    const { projectDir, paths, source } = await seed()
    const metaOnly = await queryToolInsightDiagnostics({ paths, projectDirectory: projectDir, source, query: {} })
    expect(metaOnly.total).toBe(4)
    expect(JSON.stringify(metaOnly)).not.toContain("正文秘密内容")
    expect(metaOnly.entries.every((entry) => entry.content === undefined)).toBe(true)
    const missing = metaOnly.entries.find((entry) => entry.callID === "call_9")
    expect(missing).toMatchObject({ sessionMissing: true, settlement: "unknown" })
    const first = metaOnly.entries[0]
    expect(first?.feedback).toEqual([{ signalID: "sig_1", targetScope: "unclassified", feedbackCategory: "other", clarificationRequired: true, upgraded: false }])
    expect(first?.issue).toMatchObject({ organizeStatus: "failed", failureKind: "auth" })

    const withContent = await queryToolInsightDiagnostics({ paths, projectDirectory: projectDir, source, query: { callID: "call_1", includeContent: true } })
    expect(withContent.entries).toHaveLength(1)
    expect(withContent.entries[0]?.content).toMatchObject({ input: { content: "正文秘密内容" } })
  })

  test("按书籍过滤、分页与跨项目隔离", async () => {
    const { projectDir, logRoot, paths, source } = await seed()
    const book1 = await queryToolInsightDiagnostics({ paths, projectDirectory: projectDir, source, query: { novelID: "novel_1" } })
    expect(book1.total).toBe(2)
    expect(book1.entries.map((entry) => entry.callID)).toEqual(["call_1", "call_2"])

    const page1 = await queryToolInsightDiagnostics({ paths, projectDirectory: projectDir, source, query: { limit: 2 } })
    expect(page1.entries).toHaveLength(2)
    expect(page1.nextCursor).toBeDefined()
    const page2 = await queryToolInsightDiagnostics({ paths, projectDirectory: projectDir, source, query: { limit: 2, cursor: page1.nextCursor } })
    expect(page2.entries).toHaveLength(2)
    expect(page2.nextCursor).toBeUndefined()
    expect([...page1.entries, ...page2.entries].map((entry) => entry.ts)).toEqual([100, 200, 300, 400])

    const otherPaths = toolInsightPaths(join(logRoot, toolInsightProjectSlug(join(projectDir, "other"))))
    const otherSource: DiagnosticSessionSource = { listToolCalls: async () => ({ calls: [], missingSessionIDs: [] }) }
    const isolated = await queryToolInsightDiagnostics({ paths: otherPaths, projectDirectory: join(projectDir, "other"), source: otherSource, query: {} })
    expect(isolated.total).toBe(0)
  })

  test("状态摘要返回模型来源、数量与最近失败", async () => {
    const { paths, fp1 } = await seed()
    const status = await getToolInsightStatus({
      paths,
      resolveModelSource: async () => ({
        agentModel: { providerID: "p1", modelID: "m1" },
        defaultModel: { providerID: "p2", modelID: "m2" },
        effectiveSource: "agent",
      }),
    })
    expect(status.model.effectiveSource).toBe("agent")
    expect(status.counts).toEqual({ pending: 0, organized: 0, failed: 1, pendingEvidence: 1 })
    expect(status.recentFailure).toMatchObject({ fingerprint: fp1, failureKind: "auth", organizeError: "HTTP 401" })
  })
})
