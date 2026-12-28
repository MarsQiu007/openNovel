/**
 * 书籍导入编排集成测试（book-import · analyze/apply 经 Effect HTTP 全管线）。
 *
 * 覆盖：预览往返、token 一致性校验（改内容/改参数/坏 token 均预览过期）、
 * 事务化建书（书/卷/章 + 初始正文 + 字数，不落 chapter_versions）、
 * 未识别边界的拒绝与等长兜底、~50 MiB 原文（~68 MB base64 载荷）大文件承载。
 */
import { test, expect, describe, beforeAll, afterAll } from "bun:test"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/unstable/http"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import {
  closeDb,
  getDb,
  NovelArchiveTable,
  NovelTable,
  VolumeTable,
  ChapterTable,
  ChapterVersionTable,
} from "@opennovel-ai/novel-store"
import { createEmbeddedRoutes } from "../src/routes"
import { countWords } from "@opennovel-ai/schema/schema"

let tempDir: string
let handler: { handler: (request: Request) => Promise<Response>; dispose: () => Promise<void> }

function url(path: string) {
  return `http://localhost${path}?location[directory]=${encodeURIComponent(tempDir)}`
}

function api(path: string, init?: RequestInit) {
  return handler.handler(new Request(url(path), init))
}

function post(path: string, payload: unknown) {
  return api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
}

async function readJson(res: Response) {
  return (await res.json()) as Record<string, unknown>
}

function toDataUrl(text: string): string {
  return `data:text/plain;base64,${Buffer.from(text, "utf8").toString("base64")}`
}

const MANUSCRIPT = [
  "第一卷 风起天南",
  "第一章 开局",
  "清晨的风从东方吹来",
  "带着一丝凉意。",
  "第二章 发展",
  "第二回正文，带半角标点,哦。",
  "第二卷 纵横天下",
  "第三章 转折",
  "卷二正文。",
].join("\n")

async function analyze(payload: Record<string, unknown>) {
  const res = await post("/api/novel/import/analyze", payload)
  expect(res.status).toBe(200)
  return readJson(res)
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "novel-import-apply-"))
  handler = HttpRouter.toWebHandler(createEmbeddedRoutes().pipe(Layer.provide(HttpServer.layerServices)), {
    disableLogger: true,
  }) as { handler: (request: Request) => Promise<Response>; dispose: () => Promise<void> }
})

afterAll(() => {
  handler.dispose().catch(() => {})
  closeDb(tempDir)
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 下 SQLite 句柄偶发延迟释放，忽略清理失败
  }
})

describe("novel.import.analyze", () => {
  test("常规书稿解析出卷章树/问题清单/清洗摘要与 token", async () => {
    const body = await analyze({ dataUrl: toDataUrl(MANUSCRIPT), filename: "demo.txt", cleanEnabled: true })
    expect(body.suggestedTitle).toBe("demo")
    expect(body.encoding).toBe("utf-8")
    const volumes = body.volumes as Array<{
      title: string | null
      chapters: Array<{ title: string; wordCount: number; contentHash: string }>
    }>
    expect(volumes).toHaveLength(2)
    expect(volumes[0]!.title).toBe("第一卷 风起天南")
    expect(volumes[0]!.chapters.map((chapter) => chapter.title)).toEqual(["第一章 开局", "第二章 发展"])
    expect(volumes[1]!.chapters.map((chapter) => chapter.title)).toEqual(["第三章 转折"])
    expect(volumes[0]!.chapters[0]!.wordCount).toBeGreaterThan(0)
    expect(typeof body.previewToken).toBe("string")
    const summary = body.cleanSummary as Record<string, number>
    expect(summary.linesMerged).toBeGreaterThan(0)
    expect(summary.punctuationNormalized).toBeGreaterThan(0)
  })

  test("未识别边界如实上报，volumes 为空", async () => {
    const body = await analyze({
      dataUrl: toDataUrl("完全没有章节标题的散文内容。"),
      filename: "plain.txt",
      cleanEnabled: false,
    })
    expect(body.volumes).toEqual([])
    const issues = body.issues as Array<{ type: string }>
    expect(issues[0]!.type).toBe("unrecognized-boundary")
  })
})

