/**
 * 技法功能端到端测试：
 * 导入技法 → 快照可见候选 → 自动/手动激活 → 成功落库结算使用次数 →
 * auditor 反馈 → 置信度/状态演进 → usage 统计。
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync, mkdtempSync } from "fs"
import { tmpdir } from "os"
import { closeDb, getDb, ChapterTable, NovelTable } from "@opennovel-ai/novel-store"
import { importExtractedTechniques, importSeedTechniques } from "../../src/novel-writer/cli.js"
import { assembleSnapshot, formatSnapshotToolOutput } from "../../src/novel-writer/context.js"
import { activateTechniqueSet, finalizeActivatedTechniqueUsage } from "../../src/novel-writer/technique-activation.js"
import { queryTechniques, recordFeedback, updateConfidenceFromFeedback } from "../../src/novel-writer/technique-store.js"

let dir: string

beforeEach(() => {
  dir = join(tmpdir(), `tech-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(dir, ".novel"), { recursive: true })
})

afterEach(() => {
  closeDb(dir)
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件锁
  }
})

async function seedNovelWithChapter(): Promise<void> {
  const db = getDb(dir)
  db.insert(NovelTable)
    .values({ id: "n1", title: "测试", genre: "科幻", synopsis: "一场激烈的冲突与对决" })
    .run()
  db.insert(ChapterTable)
    .values({
      id: "ch1",
      novel_id: "n1",
      title: "暗流",
      outline: "旧友对话交锋，话里埋下悬念；末尾转入新的冲突",
      content: "",
      word_count: 0,
      status: "outline",
      order: 1,
    })
    .run()
}

function techniqueJson(name: string, extra?: Record<string, unknown>): Record<string, unknown> {
  return {
    name,
    principle: "用动作替代直接回应",
    instruction: `写紧张对话时插入角色的微小动作来暗示态度（${name}）`,
    sceneTypes: ["dialogue"],
    level: "paragraph",
    evidence: [{ sourceTitle: "源", sourceLocation: "第一章", excerpt: "他停下筷子", annotation: "停顿" }],
    commonMisuse: "停顿过多",
    ...extra,
  }
}

describe("技法链路端到端", () => {
  test("导入 → 快照可见 → 激活/落库结算 → 反馈演进 → 用量统计", async () => {
    await seedNovelWithChapter()
    const extractedPath = join(dir, "extracted.json")
    writeFileSync(
      extractedPath,
      JSON.stringify([
        techniqueJson("提取技法", {
          whenToUse: "对话显得直白时",
          problemTags: ["对话平淡", "潜台词不足"],
        }),
      ]),
    )
    const seedPath = join(dir, "seed.json")
    writeFileSync(seedPath, JSON.stringify([techniqueJson("种子技法")]))

    expect(await importExtractedTechniques(extractedPath, dir)).toBe(1)
    expect(await importSeedTechniques(seedPath, dir)).toBe(1)

    const all = await queryTechniques({ sceneType: "dialogue", contextText: "", limit: 10 }, dir)
    expect(all.length).toBe(2)
    const extracted = all.find((r) => r.entry.name === "提取技法")!
    expect(extracted.entry.status).toBe("unverified")
    expect(extracted.entry.confidence).toBe(0.5)
    expect(extracted.entry.whenToUse).toBe("对话显得直白时")
    expect(extracted.entry.problemTags).toEqual(["对话平淡", "潜台词不足"])
    expect(extracted.entry.novelId).toBe("n1")
    const seeded = all.find((r) => r.entry.name === "种子技法")!
    expect(seeded.entry.status).toBe("verified")
    expect(seeded.entry.confidence).toBe(0.8)

    // 快照从章节标题/大纲解析多场景，不被整书 synopsis 的“冲突”覆盖
    const snapshot = await assembleSnapshot("n1", 1, dir)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.techniques.map((t) => t.entry.name)).toEqual(expect.arrayContaining(["提取技法", "种子技法"]))

    const formatted = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(formatted.output).toContain("技法候选")
    expect(formatted.output).not.toContain("本章推荐技法（已激活")

    // 纯格式化兼容入口不累计使用次数
    const { confirmTechniques } = await import("../../src/novel-writer/technique-learn.js")
    const confirmed = await confirmTechniques([seeded.entry.id, extracted.entry.id], dir, { allowAdult: false })
    expect(confirmed.injected).toBe(2)
    expect(confirmed.section).toContain("写作技法指导")
    let after = await queryTechniques({ sceneType: "dialogue", contextText: "", limit: 10 }, dir)
    expect(after.find((r) => r.entry.id === seeded.entry.id)!.entry.usageCount).toBe(0)

    // 激活本身不累计；成功落库结算才对激活集合按章节/技法去重计数
    const activated = await activateTechniqueSet(
      {
        novelId: "n1",
        chapterId: "ch1",
        purpose: "draft",
        ids: [seeded.entry.id, extracted.entry.id],
        mode: "replace",
        allowAdult: false,
      },
      dir,
    )
    expect(activated.ok).toBe(true)
    if (!activated.ok) return
    expect(activated.activeIds).toHaveLength(2)
    expect(await finalizeActivatedTechniqueUsage("n1", "ch1", dir)).toBe(2)
    expect(await finalizeActivatedTechniqueUsage("n1", "ch1", dir)).toBe(0)
    after = await queryTechniques({ sceneType: "dialogue", contextText: "", limit: 10 }, dir)
    expect(after.find((r) => r.entry.id === seeded.entry.id)!.entry.usageCount).toBe(1)
    expect(after.find((r) => r.entry.id === extracted.entry.id)!.entry.usageCount).toBe(1)

    // auditor 反馈推置信度，但 unverified 转 verified 仍需作者显式确认
    for (let i = 0; i < 5; i++) {
      await recordFeedback(
        {
          techniqueId: extracted.entry.id,
          chapterId: "ch1",
          score: 0.9,
          wasUsed: true,
          comment: "",
          createdAt: Date.now() + i,
        },
        dir,
      )
    }
    await updateConfidenceFromFeedback(extracted.entry.id, dir)
    after = await queryTechniques({ sceneType: "dialogue", contextText: "", limit: 10 }, dir)
    const evolved = after.find((r) => r.entry.id === extracted.entry.id)!
    expect(evolved.entry.confidence).toBeGreaterThan(0.5)
    expect(evolved.entry.status).toBe("unverified")

    const { verifyTechnique } = await import("../../src/novel-writer/technique-store.js")
    expect(await verifyTechnique(extracted.entry.id, dir)).toEqual({ ok: true })
    after = await queryTechniques({ sceneType: "dialogue", contextText: "", limit: 10 }, dir)
    expect(after.find((r) => r.entry.id === extracted.entry.id)!.entry.status).toBe("verified")
  })

  test("临时项目目录提取默认入库（CLI 等价路径）", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "tech-e2e-cli-"))
    try {
      getDb(workDir)
        .insert(NovelTable)
        .values({ id: "cli-novel", title: "CLI书", genre: "科幻", synopsis: "" })
        .run()
      const outPath = join(workDir, "out.json")
      writeFileSync(outPath, JSON.stringify([techniqueJson("CLI导入技法")]))
      expect(await importExtractedTechniques(outPath, workDir)).toBe(1)
      const results = await queryTechniques({ sceneType: "dialogue", contextText: "", limit: 10 }, workDir)
      expect(results[0].entry.name).toBe("CLI导入技法")
      expect(results[0].entry.status).toBe("unverified")
      expect(results[0].entry.novelId).toBe("cli-novel")
    } finally {
      closeDb(workDir)
      try {
        rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch {
        // Windows 文件锁
      }
    }
  })

  test("未初始化小说的项目拒绝无归属导入", async () => {
    const outPath = join(dir, "orphan.json")
    writeFileSync(outPath, JSON.stringify([techniqueJson("无归属技法")]))
    await expect(importExtractedTechniques(outPath, dir)).rejects.toThrow("无法确定技法归属")
  })
})
