/**
 * 角色同指候选分析测试（character-identity-analysis）：
 * 分析器信号、写入守卫（save_novel_settings / manage_characters / 候选 / commitState）、
 * deduplicate_characters 候选增强、导入收尾对账与提示词契约。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import {
  ChapterTable,
  CharacterTable,
  closeDb,
  getDb,
  mergeCharacterAliases,
  NovelArchiveTable,
  NovelTable,
  parseCharacterAliases,
  parseCharacterProfile,
  PendingSettingTable,
  RelationshipTable,
  serializeCharacterProfile,
} from "../../src/novel-writer/session-store.js"
import { findCharacterIdentityCandidates, findCharacterPairCandidates } from "../../src/novel-writer/character-identity.js"
import { commitStateWithReport, deduplicateCharacters } from "../../src/novel-writer/state-commit.js"
import { acceptPendingSetting, mergePendingSettings } from "../../src/novel-writer/setting-review-candidates.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { cleanerAgent } from "../../src/novel-writer/agents/cleaner.js"
import { observerAgent } from "../../src/novel-writer/agents/observer.js"
import { directorAgent } from "../../src/novel-writer/agents/director.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL = "novel-identity"
const AN = "char-an"
const DAGUO = "char-daguo"

let projectDir: string
let db: ReturnType<typeof getDb>

beforeEach(() => {
  projectDir = join(tmpdir(), "identity-analysis-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  db = getDb(projectDir)
  db.insert(NovelTable).values({ id: NOVEL, title: "同指分析测试", genre: "都市", synopsis: "" }).run()
  db.insert(ChapterTable).values({ id: "ch-1", novel_id: NOVEL, title: "第一章", order: 1, content: "安老师走进教室。" }).run()
  db.insert(CharacterTable).values({
    id: AN,
    novel_id: NOVEL,
    name: "安香茹",
    role: "主角",
    description: "中学语文老师。",
    profile: serializeCharacterProfile(mergeCharacterAliases({}, "安香茹", ["安老师"])),
  }).run()
  db.insert(CharacterTable).values({ id: DAGUO, novel_id: NOVEL, name: "大国", role: "配角", description: "安香茹的儿子。" }).run()
  db.insert(RelationshipTable).values({
    id: "rel-an-daguo",
    novel_id: NOVEL,
    char_a_id: AN,
    char_b_id: DAGUO,
    type: "母子",
    description: "安香茹是大国的母亲。",
  }).run()
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件句柄延迟释放
  }
})

function toolCtx() {
  return createToolContext(projectDir, { sessionID: "ses-identity", agent: "director" })
}

function allCharacters() {
  return db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL)).all()
}

function insertPending(fields: { candidate_type: string; display_title: string; payload_json: string }) {
  const id = crypto.randomUUID()
  db.insert(PendingSettingTable).values({
    id,
    novel_id: NOVEL,
    candidate_type: fields.candidate_type,
    payload_json: fields.payload_json,
    display_title: fields.display_title,
    status: "pending",
  }).run()
  return id
}

describe("findCharacterIdentityCandidates 信号", () => {
  test("同指线索/共享别名（strong）与限定称谓/关系重叠/描述互提（weak）", () => {
    const existing = allCharacters()
    const relationships = [{ charAId: AN, charBId: DAGUO, type: "母子" }]

    const clue = findCharacterIdentityCandidates({
      candidate: { name: "大国母亲", description: "本名安香茹，大国的母亲。" },
      existing,
      existingRelationships: relationships,
    })
    expect(clue.some((c) => c.kind === "same_ref_clue" && c.strength === "strong" && c.characterName === "安香茹")).toBe(true)

    const shared = findCharacterIdentityCandidates({
      candidate: { name: "周老师", aliases: ["安老师"] },
      existing,
    })
    expect(shared.some((c) => c.kind === "shared_alias" && c.characterName === "安香茹")).toBe(true)

    const qualified = findCharacterIdentityCandidates({
      candidate: { name: "大国母亲", description: "大国的母亲，中学语文老师。" },
      existing,
      existingRelationships: relationships,
    })
    expect(qualified.some((c) => c.characterName === "安香茹" && c.reason.includes("为限定"))).toBe(true)

    const bySurname = findCharacterIdentityCandidates({
      candidate: { name: "安老师", description: "同学们对安老师的称呼。" },
      existing: [existing.find((c) => c.id === AN)!],
    })
    expect(bySurname.some((c) => c.characterName === "安香茹" && c.reason.includes("同姓"))).toBe(true)

    const relOverlap = findCharacterIdentityCandidates({
      candidate: { name: "大国生母", description: "" },
      existing,
      existingRelationships: relationships,
      candidateRelationships: [{ otherCharacterId: DAGUO, type: "母子" }],
    })
    expect(relOverlap.some((c) => c.kind === "relationship_overlap" && c.characterName === "安香茹")).toBe(true)

    const mention = findCharacterIdentityCandidates({
      candidate: { name: "周建国", description: "安香茹的邻居。" },
      existing,
    })
    expect(mention.some((c) => c.kind === "description_mention" && c.strength === "weak")).toBe(true)
  })

  test("无关人物不产生候选；findCharacterPairCandidates 双向命中异名同指", () => {
    expect(findCharacterIdentityCandidates({ candidate: { name: "王五", description: "路人。" }, existing: allCharacters() })).toEqual([])

    const extra = [
      ...allCharacters(),
      { id: "char-muqin", novel_id: NOVEL, name: "大国母亲", role: "配角", description: "大国的母亲，中学语文老师。" },
      { id: "char-laoshi", novel_id: NOVEL, name: "安老师", role: "配角", description: "同学们对安老师的称呼。" },
    ]
    const pairs = findCharacterPairCandidates(extra, [{ charAId: AN, charBId: DAGUO, type: "母子" }])
    const names = (p: { name: string; other_name: string }) => [p.name, p.other_name].sort().join("|")
    expect(pairs.some((p) => names(p) === ["安香茹", "大国母亲"].sort().join("|"))).toBe(true)
    expect(pairs.some((p) => names(p) === ["安香茹", "安老师"].sort().join("|"))).toBe(true)
  })
})

describe("写入守卫：save_novel_settings / manage_characters", () => {
  test("save_novel_settings：强同指线索阻断建档；弱线索建档并输出疑似同指提示", async () => {
    const tools = createWritingTools()
    const before = allCharacters().length
    const blocked = await tools.save_novel_settings.execute(
      { novel_id: NOVEL, settings: [{ type: "character", data: { name: "大国母亲", description: "本名安香茹，大国的母亲。" } }] },
      toolCtx(),
    )
    expect(blocked.output).toContain("疑似与既有角色「安香茹」")
    expect(allCharacters().length).toBe(before)

    const warned = await tools.save_novel_settings.execute(
      { novel_id: NOVEL, settings: [{ type: "character", data: { name: "大国母亲", description: "大国的母亲，中学语文老师。" } }] },
      toolCtx(),
    )
    expect(warned.output).toContain("疑似同指提示")
    expect(warned.output).toContain("安香茹")
    expect(allCharacters().length).toBe(before + 1)
  })

  test("manage_characters：强同指新建/改名被拒，弱线索新建输出提示", async () => {
    const tools = createWritingTools()
    const strongErr = await tools.manage_characters
      .execute({ character_id: "", update: JSON.stringify({ novel_id: NOVEL, name: "大国母亲", description: "本名安香茹，大国的母亲。" }) }, toolCtx())
      .then(() => null, (e: Error) => e)
    expect(strongErr?.message).toContain("疑似与既有角色「安香茹」")

    const weak = await tools.manage_characters.execute(
      { character_id: "", update: JSON.stringify({ novel_id: NOVEL, name: "周建国", description: "安香茹的邻居。" }) },
      toolCtx(),
    )
    expect(weak.output).toContain("疑似同指提示")

    const renameErr = await tools.manage_characters
      .execute({ character_id: DAGUO, update: JSON.stringify({ name: "周大国", description: "本名安香茹，邻居。" }) }, toolCtx())
      .then(() => null, (e: Error) => e)
    expect(renameErr?.message).toContain("疑似与既有角色「安香茹」")
  })
})

describe("候选收件箱 / observer 状态提交", () => {
  test("acceptPendingSetting / mergePendingSettings：强同指候选拒绝建档", async () => {
    const id = insertPending({ candidate_type: "character", display_title: "大国母亲", payload_json: JSON.stringify({ name: "大国母亲", description: "本名安香茹，大国的母亲。" }) })
    const accepted = await acceptPendingSetting(getDb(projectDir), id)
    expect(accepted.ok).toBe(false)
    if (!accepted.ok) expect(accepted.error).toContain("疑似与既有角色「安香茹」")

    const a = insertPending({ candidate_type: "character", display_title: "大国母亲", payload_json: JSON.stringify({ name: "大国母亲", description: "本名安香茹，大国的母亲。" }) })
    const b = insertPending({ candidate_type: "character", display_title: "大国母亲", payload_json: JSON.stringify({ name: "大国母亲", description: "大国的母亲。" }) })
    const merged = await mergePendingSettings(getDb(projectDir), [a, b])
    expect(merged.ok).toBe(false)
    if (!merged.ok) expect(merged.error).toContain("疑似与既有角色「安香茹」")
  })

  test("commitState：强同指 character create 入候选区不建正式角色；aliases 随新建保存", async () => {
    const report = await commitStateWithReport(
      NOVEL,
      "ch-1",
      [
        {
          fact_type: "character",
          action: "create",
          entity_id: "char-dm",
          data: { name: "大国母亲", description: "本名安香茹，大国的母亲。", importance: 3 },
        },
      ],
      projectDir,
    )
    expect(report.pending.some((p) => p.display_title === "大国母亲")).toBe(true)
    expect(allCharacters().some((c) => c.name === "大国母亲")).toBe(false)

    await commitStateWithReport(
      NOVEL,
      "ch-1",
      [
        {
          fact_type: "character",
          action: "create",
          entity_id: "char-zhou",
          data: { name: "周建国", description: "新来的物理老师。", importance: 3, aliases: ["周老师"] },
        },
      ],
      projectDir,
    )
    const zhou = allCharacters().find((c) => c.name === "周建国")!
    expect(parseCharacterAliases(parseCharacterProfile(zhou.profile), "周建国")).toEqual(["周老师"])
  })
})

describe("deduplicate_characters 候选增强与导入收尾对账", () => {
  test("deduplicateCharacters 候选报告识别限定称谓/关系线索的异名同指", async () => {
    db.insert(CharacterTable).values({
      id: "char-muqin",
      novel_id: NOVEL,
      name: "大国母亲",
      role: "配角",
      description: "大国的母亲，中学语文老师。",
    }).run()
    const dry = await deduplicateCharacters(projectDir, NOVEL, true)
    expect(dry.duplicates).toHaveLength(0)
    const pair = dry.candidates.find(
      (c) => (c.name === "安香茹" && c.other_name === "大国母亲") || (c.name === "大国母亲" && c.other_name === "安香茹"),
    )
    expect(pair).toBeDefined()
    expect(pair!.reason).toContain("母亲")
  })

  test("import_split_finalize 输出【角色同指候选】报告（仅报告不合并）", async () => {
    db.insert(CharacterTable).values({
      id: "char-muqin",
      novel_id: NOVEL,
      name: "大国母亲",
      role: "配角",
      description: "大国的母亲，中学语文老师。",
    }).run()
    const text = "第一章 测试\n\n安香茹走进教室。大国在门口等她。"
    const archivePath = ".opennovel/sources/" + NOVEL + ".txt"
    mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
    writeFileSync(join(projectDir, archivePath), text, "utf8")
    db.insert(NovelArchiveTable).values({
      id: "archive-identity",
      novel_id: NOVEL,
      content_hash: "hash-identity",
      encoding: "utf-8",
      word_count: 20,
      file_path: archivePath,
      split_cursor: text.length,
      force_split_range: 0,
      created_at: 1,
      updated_at: 1,
    }).run()
    const result = await importSplitTools.import_split_finalize.execute(
      { novel_id: NOVEL, synopsis: "一个关于老师与母亲的故事。", genre: "都市" },
      toolCtx(),
    )
    expect(result.output).toContain("【角色同指候选】")
    expect(result.output).toContain("大国母亲")
    expect(result.output).toContain("安香茹")
    expect(allCharacters().some((c) => c.name === "大国母亲")).toBe(true)
  })

  test("提示词契约：同章多称呼只建一张卡、导入整理注入名册与收尾对账", () => {
    expect(cleanerAgent.prompt).toContain("只产出该人物的一张角色卡")
    expect(observerAgent.prompt).toContain("同一人物多称呼规则")
    expect(directorAgent.prompt).toContain("把结果原文附入子代理 prompt")
    expect(directorAgent.prompt).toContain("扫描全书角色同指候选")
    expect(directorAgent.prompt).toContain("若 finalize 输出【角色同指候选】")
  })
})
