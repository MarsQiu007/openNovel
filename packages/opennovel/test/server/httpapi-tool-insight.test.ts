import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir as osTmpdir } from "os"
import path from "path"
import { Global } from "@opennovel-ai/core/global"
import { Database } from "@opennovel-ai/core/database/database"
import { SessionMessage } from "@opennovel-ai/core/session/message"
import { SessionMessageTable } from "@opennovel-ai/core/session/sql"
import { AppRuntime } from "../../src/effect/app-runtime"
import { toolInsightPaths } from "@opennovel-ai/novel-store"
import { appendEvidenceUnderLock } from "@opennovel-ai/plugin/tool-insight/evidence-store"
import { issueFingerprint } from "@opennovel-ai/plugin/tool-insight/issue-doc"
import { ingestEvidenceIssue, organizeUnderLock, readIssueMeta } from "@opennovel-ai/plugin/tool-insight/issue-store"
import { resolveToolInsightRoot } from "@opennovel-ai/plugin/tool-insight/settings"
import { Server } from "../../src/server/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

const originalConfigDir = Global.Path.config
const originalEnvConfigDir = process.env["OPENNOVEL_CONFIG_DIR"]
let sharedConfigDir = ""
const locks = new Map<string, Promise<unknown>>()
const file = {
  withLock: <T>(input: { key: string }, callback: () => Promise<T>): Promise<T> => {
    const chain = locks.get(input.key) ?? Promise.resolve()
    const run = chain.then(callback, callback)
    locks.set(input.key, run.then(() => undefined, () => undefined))
    return run
  },
}

function app() {
  return Server.Default().app
}

