
import { describe, test, expect } from "bun:test"
import { applyP7Budget, formatTechniquesForPrompt, formatTechniquesForShadow } from "../../src/novel-writer/technique-inject.js"
import type { RetrievedTechnique } from "../../src/novel-writer/technique.js"

function makeTechnique(name: string, instructionLen: number, score = 0.9): RetrievedTechnique {
  return {
    entry: {
      id: `tech_${name}`,
      name,
      principle: "原则",
      instruction: "A".repeat(instructionLen),
      sceneTypes: ["dialogue"],
      level: "paragraph",
      evidence: [],
      commonMisuse: "",
      confidence: 0.8,
      status: "verified",
      embedding: null,
      usageCount: 0,
      lastUsedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    matchScore: score,
  }
}

describe("applyP7Budget", () => {
  test("truncates to fit 1K token budget", () => {
    const techniques = Array.from({ length: 20 }, (_, i) => makeTechnique(`技法${i}`, 200))
    const result = applyP7Budget(techniques)
    expect(result.length).toBeLessThan(20)
    expect(result.length).toBeGreaterThan(3)
  })

  test("empty returns empty", () => {
    expect(applyP7Budget([])).toEqual([])
  })

  test("higher match score kept first", () => {
    const techniques = [makeTechnique("低分", 100, 0.3), makeTechnique("高分", 100, 0.9)]
    const result = applyP7Budget(techniques)
    expect(result[0].entry.name).toBe("高分")
  })

  test("超长条目被跳过并继续纳入后续短条目", () => {
    const techniques = [makeTechnique("超长", 3000, 0.99), makeTechnique("短条目", 80, 0.8)]
    const result = applyP7Budget(techniques)
    expect(result.map((item) => item.entry.name)).toEqual(["短条目"])
  })
})

describe("formatTechniquesForPrompt", () => {
  test("produces readable section", () => {
    const result = formatTechniquesForPrompt([makeTechnique("测试", 50)])
    expect(result).toContain("测试")
    expect(result).toContain("写作技法")
  })

  test("empty returns empty string", () => {
    expect(formatTechniquesForPrompt([])).toBe("")
  })

  test("指导段包含适用时机、做法与避免项", () => {
    const technique = makeTechnique("测试", 30)
    technique.entry.whenToUse = "对话显得直白时"
    technique.entry.commonMisuse = "只写动作不写潜台词"
    const result = formatTechniquesForPrompt([technique])
    expect(result).toContain("适用：对话显得直白时")
    expect(result).toContain("做法：")
    expect(result).toContain("避免：只写动作不写潜台词")
  })
})

describe("formatTechniquesForShadow", () => {
  test("每行包含 id、name、instruction，供 pipeline 报告与 auditor 反馈", () => {
    const t = makeTechnique("停顿暗示拒绝", 50)
    const lines = formatTechniquesForShadow([t])
    expect(lines.length).toBe(1)
    expect(lines[0]).toContain(t.entry.id)
    expect(lines[0]).toContain("停顿暗示拒绝")
    expect(lines[0]).toContain(t.entry.instruction)
  })

  test("空数组返回空数组", () => {
    expect(formatTechniquesForShadow([])).toEqual([])
  })
})
