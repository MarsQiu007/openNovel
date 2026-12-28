/**
 * 书籍导入向导纯函数（book-import）：文件名校验与建议书名推导。
 * 独立 .ts 以便单测（app 单测环境无法 import .tsx 组件链）。
 */

/** 支持导入的书稿扩展名（小写比较）。 */
export const IMPORT_SUPPORTED_EXTENSIONS = [".txt", ".md", ".markdown"] as const

/** 按扩展名判断是否支持导入（EPUB/DOCX 等明确走「暂不支持」提示，不进解析）。 */
export function isSupportedImportFileName(filename: string): boolean {
  const lower = filename.toLowerCase()
  return IMPORT_SUPPORTED_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

/** 文件名去扩展名作为建议书名（与服务端 suggestedTitle 口径一致；取不到回退原文件名）。 */
export function importFilenameToTitle(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, "")
  return base.length > 0 ? base : filename
}

/**
 * 导入报告页「AI 整理」建队指令：让 director 创建导入整理工作队列
 * （分章校验 → 逐章纠错/设定/技法单读三产出 → 书籍简介 → 汇总汇报），
 * 持久化推进、断点续跑、挂起恢复；各阶段产出走既有审阅/入库闭环
 * （错别字建议只汇报、设定候选进审阅收件箱、技法 unverified 入库）。
 */
/** AI 拆章建队指令（ai-split-title-first）：director 按预估参考章数建 N+1 队列，路线按建书持久化参数由系统分流。 */
export function buildAiSplitPrompt(input: {
  novelID: string
  title: string
  estimatedChapters: number
  forceSplitRange?: boolean
  splitRange?: { min: number; max: number }
}) {
  const rangeDesc = input.forceSplitRange
    ? `强制按字数范围拆章（[${input.splitRange?.min ?? 2000}, ${input.splitRange?.max ?? 3000}] 字硬区间生效）`
    : "优先按原书真实章题拆分（原书无原书章题时由系统按区间组章兜底）"
  return [
    `小说 ID：${input.novelID}`,
    "",
    `《${input.title}》以 AI 拆章方式导入完成（整书原文已存档，当前无正文章节），请执行 AI 拆章编排（工作队列流程）：`,
    `1. 用 list_chapters 核对该书当前无正文章节；预估参考章数约 ${input.estimatedChapters}（仅作建队工作跟踪参考，路线由系统按建书参数决定）；按预估章数声明「AI 组章」单元（约 ${input.estimatedChapters} 个）与收尾「简介与汇总」单元一个，共 N+1，调用 workrun(action="create", goal=?, items=[...]) 建队；`,
    `2. 拆章路线已由建书参数固定（${rangeDesc}），MUST NOT 自行切换：逐章 claim 后先调 import_split_window 取窗并按 skip_cutter 分流——skip_cutter=true（原书真实章模式）禁止 dispatch @cutter，直接 import_split_extract（只传 window_id）→ dispatch @cleaner 单读清洗并产出 chapter_name；skip_cutter=false（区间组章模式）dispatch @cutter 按窗口 [min, max] 区间选 end_sentence → import_split_extract（window_id、end_sentence、segments）→ dispatch @cleaner 单读清洗并产出 chapter_name；随后设定经 save_novel_settings 先自动入库合并，再调 import_split_commit（title 传 cleaner 的 chapter_name，content 传 fixed_text，执行器优先用原书名、统一补零连续章号并归卷）落章推进游标，技法按学习口径入库，complete_item 并 progress 记录；`,
    "3. 只有拆章工具明确返回游标耗尽（remaining_word_count=0 / exhausted=true）时才可把剩余单元跳过；预估不足时由收尾单元继续组章至游标到底，再调 import_split_finalize 落库书籍简介与类型并输出全书汇总（预估/实际章数偏差、修复对照统计、设定入库与合并清单），最后 finish。",
    "",
    "约束：",
    "- 单章组章/清洗失败最多重试 2 次，连续 5 章失败暂停队列并提示检查 cutter/cleaner 模型配置；MUST NOT 静默改用脚本拆分；",
    "- 清洗只修确定性错误（明显错别字、重复行、页眉页脚水印、段落错乱），人名/术语等歧义内容不动；修复后章字数与原章偏差超 10% 拒绝本次修复并降级为仅分段与噪声清理；修复对照写进度笔记；",
    "- 设定信息足够即经 save_novel_settings(settings=[...]) 自动入库合并，不走审阅收件箱；技法经 save_chapter_techniques(chapter_id=落章真实 ID, techniques=cleaner.techniques) 批量入库（证据只传 excerpt 与 annotation），沿用 unverified 口径，同名合并保留既有 status 与 confidence，只针对 rejected 项修正重提。",
  ].join("\n")
}

export function buildImportPipelinePrompt(input: {
  novelID: string
  title: string
  volumeCount: number
  chapterCount: number
}) {
  return [
    `小说 ID：${input.novelID}`,
    "",
    `《${input.title}》刚完成书籍导入（${input.volumeCount} 卷 / ${input.chapterCount} 章），请执行导入后整理编排（工作队列流程）：`,
    "1. 按「导入整理（工作队列）」流程创建导入整理队列：分章结构校验打头，每章一个章节整理单元（纠错→设定→技法，单读三产出），书籍简介生成与汇总汇报殿后；",
    "2. 逐章推进至全部完成，最后产出全书整理汇总（纠错建议分布、设定候选待审数、技法新学/合并/拒绝、分章校验异常与简介确认）。",
    "",
    "约束（与导入整理流程一致）：",
    "- 队列目标写明书名与产出；同会话已有 active 队列时不重复建队，先完成或挂起既有队列；",
    "- 纠错只产出建议清单（章节定位 + 原文/建议对照），禁止直改章节正文，修订走章节审批流；",
    "- 设定/技法抽取走既有审阅与入库闭环（设定审阅收件箱、技法库 unverified），禁止 update_setting / delete_setting 等旁路直改正式设定。",
  ].join("\n")
}