function req(directory: string, pathname: string, init?: { method?: string; body?: unknown }) {
  return app().request(pathname, {
    method: init?.method ?? "GET",
    headers: {
      "content-type": "application/json",
      "x-opennovel-directory": directory,
    },
    ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
}

beforeAll(async () => {
  sharedConfigDir = mkdtempSync(path.join(osTmpdir(), "ti-httpapi-config-"))
  process.env["OPENNOVEL_CONFIG_DIR"] = sharedConfigDir
  ;(Global.Path as { config: string }).config = sharedConfigDir
})

beforeEach(async () => {
  await Bun.write(path.join(sharedConfigDir, "opennovel.jsonc"), JSON.stringify({ toolInsight: { enabled: true } }))
})

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

afterAll(async () => {
  if (originalEnvConfigDir === undefined) delete process.env["OPENNOVEL_CONFIG_DIR"]
  else process.env["OPENNOVEL_CONFIG_DIR"] = originalEnvConfigDir
  ;(Global.Path as { config: string }).config = originalConfigDir
  rmSync(sharedConfigDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
})

describe("tool-insight HttpApi", () => {
  test("启用后空状态查询与未选中恢复不创建日志根", async () => {
    await using project = await tmpdir()

    const status = await req(project.path, "/project/tool-insight/status")
    expect(status.status).toBe(200)
    expect(await status.json()).toMatchObject({
      enabled: true,
      counts: { pending: 0, organized: 0, failed: 0, pendingEvidence: 0 },
    })

    const diagnostics = await req(project.path, "/project/tool-insight/diagnostics")
    expect(diagnostics.status).toBe(200)
    expect(await diagnostics.json()).toEqual({ entries: [], total: 0 })

    const preview = await req(project.path, "/project/tool-insight/recovery/preview", { method: "POST", body: {} })
    expect(preview.status).toBe(200)
    expect(await preview.json()).toEqual({ targets: [], totalFingerprints: 0, maxModelRequests: 0 })

    const confirm = await req(project.path, "/project/tool-insight/recovery/confirm", {
      method: "POST",
      body: { confirm: true },
    })
    expect(confirm.status).toBe(200)
    expect(await confirm.json()).toMatchObject({ confirmed: false, items: [] })

    expect(existsSync(path.join(project.path, ".novel", "evaluate", "tool-insight"))).toBe(false)
  })

  test("跨项目 sessionID 返回缺失标记且不泄露其他项目会话工具内容", async () => {
    await using projectA = await tmpdir()
    await using projectB = await tmpdir()

    const created = await req(projectB.path, "/api/session", { method: "POST", body: {} })
    expect(created.status).toBe(200)
    const sessionB = (await created.json()) as { data: { id: string; projectID: string } }
    const foreignSessionID = sessionB.data.id

    const insertToolMessage = (sessionID: string, id: string, callID: string, secret: string) =>
      AppRuntime.runPromise(
        Database.Service.use(({ db }) =>
          db
            .insert(SessionMessageTable)
            .values({
              id: SessionMessage.ID.make(id),
              session_id: sessionID as never,
              type: "assistant",
              seq: 1,
              data: {
                agent: "build",
                model: { providerID: "test", id: "test", variant: "default" },
                content: [
                  {
                    type: "tool",
                    id: callID,
                    name: "write_chapter",
                    state: {
                      status: "completed",
                      input: { content: secret },
                      content: [],
                      structured: { ok: true },
                    },
                    time: { created: Date.now() },
                  },
                ],
                time: { created: Date.now() },
              } as never,
            })
            .run(),
        ),
      )
    await insertToolMessage(foreignSessionID, "msg_foreign_1", "call_foreign_secret", "B项目秘密正文")

    const createdA = await req(projectA.path, "/api/session", { method: "POST", body: {} })
    expect(createdA.status).toBe(200)
    const sessionA = (await createdA.json()) as { data: { id: string } }
    await insertToolMessage(sessionA.data.id, "msg_local_1", "call_local_ok", "A项目本地内容")

    const paths = toolInsightPaths(resolveToolInsightRoot({ enabled: true }, { projectDirectory: projectA.path, projectID: projectA.path }))
    const facts = { tool: "write_chapter", scenario: "tool_failure", errorCategory: "unknown" }
    const fingerprint = issueFingerprint(facts)
    await appendEvidenceUnderLock(file, paths, [
      {
        id: "evi_foreign",
        ts: Date.now(),
        kind: "tool_failed",
        projectID: "p",
        sessionID: foreignSessionID,
        callID: "call_foreign_secret",
        trigger: "auto",
        occurrenceID: "oci_foreign",
        fields: { tool: "write_chapter", fingerprint, issue: facts },
      },
    ])

    const response = await req(
      projectA.path,
      `/project/tool-insight/diagnostics?sessionID=${encodeURIComponent(foreignSessionID)}&includeContent=true`,
    )
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain("B项目秘密正文")
    expect(JSON.parse(text)).toMatchObject({
      total: 1,
      entries: [{ id: "evidence:evi_foreign", sessionMissing: true }],
    })

    await appendEvidenceUnderLock(file, paths, [
      {
        id: "evi_local",
        ts: Date.now() + 1,
        kind: "tool_failed",
        projectID: "p",
        sessionID: sessionA.data.id,
        callID: "call_local_ok",
        trigger: "auto",
        occurrenceID: "oci_local",
        fields: { tool: "write_chapter", fingerprint, issue: facts },
      },
    ])
    const local = await req(
      projectA.path,
      `/project/tool-insight/diagnostics?sessionID=${encodeURIComponent(sessionA.data.id)}&includeContent=true`,
    )
    expect(local.status).toBe(200)
    const localText = await local.text()
    expect(localText).toContain("A项目本地内容")
    expect(JSON.parse(localText).entries[0]).toMatchObject({
      id: "evidence:evi_local",
      turnID: "msg_local_1",
      content: { input: { content: "A项目本地内容" } },
    })
    expect(JSON.parse(localText).entries[0].sessionMissing).toBeUndefined()
  })

  test("失败恢复预览零写入、未确认不修改、无可用模型时确认恢复失败关闭并保留 pending", async () => {
    await using project = await tmpdir()

    const paths = toolInsightPaths(resolveToolInsightRoot({ enabled: true }, { projectDirectory: project.path, projectID: project.path }))
    const facts = { tool: "import_split_commit", scenario: "tool_failure", errorCategory: "param_error" }
    const fingerprint = issueFingerprint(facts)
    await appendEvidenceUnderLock(file, paths, [
      {
        id: "evi_1",
        ts: 100,
        kind: "tool_failed",
        projectID: "p",
        sessionID: "ses_1",
        callID: "call_1",
        trigger: "auto",
        occurrenceID: "oci_1",
        fields: { tool: "import_split_commit", fingerprint, issue: facts },
      },
    ])
    await ingestEvidenceIssue(file, paths, {
      fingerprint,
      evidenceID: "evi_1",
      occurrenceID: "oci_1",
      evidenceKind: "tool_failed",
      occurredAt: 100,
      facts,
    })
    await organizeUnderLock(file, paths, { fingerprint }, async () => ({
      status: "failure",
      message: "HTTP 401",
      failureKind: "auth",
    }))
    const issueFile = path.join(paths.issuesDir, `${fingerprint}.md`)
    const before = readFileSync(issueFile, "utf-8")

    const preview = await req(project.path, "/project/tool-insight/recovery/preview", {
      method: "POST",
      body: { fingerprints: [fingerprint] },
    })
    expect(preview.status).toBe(200)
    expect(await preview.json()).toMatchObject({ totalFingerprints: 1, maxModelRequests: 2 })
    expect(readFileSync(issueFile, "utf-8")).toBe(before)

    const cancelled = await req(project.path, "/project/tool-insight/recovery/confirm", {
      method: "POST",
      body: { confirm: false, fingerprints: [fingerprint] },
    })
    expect(cancelled.status).toBe(200)
    expect(await cancelled.json()).toMatchObject({ confirmed: false, items: [] })
    expect(readFileSync(issueFile, "utf-8")).toBe(before)

    const confirmed = await req(project.path, "/project/tool-insight/recovery/confirm", {
      method: "POST",
      body: { confirm: true, fingerprints: [fingerprint] },
    })
    expect(confirmed.status).toBe(200)
    const report = (await confirmed.json()) as { confirmed: boolean; items: Array<{ fingerprint: string; status: string }> }
    expect(report.confirmed).toBe(true)
    expect(report.items).toHaveLength(1)
    expect(report.items[0]).toMatchObject({ fingerprint, status: "failed" })
    const read = readIssueMeta(paths, fingerprint)
    if ("error" in read) throw new Error(`issue doc unreadable: ${read.error}`)
    const after = read.meta
    expect(after.organize_status).toBe("failed")
    expect(after.failure_kind).toBe("model_unavailable")
    expect(after.pending_evidence_ids).toEqual(["evi_1"])
    expect(after.organized_evidence_ids).toEqual([])
  })
})