describe("novel.import.apply", () => {
  const baseInput = { filename: "demo.txt", cleanEnabled: true }

  test("清洗开关两态：关闭时摘要全零且落库正文原样", async () => {
    const dirty = ["第一章 开局", "正文一,带半角。", "最新网址 www.example.com", "正文二。"].join("\n")
    const dataUrl = toDataUrl(dirty)
    for (const mode of [
      { cleanEnabled: true, title: "清洗开" },
      { cleanEnabled: false, title: "清洗关" },
    ]) {
      const preview = await analyze({ dataUrl, filename: "dirty.txt", cleanEnabled: mode.cleanEnabled })
      const res = await post("/api/novel/import/apply", {
        dataUrl,
        filename: "dirty.txt",
        cleanEnabled: mode.cleanEnabled,
        previewToken: preview.previewToken,
        title: mode.title,
      })
      expect(res.status).toBe(200)
      if (!mode.cleanEnabled) {
        const report = await readJson(res)
        expect(report.cleanSummary).toEqual({
          whitespaceTrimmed: 0,
          blankLinesCollapsed: 0,
          punctuationNormalized: 0,
          linesMerged: 0,
          adsRemoved: 0,
          duplicatesRemoved: 0,
        })
      }
    }
    const db = getDb(tempDir)
    const contentOf = (title: string) =>
      db
        .select({ content: ChapterTable.content })
        .from(ChapterTable)
        .innerJoin(NovelTable, eq(ChapterTable.novel_id, NovelTable.id))
        .where(eq(NovelTable.title, title))
        .get()!.content
    expect(contentOf("清洗开")).not.toContain("www.example.com")
    expect(contentOf("清洗开")).toContain("正文一，带半角。")
    expect(contentOf("清洗关")).toBe("正文一,带半角。\n最新网址 www.example.com\n正文二。")
  })

  test("analyze → apply 事务化建书，正文/字数/卷归属正确且不落版本", async () => {
    const preview = await analyze({ dataUrl: toDataUrl(MANUSCRIPT), ...baseInput })
    const res = await post("/api/novel/import/apply", {
      ...baseInput,
      dataUrl: toDataUrl(MANUSCRIPT),
      previewToken: preview.previewToken,
      title: "导入 Demo",
    })
    expect(res.status).toBe(200)
    const report = await readJson(res)
    expect(report.title).toBe("导入 Demo")
    expect(report.volumeCount).toBe(2)
    expect(report.chapterCount).toBe(3)

    const db = getDb(tempDir)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.title, "导入 Demo")).get()!
    expect(novel.genre).toBe("玄幻")
    const volumes = db.select().from(VolumeTable).where(eq(VolumeTable.novel_id, novel.id)).all()
    expect(volumes.map((volume) => volume.title)).toEqual(["第一卷 风起天南", "第二卷 纵横天下"])
    const chapters = db
      .select()
      .from(ChapterTable)
      .where(eq(ChapterTable.novel_id, novel.id))
      .all()
      .sort((a, b) => a.order - b.order)
    expect(chapters.map((chapter) => chapter.order)).toEqual([1, 2, 3])
    expect(chapters[0]!.volume_id).toBe(volumes[0]!.id)
    expect(chapters[2]!.volume_id).toBe(volumes[1]!.id)
    expect(chapters[0]!.content).toContain("带着一丝凉意。")
    expect(chapters[0]!.word_count).toBeGreaterThan(0)
    const chapterIds = new Set(chapters.map((chapter) => chapter.id))
    const versions = db
      .select()
      .from(ChapterVersionTable)
      .all()
      .filter((version) => chapterIds.has(version.chapter_id))
    expect(versions).toEqual([])
  })

  test("正文被改（token 哈希不符）返回预览过期且不建书", async () => {
    const preview = await analyze({ dataUrl: toDataUrl(MANUSCRIPT), ...baseInput })
    const before = getDb(tempDir).select({ id: NovelTable.id }).from(NovelTable).all().length
    const res = await post("/api/novel/import/apply", {
      ...baseInput,
      dataUrl: toDataUrl(MANUSCRIPT + "多了几句。"),
      previewToken: preview.previewToken,
      title: "不应建成",
    })
    expect(res.status).toBe(400)
    const after = getDb(tempDir).select({ id: NovelTable.id }).from(NovelTable).all().length
    expect(after).toBe(before)
  })

  test("解析参数漂移（清洗开关）返回预览过期", async () => {
    const preview = await analyze({ dataUrl: toDataUrl(MANUSCRIPT), ...baseInput })
    const res = await post("/api/novel/import/apply", {
      ...baseInput,
      cleanEnabled: false,
      dataUrl: toDataUrl(MANUSCRIPT),
      previewToken: preview.previewToken,
      title: "不应建成",
    })
    expect(res.status).toBe(400)
  })

  test("非法 token 返回预览过期", async () => {
    const res = await post("/api/novel/import/apply", {
      ...baseInput,
      dataUrl: toDataUrl(MANUSCRIPT),
      previewToken: "not-a-token",
      title: "不应建成",
    })
    expect(res.status).toBe(400)
  })

  test("未识别边界且未开兜底：拒绝建书且不留半成品", async () => {
    const plain = toDataUrl("一篇没有任何章节标题的长文。它就这样一直写下去。")
    const preview = await analyze({ dataUrl: plain, filename: "plain.txt", cleanEnabled: false })
    const before = getDb(tempDir).select({ id: NovelTable.id }).from(NovelTable).all().length
    const res = await post("/api/novel/import/apply", {
      dataUrl: plain,
      filename: "plain.txt",
      cleanEnabled: false,
      previewToken: preview.previewToken,
      title: "不应建成",
    })
    expect(res.status).toBe(400)
    const after = getDb(tempDir).select({ id: NovelTable.id }).from(NovelTable).all().length
    expect(after).toBe(before)
  })

  test("兜底分章：无边界无标点文本受限硬切建书", async () => {
    const body = "字".repeat(7000)
    const dataUrl = toDataUrl(body)
    const preview = await analyze({
      dataUrl,
      filename: "long.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
    })
    const volumes = preview.volumes as Array<{ chapters: unknown[] }>
    expect(volumes[0]!.chapters).toHaveLength(3)
    const res = await post("/api/novel/import/apply", {
      dataUrl,
      filename: "long.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      previewToken: preview.previewToken,
      title: "等长兜底书",
    })
    expect(res.status).toBe(200)
    const report = await readJson(res)
    expect(report.chapterCount).toBe(3)
    expect(report.volumeCount).toBe(1)
  })

  test("兜底分章默认范围 2000–3000 生效", async () => {
    const body = Array.from({ length: 30 }, (_, i) => `第${i + 1}段${"文".repeat(150)}`).join("\n\n")
    const preview = await analyze({
      dataUrl: toDataUrl(body),
      filename: "default-range.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
    })
    const volumes = preview.volumes as Array<{ chapters: Array<{ wordCount: number }> }>
    const chapters = volumes[0]!.chapters
    expect(chapters.length).toBeGreaterThanOrEqual(2)
    for (const chapter of chapters.slice(0, -1)) {
      expect(chapter.wordCount).toBeGreaterThanOrEqual(2000)
      expect(chapter.wordCount).toBeLessThanOrEqual(3000)
    }
  })

  test("自定义兜底范围建书（splitRange 透传）", async () => {
    const body = Array.from({ length: 12 }, (_, i) => `第${i + 1}段${"文".repeat(150)}`).join("\n\n")
    const dataUrl = toDataUrl(body)
    const range = { min: 500, max: 800 }
    const preview = await analyze({
      dataUrl,
      filename: "custom-range.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      splitRange: range,
    })
    const volumes = preview.volumes as Array<{ chapters: Array<{ wordCount: number }> }>
    const chapters = volumes[0]!.chapters
    expect(chapters.length).toBeGreaterThanOrEqual(3)
    const res = await post("/api/novel/import/apply", {
      dataUrl,
      filename: "custom-range.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      splitRange: range,
      previewToken: preview.previewToken,
      title: "自定义范围书",
    })
    expect(res.status).toBe(200)
    const report = await readJson(res)
    expect(report.chapterCount).toBe(chapters.length)
  })

  test("兜底分章范围漂移（splitRange 变更）返回预览过期", async () => {
    const body = Array.from({ length: 20 }, (_, i) => `第${i + 1}段${"文".repeat(150)}`).join("\n\n")
    const dataUrl = toDataUrl(body)
    const preview = await analyze({
      dataUrl,
      filename: "drift.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      splitRange: { min: 1000, max: 1500 },
    })
    const res = await post("/api/novel/import/apply", {
      dataUrl,
      filename: "drift.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      splitRange: { min: 2000, max: 3000 },
      previewToken: preview.previewToken,
      title: "不应建成",
    })
    expect(res.status).toBe(400)
  })

  test("非法字数范围（min 不小于 max）返回 400", async () => {
    const res = await post("/api/novel/import/analyze", {
      dataUrl: toDataUrl("正文内容。"),
      filename: "bad-range.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      splitRange: { min: 3000, max: 2000 },
    })
    expect(res.status).toBe(400)
  })

  test("字数范围越界（低于 500）由契约校验拒绝", async () => {
    const res = await post("/api/novel/import/analyze", {
      dataUrl: toDataUrl("正文内容。"),
      filename: "bad-range.txt",
      cleanEnabled: false,
      fallbackFixedLength: true,
      splitRange: { min: 100, max: 3000 },
    })
    expect(res.status).toBe(400)
  })
})

