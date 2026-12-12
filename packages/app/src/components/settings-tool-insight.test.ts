import { describe, expect, test } from "bun:test"
import {
  buildDiagnosticsParams,
  describeModelSource,
  dispositionLabel,
  EMPTY_DIAGNOSTIC_FILTERS,
  failureKindLabel,
  isAbsoluteDirectoryPath,
  resolveDirectoryCommit,
  settlementLabel,
} from "./settings-tool-insight-logic"

describe("isAbsoluteDirectoryPath", () => {
  test("接受 POSIX 根、Windows 盘符与 UNC 共享，拒绝相对路径与空串", () => {
    expect(isAbsoluteDirectoryPath("/var/log")).toBe(true)
    expect(isAbsoluteDirectoryPath("D:\\books\\logs")).toBe(true)
    expect(isAbsoluteDirectoryPath("D:/books/logs")).toBe(true)
    expect(isAbsoluteDirectoryPath("\\\\server\\share")).toBe(true)
    expect(isAbsoluteDirectoryPath("books")).toBe(false)
    expect(isAbsoluteDirectoryPath("./books")).toBe(false)
    expect(isAbsoluteDirectoryPath("../books")).toBe(false)
    expect(isAbsoluteDirectoryPath("~/books")).toBe(false)
    expect(isAbsoluteDirectoryPath("")).toBe(false)
  })
})

describe("resolveDirectoryCommit", () => {
  test("未编辑跳过：不产生任何保存", () => {
    expect(resolveDirectoryCommit({ saved: "D:\\logs", draft: undefined })).toEqual({ action: "skip" })
  })

  test("与已保存值相同跳过（含双方均为空串的默认位置）", () => {
    expect(resolveDirectoryCommit({ saved: "D:\\logs", draft: " D:\\logs " })).toEqual({ action: "skip" })
    expect(resolveDirectoryCommit({ saved: "", draft: "   " })).toEqual({ action: "skip" })
  })

  test("非法相对路径拒绝提交，结果标 invalid", () => {
    expect(resolveDirectoryCommit({ saved: "", draft: "books/logs" })).toEqual({ action: "invalid" })
    expect(resolveDirectoryCommit({ saved: "D:\\logs", draft: "~/logs" })).toEqual({ action: "invalid" })
  })

  test("有效新值按修剪值保存；空白草稿保存空串表示清空回默认位置", () => {
    expect(resolveDirectoryCommit({ saved: "D:\\old", draft: " D:\\new\\logs " })).toEqual({ action: "save", value: "D:\\new\\logs" })
    expect(resolveDirectoryCommit({ saved: "D:\\old", draft: "  " })).toEqual({ action: "save", value: "" })
  })
})

describe("describeModelSource", () => {
  test("区分智能体配置、全局默认与未解析，不静默切换来源", () => {
    expect(
      describeModelSource({
        agentModel: { providerID: "openai", modelID: "gpt-5" },
        defaultModel: { providerID: "anthropic", modelID: "claude" },
        effectiveSource: "agent",
      }),
    ).toEqual({ title: "openai/gpt-5", hint: "来源：归因整理智能体配置（insight-organizer）" })
    expect(
      describeModelSource({
        defaultModel: { providerID: "anthropic", modelID: "claude" },
        effectiveSource: "default",
      }).title,
    ).toBe("anthropic/claude")
    expect(describeModelSource({ effectiveSource: "unresolved" }).title).toBe("未解析到可用模型")
    expect(describeModelSource(undefined).title).toBe("未解析到可用模型")
  })
})

describe("诊断与失败标签", () => {
  test("已知枚举映射为简体中文，未知值保留原标识", () => {
    expect(failureKindLabel("auth")).toContain("认证阻塞")
    expect(failureKindLabel("model_unavailable")).toContain("模型阻塞")
    expect(failureKindLabel("custom")).toBe("custom")
    expect(dispositionLabel("guard_rejected")).toBe("正常守卫拒绝")
    expect(dispositionLabel(undefined)).toBe("未标记处置类别")
    expect(settlementLabel("completed")).toBe("已完成")
  })
})

describe("buildDiagnosticsParams", () => {
  const now = 1_700_000_000_000

  test("空筛选只携带分页大小，不携带 includeContent 或空字符串", () => {
    expect(buildDiagnosticsParams(EMPTY_DIAGNOSTIC_FILTERS, { now })).toEqual({ limit: "20" })
  })

  test("裁剪输入并固定时间窗口与游标；仅显式要求时携带 includeContent", () => {
    expect(
      buildDiagnosticsParams(
        {
          sessionID: " ses_1 ",
          callID: "",
          tool: " write_chapter ",
          fingerprint: "0123456789abcdef",
          novelID: " novel_1 ",
          range: "hour",
        },
        { cursor: "cursor_1", limit: 50, includeContent: true, now },
      ),
    ).toEqual({
      sessionID: "ses_1",
      tool: "write_chapter",
      fingerprint: "0123456789abcdef",
      novelID: "novel_1",
      since: String(now - 60 * 60 * 1000),
      cursor: "cursor_1",
      limit: "50",
      includeContent: "true",
    })
  })
})
