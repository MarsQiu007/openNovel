/**
 * 同人异称统一解析测试（import-continuation-consistency 9.1）。
 *
 * 场景：安香茹（正式名）= 大国母亲（亲属称谓）= 安老师（职业称谓）。
 * 覆盖统一解析优先级、共享别名歧义、save_novel_settings 跨批次关系引用、
 * manage_characters 别名合并与防冲突改名、单章状态、全书基线、角色绑定视图与引用召回。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { and, eq } from "drizzle-orm"
import { scanEntityReferences } from "@opennovel-ai/novel-store"
import { countWords } from "@opennovel-ai/schema/schema"
import {
  ChapterTable,
  CharacterStateTable,
  CharacterTable,
  closeDb,
  EntityRefTable,
  getDb,
  mergeCharacterAliases,
  NovelArchiveTable,
  NovelTable,
  normalizeCharacterName,
  parseCharacterAliases,
  parseCharacterProfile,
  RelationshipTable,
  serializeCharacterProfile,
} from "../../src/novel-writer/session-store.js"
import {
  buildCharacterNameAliasIndex,
  collectIncomingAliases,
  resolveCharacterByNameOrAlias,
} from "../../src/novel-writer/character-resolver.js"
import { persistChapterMemoryTx } from "../../src/novel-writer/chapter-memory.js"
import { applyContinuationBaseline } from "../../src/novel-writer/baseline.js"
import { buildCharacterBindingView, loadCharacterBindingView, resolveCharacterReference } from "../../src/novel-writer/drift-guards.js"
import { formatSnapshotToolOutput } from "../../src/novel-writer/context.js"
import { extractMentionedEntities } from "../../src/novel-writer/recall.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { parseCleanerOutput } from "../../src/novel-writer/cleaner-contract.js"
import { directorAgent } from "../../src/novel-writer/agents/director.js"
import { cleanerAgent } from "../../src/novel-writer/agents/cleaner.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL_ID = "novel-alias"
let projectDir: string
let db: ReturnType<typeof getDb>

beforeEach(() => {
  projectDir = join(tmpdir(), "char-alias-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  db = getDb(projectDir)
  db.insert(NovelTable).values({ id: NOVEL_ID, title: "异称测试书", genre: "现实", synopsis: "" }).run()
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件句柄延迟释放
  }
})

function metaRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return { ...value }
  throw new Error("工具返回 metadata 不是对象")
}

function toolCtx() {
  return createToolContext(projectDir, { sessionID: "ses-alias", agent: "architect" })
}

async function seedAnXiangru() {
  const id = "11111111-1111-4111-8111-111111111111"
  db.insert(CharacterTable).values({
    id,
    novel_id: NOVEL_ID,
    name: "安香茹",
    role: "主角",
    description: "大国的母亲，中学语文老师，性格温和坚韧。",
    profile: serializeCharacterProfile(
      mergeCharacterAliases({ speech: "语速平缓，引经据典" }, "安香茹", ["大国母亲", "安老师"]),
    ),
  }).run()
  return id
}

function allCharacters() {
  return db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()
}

describe("normalizeCharacterName / 档案别名读写", () => {
  test("去除首尾空白、成对引号书名号并折叠连续空白", () => {
    expect(normalizeCharacterName("  安老师 ")).toBe("安老师")
    expect(normalizeCharacterName("「安香茹」")).toBe("安香茹")
    expect(normalizeCharacterName("《大国母亲》")).toBe("大国母亲")
    expect(normalizeCharacterName("安  香  茹")).toBe("安 香 茹")
  })

  test("mergeCharacterAliases 保留既有维度与扩展，剔除正式名与重复项", () => {
    const base = { personality: "温和", extensions: { 代表台词: "「快回家吃饭。」", aliases: "安老师" } }
    const merged = mergeCharacterAliases(base, "安香茹", ["安香茹", " 大国母亲 ", "安老师", ""])
    expect(merged.personality).toBe("温和")
    expect(merged.extensions?.["代表台词"]).toBe("「快回家吃饭。」")
    expect(parseCharacterAliases(merged, "安香茹")).toEqual(["安老师", "大国母亲"])
  })
})

describe("resolveCharacterByNameOrAlias", () => {
  test("UUID → 归一化正式名 → 唯一别名；不做子串猜测", async () => {
    const anId = await seedAnXiangru()
    const rows = allCharacters()
    expect(resolveCharacterByNameOrAlias(rows, anId)).toMatchObject({ status: "resolved", character: { id: anId } })
    expect(resolveCharacterByNameOrAlias(rows, " 「安香茹」 ")).toMatchObject({ status: "resolved", character: { id: anId } })
    expect(resolveCharacterByNameOrAlias(rows, "大国母亲")).toMatchObject({ status: "resolved", character: { id: anId } })
    expect(resolveCharacterByNameOrAlias(rows, " 安老师 ")).toMatchObject({ status: "resolved", character: { id: anId } })
    expect(resolveCharacterByNameOrAlias(rows, "大国").status).toBe("not_found")
  })

  test("buildCharacterNameAliasIndex 归一化索引与 collectIncomingAliases 提取", async () => {
    await seedAnXiangru()
    const index = buildCharacterNameAliasIndex(allCharacters())
    expect(index.get("安香茹")).toHaveLength(1)
    expect(index.get("大国母亲")).toEqual(index.get("安香茹"))
    expect(index.get("安老师")).toEqual(index.get("安香茹"))
    expect(collectIncomingAliases({ aliases: ["安母", "安老师"], profile: { extensions: { 称谓: "大国他妈" } } }))
      .toEqual(["安母", "安老师", "大国他妈"])
  })

  test("共享别名判歧义；正式名优先于他人别名", () => {
    const rows = [
      { id: "a", name: "安香茹", profile: serializeCharacterProfile(mergeCharacterAliases({}, "安香茹", ["老师", "大国母亲"])) },
      { id: "b", name: "李老师", profile: serializeCharacterProfile(mergeCharacterAliases({}, "李老师", ["老师"])) },
    ]
    expect(resolveCharacterByNameOrAlias(rows, "老师").status).toBe("ambiguous")
    expect(resolveCharacterByNameOrAlias(rows, "大国母亲")).toMatchObject({ status: "resolved", character: { id: "a" } })
    expect(resolveCharacterByNameOrAlias(rows, "李老师")).toMatchObject({ status: "resolved", character: { id: "b" } })
  })
})

describe("save_novel_settings 统一解析与跨批次关系引用", () => {
  function save(settings: Array<{ type: string; data: Record<string, unknown> }>) {
    return createWritingTools().save_novel_settings.execute({ novel_id: NOVEL_ID, settings }, toolCtx())
  }

  test("别名唯一命中复用正式角色，不新建角色行", async () => {
    const anId = await seedAnXiangru()
    const res = await save([{ type: "character", data: { name: " 安老师 ", role: "语文教师", aliases: ["安老师", "大国母亲"] } }])
    expect(res.output).not.toContain("歧义")
    const rows = allCharacters()
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(anId)
    expect(rows[0].name).toBe("安香茹")
    expect(rows[0].role).toBe("语文教师")
    expect(rows[0].description).toContain("大国的母亲")
    expect(parseCharacterAliases(parseCharacterProfile(rows[0].profile), "安香茹")).toEqual(["大国母亲", "安老师"])
  })

  test("跨批次仅提交 relationship 也能解析既有角色（含别名）", async () => {
    const anId = await seedAnXiangru()
    await save([{ type: "character", data: { name: "大国", role: "儿子", description: "安香茹的儿子。" } }])
    const daguo = allCharacters().find((c) => c.name === "大国")!
    const res = await save([
      { type: "relationship", data: { char_a_name: " 安老师 ", char_b_name: "大国", type: "母子", description: "安香茹是大国的母亲" } },
    ])
    expect(res.output).toContain("已保存 1 条设定")
    const rels = db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL_ID)).all()
    expect(rels).toHaveLength(1)
    expect(rels[0]).toMatchObject({ char_a_id: anId, char_b_id: daguo.id, type: "母子" })
  })

  test("共享别名报歧义，不新建也不随机绑定", async () => {
    await save([
      { type: "character", data: { name: "安香茹", aliases: ["老师"] } },
      { type: "character", data: { name: "周建国", aliases: ["老师"] } },
    ])
    const res = await save([{ type: "character", data: { name: "老师", description: "身份不明" } }])
    expect(res.output).toContain("歧义")
    expect(allCharacters()).toHaveLength(2)
  })
})

describe("manage_characters 别名合并", () => {
  test("以别名新增命中既有角色：保留正式名、不抹空描述、登记新称谓", async () => {
    const anId = await seedAnXiangru()
    const res = await createWritingTools().manage_characters.execute(
      { character_id: "", update: JSON.stringify({ novel_id: NOVEL_ID, name: "安老师", aliases: ["大国母亲"] }) },
      toolCtx(),
    )
    expect(res.metadata).toMatchObject({ character_id: anId, merged: true })
    const rows = allCharacters()
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe("安香茹")
    expect(rows[0].description).toContain("大国的母亲")
  })

  test("新建角色支持 aliases；整包替换 profile 保留既有别名；改名为他人别名被拦截", async () => {
    const anId = await seedAnXiangru()
    await createWritingTools().manage_characters.execute(
      {
        character_id: anId,
        update: JSON.stringify({ profile: { personality: "外柔内刚" }, aliases: ["安母"] }),
      },
      toolCtx(),
    )
    let row = allCharacters()[0]
    expect(parseCharacterAliases(parseCharacterProfile(row.profile), "安香茹")).toEqual(["大国母亲", "安老师", "安母"])
    expect(parseCharacterProfile(row.profile).personality).toBe("外柔内刚")

    await expect(
      createWritingTools().manage_characters.execute(
        { character_id: anId, update: JSON.stringify({ name: "大国母亲" }) },
        toolCtx(),
      ),
    ).resolves.toMatchObject({ metadata: { character_id: anId } })
    row = allCharacters()[0]
    expect(row.name).toBe("安香茹")
  })
})

describe("章节记忆 / 全书基线 / 绑定视图 / 引用召回", () => {
  test("persistChapterMemoryTx 通过别名写入正式角色状态", async () => {
    const anId = await seedAnXiangru()
    db.insert(ChapterTable).values({ id: "ch-1", novel_id: NOVEL_ID, title: "第一章", order: 1, content: "安老师走进教室。" }).run()
    const { stateCount } = persistChapterMemoryTx(db, {
      novelId: NOVEL_ID,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterContent: "安老师走进教室。",
      memory: {
        summary: "安老师走进教室开始上课。",
        key_events: [],
        char_changes: [],
        spine: [],
        character_states: [{ name: "安老师", location: "教室", mood: "平静", summary: "开始授课", active: true }],
        profile_clues: [],
        style_clues: [],
      },
    })
    expect(stateCount).toBe(1)
    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, "ch-1")).all()
    expect(states).toHaveLength(1)
    expect(states[0].character_id).toBe(anId)
  })

  test("applyContinuationBaseline 通过别名补齐档案与末章状态", async () => {
    const anId = await seedAnXiangru()
    db.insert(ChapterTable).values({ id: "ch-1", novel_id: NOVEL_ID, title: "第一章", order: 1, content: "下课铃响了。" }).run()
    const result = applyContinuationBaseline(
      db,
      NOVEL_ID,
      JSON.stringify({
        style: { tone: "平实", pov: "第三人称", tense: "过去时", rules: {}, anchors: [] },
        characters: [{ name: "安老师", appearance: "戴细框眼镜", quote: "" }],
        final_states: [{ name: "大国母亲", location: "家中", mood: "欣慰", summary: "准备晚饭", active: true }],
      }),
      { lastChapterId: "ch-1", lastChapterOrder: 1, missingSummaryChapters: [], sourceFingerprint: "fp" },
    )
    expect(result.charactersUpdated).toBe(1)
    expect(result.finalStatesWritten).toBe(1)
    const row = allCharacters()[0]
    expect(row.id).toBe(anId)
    expect(parseCharacterProfile(row.profile).appearance).toBe("戴细框眼镜")
    expect(parseCharacterProfile(row.profile).speech).toBe("语速平缓，引经据典")
    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.character_id, anId)).all()
    expect(states).toHaveLength(1)
    expect(states[0].location).toBe("家中")
  })

  test("角色绑定视图：别名命中章纲相关、唯一别名解析、共享别名不解析", async () => {
    const anId = await seedAnXiangru()
    const view = buildCharacterBindingView({
      characters: allCharacters(),
      activeCharacterIds: [],
      relatedText: "章纲：安老师走进教室。",
      relationships: [],
      protectedRelationships: [],
    })
    expect(view.characters[0]).toMatchObject({ id: anId, outlineRelevant: true, aliases: ["大国母亲", "安老师"] })
    expect(resolveCharacterReference(view, { entityId: "", name: " 安老师 " })).toEqual({
      status: "resolved",
      characterId: anId,
      characterName: "安香茹",
    })

    const shared = buildCharacterBindingView({
      characters: [
        { id: "a", name: "安香茹", aliases: ["老师"] },
        { id: "b", name: "周建国", aliases: ["老师"] },
      ],
      activeCharacterIds: [],
      relatedText: "",
      relationships: [],
      protectedRelationships: [],
    })
    expect(shared.ambiguousAliases).toContain("老师")
    expect(resolveCharacterReference(shared, { entityId: "", name: "老师" }).status).toBe("unresolved")
  })

  test("entity_refs 与 P1 提及抽取识别称谓别名且同角色去重", async () => {
    const anId = await seedAnXiangru()
    db.insert(ChapterTable).values({ id: "ch-1", novel_id: NOVEL_ID, title: "第一章", order: 1, content: "安香茹出门。安老师走进教室，学生们起身问好。" }).run()
    const count = await scanEntityReferences(db, NOVEL_ID, "chapter", "ch-1", "content", "安香茹出门。安老师走进教室，学生们起身问好。")
    expect(count).toBe(1)
    const refs = db.select().from(EntityRefTable).where(and(eq(EntityRefTable.source_id, "ch-1"), eq(EntityRefTable.target_id, anId))).all()
    expect(refs).toHaveLength(1)

    const mentioned = await extractMentionedEntities(db, NOVEL_ID, "本章安老师家访，大国母亲准备晚饭。")
    expect(mentioned.characterIds).toEqual([anId])
  })
})

describe("9.2 拆章角色名册与同指归并", () => {
  async function setupArchive(text: string) {
    const archivePath = ".opennovel/sources/" + NOVEL_ID + ".txt"
    mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
    writeFileSync(join(projectDir, archivePath), text, "utf8")
    db.insert(NovelArchiveTable).values({
      id: "archive-alias",
      novel_id: NOVEL_ID,
      content_hash: "hash-alias",
      encoding: "utf-8",
      word_count: countWords(text),
      file_path: archivePath,
      split_cursor: 0,
      force_split_range: 1,
      split_min_words: 2000,
      split_max_words: 3000,
      created_at: 1,
      updated_at: 1,
    }).run()
  }

  async function extractTail(endSentence: number) {
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const windowId = String(metaRecord(win.metadata).window_id)
    return importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: windowId, end_sentence: endSentence },
      toolCtx(),
    )
  }

  test("import_split_extract 输出角色名册，且遵守 60 人 / 2000 字硬上限", async () => {
    await seedAnXiangru()
    for (let i = 0; i < 79; i++) {
      db.insert(CharacterTable).values({
        id: `char-bulk-${i}`,
        novel_id: NOVEL_ID,
        name: `配角${i}`,
        role: "配角",
        description: "这是一段用于撑爆名册预算的超长背景描述。".repeat(30),
        created_at: Date.now() + 1000 + i,
      }).run()
    }
    await setupArchive("安老师推开门。大国母亲放下书包。")
    const res = await extractTail(2)
    const rosterStart = res.output.indexOf("【本书已有角色名册】")
    expect(rosterStart).toBeGreaterThan(0)
    const roster = res.output.slice(rosterStart)
    expect(roster.length).toBeLessThanOrEqual(2200)
    const rosterLines = roster.split("\n").filter((l) => l.startsWith("- "))
    expect(rosterLines.length).toBeLessThanOrEqual(60)
    expect(rosterLines[0]).toContain("安香茹")
    expect(rosterLines[0]).toContain("称谓：大国母亲、安老师")
    expect(roster).toContain("全书共 80 人")
  })

  test("安香茹 / 大国母亲 / 安老师 拆章全链路归并为同一角色", async () => {
    const anId = await seedAnXiangru()
    db.insert(CharacterTable).values({ id: "char-daguo", novel_id: NOVEL_ID, name: "大国", role: "配角", description: "安香茹的儿子。" }).run()
    const chapterText = "安老师走进教室。大国母亲叮嘱大国按时回家。"
    await setupArchive(chapterText)
    const extracted = await extractTail(2)
    expect(extracted.output).toContain("【本书已有角色名册】")
    const draftId = String(metaRecord(extracted.metadata).draft_id)

    // 模拟 cleaner 按名册复用正式名「安香茹」，新称谓写入 aliases，关系与状态也用正式名
    const cleaned = parseCleanerOutput(
      JSON.stringify({
        fixed_text: chapterText,
        fixes: [],
        settings: [
          { type: "character", data: { name: "安香茹", aliases: ["大国母亲", "安老师"] }, sufficient: true, source_quote: "安老师走进教室。" },
          { type: "relationship", data: { char_a_name: "安香茹", char_b_name: "大国", type: "母子", description: "安香茹是大国的母亲" }, sufficient: true, source_quote: "大国母亲叮嘱大国按时回家。" },
        ],
        chapter_memory: {
          summary: "安香茹来到学校叮嘱大国回家。",
          character_states: [{ name: "安香茹", location: "教室", mood: "关切", summary: "叮嘱儿子", active: true }],
        },
      }),
      { rawWordCount: countWords(chapterText), chapterText, mode: "full" },
    )
    await createWritingTools().save_novel_settings.execute(
      { novel_id: NOVEL_ID, settings: cleaned.settings.map((s) => ({ type: s.type, data: s.data })) },
      toolCtx(),
    )
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: draftId, title: "归并", content: cleaned.fixedText, chapter_memory: cleaned.chapterMemory },
      toolCtx(),
    )

    const names = allCharacters().map((c) => c.name).sort()
    expect(names).toEqual(["大国", "安香茹"])
    const rels = db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL_ID)).all()
    expect(rels).toHaveLength(1)
    expect(rels[0]).toMatchObject({ char_a_id: anId, char_b_id: "char-daguo", type: "母子" })
    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.character_id, anId)).all()
    expect(states).toHaveLength(1)
  })

  test("director 与 cleaner 指引包含名册传递与同指复用契约", () => {
    expect(directorAgent.prompt).toContain("【本书已有角色名册】原文")
    expect(directorAgent.prompt).toContain("MUST NOT 改名或丢弃 aliases")
    expect(cleanerAgent.prompt).toContain("【已有角色名册】")
    expect(cleanerAgent.prompt).toContain("同指复用硬规则")
    expect(cleanerAgent.prompt).toContain("fixed_text 正文仍严格保留原文称谓")
  })
})

describe("快照白名单称谓绑定（9.4）", () => {
  test("唯一别名进入称谓绑定，共享别名进入未解析称谓", async () => {
    // 安香茹与周建国共享别名「老师」→ 唯一别名绑定正式角色，共享别名进入歧义列表
    await seedAnXiangru()
    db.update(CharacterTable).set({ profile: serializeCharacterProfile(mergeCharacterAliases(parseCharacterProfile(allCharacters()[0].profile), "安香茹", ["老师"])) }).where(eq(CharacterTable.name, "安香茹")).run()
    db.insert(CharacterTable).values({
      id: "char-zhou",
      novel_id: NOVEL_ID,
      name: "周建国",
      profile: serializeCharacterProfile(mergeCharacterAliases({}, "周建国", ["老师"])),
      description: "周老师。",
    }).run()
    const view = await loadCharacterBindingView(db, NOVEL_ID, "", [])
    const output = formatSnapshotToolOutput(
      {
        novelTitle: "异称测试书",
        genre: "现实",
        synopsis: "",
        activeCharacters: [],
        departedCharacters: [],
        volumeSummary: null,
        recentChapterSummaries: [],
        segmentSummaries: [],
        plotThreads: [],
        foreshadowing: [],
        activeArcs: [],
        styleGuide: null,
        genreRules: [],
        worldEntries: [],
        volumeList: [],
        relationships: view.relationships,
        protectedRelationships: view.protectedRelationships,
        relationshipContextTruncated: false,
        characterBindingView: view,
        worldEntryIndex: [],
        recalledHistory: [],
        chapterOutline: null,
        prevChapterTail: null,
        targetWordCount: null,
        techniques: [],
      },
      { hooks: [] },
    ).output
    expect(output).toContain("称谓：大国母亲、安老师")
    expect(output).toContain("称谓绑定：大国母亲 → 安香茹；安老师 → 安香茹")
    expect(output).toContain("未解析称谓：老师")
  })
})