describe("novel.import AI 拆章（narrative-unit-split）", () => {
  const AI_TEXT = [
    "清晨的风从东方吹来，带着一丝凉意。",
    "他推开柴门，院里的老槐树落了满地黄叶。",
    "「你终于回来了。」屋里的人低声说。",
    "他没有回答，只是把行囊放在了桌上。",
    "夜色渐深，油灯的火苗跳了一下。",
    "明日，就要启程去北境了。",
  ].join("\n")

  test("analyze AI 模式仅输出预估，不含章节清单", async () => {
    const preview = await analyze({ dataUrl: toDataUrl(AI_TEXT), filename: "ai-book.txt", cleanEnabled: true, splitMode: "ai" })
    expect(preview.splitMode).toBe("ai")
    expect((preview.volumes as unknown[]).length).toBe(0)
    const estimate = preview.aiEstimate as Record<string, number>
    expect(estimate.estimatedChapters).toBeGreaterThanOrEqual(1)
    expect(estimate.llmCalls).toBe(estimate.estimatedChapters * 2 + 2)
    expect(estimate.tokenEstimate).toBeGreaterThan(0)
    expect(typeof preview.previewToken).toBe("string")
  })

  test("apply AI 模式建书带存档：无卷章、split_mode 落库、文件与元数据一致", async () => {
    const preview = await analyze({ dataUrl: toDataUrl(AI_TEXT), filename: "ai-book.txt", cleanEnabled: true, splitMode: "ai" })
    const res = await post("/api/novel/import/apply", {
      previewToken: preview.previewToken,
      title: "AI 拆章书",
      dataUrl: toDataUrl(AI_TEXT),
      filename: "ai-book.txt",
      cleanEnabled: true,
      splitMode: "ai",
    })
    expect(res.status).toBe(200)
    const report = await readJson(res)
    expect(report).toMatchObject({ volumeCount: 0, chapterCount: 0, splitMode: "ai" })
    const novelId = report.novelId as string

    const db = getDb(tempDir)
    const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).get()
    expect(novel?.split_mode).toBe("ai")
    expect(db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, novelId)).all().length).toBe(0)
    expect(db.select().from(VolumeTable).where(eq(VolumeTable.novel_id, novelId)).all().length).toBe(0)

    const archivePath = join(tempDir, ".opennovel", "sources", `${novelId}.txt`)
    expect(existsSync(archivePath)).toBe(true)
    expect(readFileSync(archivePath, "utf8")).toBe(AI_TEXT)
    const archive = db.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, novelId)).get()
    expect(archive).toMatchObject({
      encoding: "utf-8",
      file_path: `.opennovel/sources/${novelId}.txt`,
      split_cursor: 0,
      force_split_range: 0,
      split_min_words: 2000,
      split_max_words: 3000,
    })
    expect(archive?.word_count).toBeGreaterThan(0)
    expect(archive?.content_hash).toBeTypeOf("string")

    // 删除书籍级联清理：存档行（FK）与存档文件一并移除
    const del = await api(`/api/novel/${novelId}`, { method: "DELETE" })
    expect(del.status).toBe(200)
    expect((await del.json())).toMatchObject({ deleted: true })
    expect(existsSync(archivePath)).toBe(false)
    expect(db.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, novelId)).all().length).toBe(0)
  })

  test("apply AI 模式拆章方式漂移（缺 splitMode 默认 fast）返回预览过期且不建书", async () => {
    const preview = await analyze({ dataUrl: toDataUrl(AI_TEXT), filename: "ai-book.txt", cleanEnabled: true, splitMode: "ai" })
    const res = await post("/api/novel/import/apply", {
      previewToken: preview.previewToken,
      title: "漂移书",
      dataUrl: toDataUrl(AI_TEXT),
      filename: "ai-book.txt",
      cleanEnabled: true,
    })
    expect(res.status).toBe(400)
    const error = await readJson(res)
    expect((error.data as Record<string, unknown>).reason).toBe("preview-expired")
    expect(getDb(tempDir).select().from(NovelTable).where(eq(NovelTable.title, "漂移书")).all().length).toBe(0)
  })
})

