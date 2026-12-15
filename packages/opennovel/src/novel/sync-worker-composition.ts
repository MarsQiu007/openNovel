/**
 * serve 组合层 — 把 Provider 模型解析与 plugin 章节重建/全书续写基线实现接入同步 worker。
 *
 * handler 注册时不解析模型；每次消费任务都重新读取默认模型，用户中途更换配置后
 * 下一章任务会使用新模型。灵魂同样按任务现读（小说优先、全局兜底），读取失败
 * 按未设置降级，不阻断重建。
 */
import { generateText } from "ai"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { readFile } from "fs/promises"
import path from "path"
import { Global } from "@opennovel-ai/core/global"
import {
  BOOK_BASELINE_ENTITY,
  BOOK_BASELINE_FIELD,
  TECHNIQUE_SCOPE_FIELD,
  enqueueManualEditSync,
  getDb,
  getSoul,
  NovelTable,
} from "@opennovel-ai/novel-store"
import { chooseSoul } from "@opennovel-ai/plugin/novel-writer/soul"
import { rebuildChapterDerivedData } from "@opennovel-ai/plugin/novel-writer/chapter-rebuild"
import { distillContinuationBaseline, rescopeTechniques } from "@opennovel-ai/plugin/novel-writer/baseline"
import { InstanceRef } from "@/effect/instance-ref"
import { InstanceStore } from "@/project/instance-store"
import { Provider } from "@/provider/provider"
import { registerSyncHandler } from "./manual-edit-sync-worker"

export function registerNovelSyncHandler(
  provider: Provider.Interface,
  store: InstanceStore.Interface,
  configDir: string = Global.Path.config,
): void {
  const withModel = async <T>(directory: string | null | undefined, novelId: string, run: (llm: (prompt: string) => Promise<string>) => Promise<T>): Promise<T> => {
    const ctx = await Effect.runPromise(store.load({ directory: directory ?? process.cwd() }))
    const languageModel = await Effect.runPromise(
      resolveLanguageModel(provider).pipe(Effect.provideService(InstanceRef, ctx)),
    )
    const novelSoul = await getSoul(novelId, directory).catch(() => undefined)
    const globalSoul = await readFile(path.join(configDir, "soul.md"), "utf8").catch(() => "")
    const soul = chooseSoul(novelSoul?.content, globalSoul)
    return run(async (prompt) => {
      const { text } = await generateText({ model: languageModel, system: soul, prompt })
      return text
    })
  }

  registerSyncHandler({
    handleChapterContent: async (directory, novelId, chapterId, fingerprint) => {
      await withModel(directory, novelId, (llm) =>
        rebuildChapterDerivedData(getDb(directory), novelId, chapterId, fingerprint, llm),
      )
    },
    handleBookBaseline: async (directory, novelId, _fingerprint, field, entryId) => {
      const db = getDb(directory)
      const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).get()
      if (!novel) throw new Error(`续写基线目标书籍不存在：${novelId}`)
      await withModel(directory, novelId, async (llm) => {
        if (field !== TECHNIQUE_SCOPE_FIELD) {
          await distillContinuationBaseline(db, novelId, llm)
        }
        const rescope = await rescopeTechniques(db, novelId, llm, { directory })
        if (rescope.remaining > 0) {
          // 单轮最多 5 批，剩余批次以 technique_scope 续排下一轮（不重复触发基线蒸馏），
          // 并保留当前在途条目，避免自我作废导致崩溃恢复语义丢失。
          await enqueueManualEditSync(
            {
              novelId,
              entity: BOOK_BASELINE_ENTITY,
              entityId: novelId,
              field: TECHNIQUE_SCOPE_FIELD,
              category: "creative_fact",
              sourceFingerprint: `rescope:${rescope.remaining}`,
              source: "upgrade",
              preserveEntryId: entryId,
            },
            directory,
          )
        }
      })
    },
  })
}

function resolveLanguageModel(provider: Provider.Interface) {
  return provider
    .defaultModel()
    .pipe(Effect.mapError(() => new Error("无可用语言模型：无法解析默认模型")))
    .pipe(
      Effect.flatMap((modelRef) =>
        provider
          .getModel(modelRef.providerID, modelRef.modelID)
          .pipe(Effect.mapError(() => new Error("无可用语言模型：无法加载模型"))),
      ),
    )
    .pipe(
      Effect.flatMap((model) =>
        provider
          .getLanguage(model)
          .pipe(Effect.mapError(() => new Error("无可用语言模型：无法加载语言模型"))),
      ),
    )
}