function numProp(obj: unknown, key: string): number {
  if (typeof obj !== "object" || obj === null) throw new Error(`对象不存在：${key}`)
  const value: unknown = Reflect.get(obj, key)
  if (typeof value !== "number") throw new Error(`字段 ${key} 不是 number`)
  return value
}

function objProp(obj: unknown, key: string): object {
  if (typeof obj !== "object" || obj === null) throw new Error(`对象不存在：${key}`)
  const value: unknown = Reflect.get(obj, key)
  if (typeof value !== "object" || value === null) throw new Error(`字段 ${key} 不是对象`)
  return value
}

describe("novel.import AI 拆章范围与章题预估（ai-split-title-first）", () => {
  const HEADED_TEXT = [
    "序章",
    "序章正文内容。",
    "第一章 起",
    "第一章正文内容。",
    "",
    "第二章",
    "第二章正文内容。",
    "",
    "第三章 终",
    "第三章正文内容。",
  ].join("\n")

  test("analyze 未强制且有原书章题按真实章块数预估（含序章）", async () => {
    const preview = await analyze({
      dataUrl: toDataUrl(HEADED_TEXT),
      filename: "headed.txt",
      cleanEnabled: false,
      splitMode: "ai",
    })
    const estimate = objProp(preview, "aiEstimate")
    expect(numProp(estimate, "estimatedChapters")).toBe(4)
    expect(numProp(estimate, "llmCalls")).toBe(6)
    expect(numProp(estimate, "tokenEstimate")).toBe(4 * 6000 + 8000)
    expect(Array.isArray(preview.volumes)).toBe(true)
  })

  test("analyze 相邻同文重复标题行去重计入预估章块数", async () => {
    const text = ["１", "    １", "正文内容第一句。", "２", "夜行正文。", "第三章 名字", "收尾正文。"].join("\n")
    const preview = await analyze({ dataUrl: toDataUrl(text), filename: "dedup.txt", cleanEnabled: false, splitMode: "ai" })
    expect(numProp(objProp(preview, "aiEstimate"), "estimatedChapters")).toBe(3)
  })

  test("analyze 强制区间或原书无章题时按 splitRange 中值折算", async () => {
    const forced = await analyze({
      dataUrl: toDataUrl(HEADED_TEXT),
      filename: "forced.txt",
      cleanEnabled: false,
      splitMode: "ai",
      forceSplitRange: true,
      splitRange: { min: 1000, max: 3000 },
    })
    const forcedEst = objProp(forced, "aiEstimate")
    const expectedForced = Math.max(1, Math.round(countWords(HEADED_TEXT) / 2000))
    expect(numProp(forcedEst, "estimatedChapters")).toBe(expectedForced)
    expect(numProp(forcedEst, "llmCalls")).toBe(expectedForced * 2 + 2)
    expect(numProp(forcedEst, "tokenEstimate")).toBe(expectedForced * 9500 + 8000)

    const plainText = "完全没有标题的散文正文，用来验证兜底区间预估口径。".repeat(300)
    const plain = await analyze({
      dataUrl: toDataUrl(plainText),
      filename: "plain-ai.txt",
      cleanEnabled: false,
      splitMode: "ai",
      splitRange: { min: 1000, max: 3000 },
    })
    const plainEst = objProp(plain, "aiEstimate")
    const expectedPlain = Math.max(1, Math.round(countWords(plainText) / 2000))
    expect(numProp(plainEst, "estimatedChapters")).toBe(expectedPlain)
    expect(numProp(plainEst, "tokenEstimate")).toBe(expectedPlain * 9500 + 8000)
  })

  test("apply AI 建书将强制开关与范围三参数写入存档行", async () => {
    for (const item of [
      { title: "强制关存档书", force: false, min: 1800, max: 3200, col: 0 },
      { title: "强制开存档书", force: true, min: 1500, max: 3500, col: 1 },
    ]) {
      const preview = await analyze({
        dataUrl: toDataUrl(HEADED_TEXT),
        filename: "params.txt",
        cleanEnabled: false,
        splitMode: "ai",
        forceSplitRange: item.force,
        splitRange: { min: item.min, max: item.max },
      })
      const res = await post("/api/novel/import/apply", {
        previewToken: preview.previewToken,
        title: item.title,
        dataUrl: toDataUrl(HEADED_TEXT),
        filename: "params.txt",
        cleanEnabled: false,
        splitMode: "ai",
        forceSplitRange: item.force,
        splitRange: { min: item.min, max: item.max },
      })
      expect(res.status).toBe(200)
      const report = await readJson(res)
      const novelId = String(Reflect.get(report, "novelId"))
      const archive = getDb(tempDir).select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, novelId)).get()
      expect(archive).toMatchObject({ force_split_range: item.col, split_min_words: item.min, split_max_words: item.max })
    }
  })

  test("forceSplitRange 或 splitRange 漂移报 preview-expired 且不建书", async () => {
    const preview = await analyze({
      dataUrl: toDataUrl(HEADED_TEXT),
      filename: "drift-ai.txt",
      cleanEnabled: false,
      splitMode: "ai",
      forceSplitRange: false,
      splitRange: { min: 2000, max: 3000 },
    })
    for (const bad of [
      { title: "强制开关漂移书", force: true, range: { min: 2000, max: 3000 } },
      { title: "字数范围漂移书", force: false, range: { min: 2000, max: 3500 } },
    ]) {
      const res = await post("/api/novel/import/apply", {
        previewToken: preview.previewToken,
        title: bad.title,
        dataUrl: toDataUrl(HEADED_TEXT),
        filename: "drift-ai.txt",
        cleanEnabled: false,
        splitMode: "ai",
        forceSplitRange: bad.force,
        splitRange: bad.range,
      })
      expect(res.status).toBe(400)
      expect(JSON.stringify(await readJson(res))).toContain("preview-expired")
      expect(getDb(tempDir).select().from(NovelTable).where(eq(NovelTable.title, bad.title)).all()).toHaveLength(0)
    }
  })

  test("fast 模式忽略 forceSplitRange 参数（不进 token 约束也不改拆章方式）", async () => {
    const preview = await analyze({
      dataUrl: toDataUrl(MANUSCRIPT),
      filename: "fast-force.txt",
      cleanEnabled: false,
      forceSplitRange: true,
    })
    const res = await post("/api/novel/import/apply", {
      previewToken: preview.previewToken,
      title: "快速不受强制开关影响书",
      dataUrl: toDataUrl(MANUSCRIPT),
      filename: "fast-force.txt",
      cleanEnabled: false,
      forceSplitRange: false,
    })
    expect(res.status).toBe(200)
    const report = await readJson(res)
    expect(Reflect.get(report, "splitMode")).toBe("fast")
    expect(Reflect.get(report, "chapterCount")).toBe(3)
  })
})

describe("novel.import 大载荷承载", () => {
  test("~48 MiB 原文（~64 MB base64 请求体）可完成 analyze", async () => {
    // 单章长文：按字节逼近 50 MiB 上限（汉字 UTF-8 三字节，须按字节计），验证 Effect HTTP 对超大 base64 载荷的承载。
    // 两行正文交替（去重只清连续相同行），避免机械去重把重复段落消掉。
    const paraA = "甲段落内容，验证大载荷承载。".repeat(400)
    const paraB = "乙段落内容，验证大载荷承载。".repeat(400)
    const paragraphBytes = Buffer.byteLength(paraA, "utf8")
    const chunks: string[] = ["第一章 巨章"]
    let totalBytes = 0
    while (totalBytes < 48 * 1024 * 1024) {
      chunks.push(chunks.length % 2 === 0 ? paraA : paraB)
      totalBytes += paragraphBytes
    }
    const dataUrl = `data:text/plain;base64,${Buffer.from(chunks.join("\n"), "utf8").toString("base64")}`
    const res = await post("/api/novel/import/analyze", { dataUrl, filename: "huge.txt", cleanEnabled: true })
    expect(res.status).toBe(200)
    const body = await readJson(res)
    expect(body.encoding).toBe("utf-8")
    const volumes = body.volumes as Array<{ chapters: Array<{ wordCount: number }> }>
    expect(volumes[0]!.chapters).toHaveLength(1)
    expect(volumes[0]!.chapters[0]!.wordCount).toBeGreaterThan(10_000_000)
  }, 120_000)
})
