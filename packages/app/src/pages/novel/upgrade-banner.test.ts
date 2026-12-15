import { describe, expect, test } from "bun:test"
import {
  resolveBannerState,
  resolveRetryTargets,
  resolveTaskCount,
  formatUpgradeCostLines,
  formatResumeTime,
  formatEta,
  isWorkerStale,
} from "./upgrade-banner"

describe("resolveBannerState 横幅状态机（run 驱动五态）", () => {
  test("无待执行任务且无活跃 run → 隐藏", () => {
    expect(resolveBannerState({ taskCount: 0, total: 0, synced: 0, failed: 0, running: 0, waitingRetry: 0 })).toBe("hidden")
  })

  test("有待执行任务但无活跃 run → 提示确认", () => {
    expect(resolveBannerState({ taskCount: 3, total: 0, synced: 0, failed: 0, running: 0, waitingRetry: 0 })).toBe("prompt")
  })

  test("有 running 章节 → running 态（优先于 waiting）", () => {
    expect(resolveBannerState({ taskCount: 0, total: 10, synced: 4, failed: 0, running: 1, waitingRetry: 2 })).toBe("running")
  })

  test("无 running 但有 waiting_retry → waiting 态", () => {
    expect(resolveBannerState({ taskCount: 0, total: 10, synced: 4, failed: 0, running: 0, waitingRetry: 2 })).toBe("waiting")
  })

  test("全部成功 → 隐藏（横幅消失）", () => {
    expect(resolveBannerState({ taskCount: 0, total: 10, synced: 10, failed: 0, running: 0, waitingRetry: 0 })).toBe("hidden")
  })

  test("全部处理但有失败 → 展示失败可续跑", () => {
    expect(resolveBannerState({ taskCount: 0, total: 10, synced: 8, failed: 2, running: 0, waitingRetry: 0 })).toBe("done-with-failures")
  })

  test("取消确认不产生任何变更：状态停留在提示", () => {
    expect(resolveBannerState({ taskCount: 2, total: 0, synced: 0, failed: 0, running: 0, waitingRetry: 0 })).toBe("prompt")
  })
})

describe("resolveTaskCount 待执行任务数派生", () => {
  test("状态整体为空按 0 处理", () => {
    expect(resolveTaskCount(undefined)).toBe(0)
  })

  test("负载缺 tasks 字段按 0 处理（异常响应不崩溃）", () => {
    expect(resolveTaskCount({})).toBe(0)
  })

  test("正常负载返回任务数", () => {
    expect(resolveTaskCount({ tasks: ["a", "b", "c"] })).toBe(3)
    expect(resolveTaskCount({ tasks: [] })).toBe(0)
  })
})

describe("resolveRetryTargets 失败重试目标拆分（章节 + 书籍级收尾任务）", () => {
  test("纯章节失败按顺序返回 chapterIds", () => {
    expect(
      resolveRetryTargets(
        [{ entryId: "e1", chapterId: "chapter-1" }, { entryId: "e2", chapterId: "chapter-2" }],
        "novel-1",
      ),
    ).toEqual({ chapterIds: ["chapter-1", "chapter-2"], entryIds: [] })
  })

  test("书籍级收尾失败（chapterId 为 novelID）路由到 entryIds", () => {
    expect(
      resolveRetryTargets([{ entryId: "entry-baseline", chapterId: "novel-1" }], "novel-1"),
    ).toEqual({ chapterIds: [], entryIds: ["entry-baseline"] })
  })

  test("混合失败同时拆分章节与收尾条目，空 ID 项安全跳过", () => {
    expect(
      resolveRetryTargets(
        [
          { chapterId: "" },
          { entryId: "e1", chapterId: "ch-1" },
          { entryId: "e-book", chapterId: "novel-1" },
        ],
        "novel-1",
      ),
    ).toEqual({ chapterIds: ["ch-1"], entryIds: ["e-book"] })
    expect(resolveRetryTargets([], "novel-1")).toEqual({ chapterIds: [], entryIds: [] })
  })
})

describe("Phase 3 收尾状态与成本明细", () => {
  test("baselinePending 在途时即使 total=0 或章节已全部处理也保持 running", () => {
    expect(
      resolveBannerState({ taskCount: 0, total: 0, synced: 0, failed: 0, running: 0, waitingRetry: 0, baselinePending: true }),
    ).toBe("running")
    expect(
      resolveBannerState({ taskCount: 0, total: 3, synced: 3, failed: 0, running: 0, waitingRetry: 0, baselinePending: true }),
    ).toBe("running")
    expect(
      resolveBannerState({ taskCount: 0, total: 3, synced: 2, failed: 1, running: 0, waitingRetry: 0, baselinePending: false }),
    ).toBe("done-with-failures")
  })

  test("成本明细按 aiBaselineCalls / aiTechniqueBatches 条件展示", () => {
    expect(formatUpgradeCostLines({ deterministicTasks: 4, aiChapters: 12 })).toEqual([
      "确定性回填：4 项（免费，秒级完成）",
      "AI 章节重建：约 12 章 × 1 次 observer 调用（重建章节摘要、引用、段摘要与主轴条目）",
    ])
    const lines = formatUpgradeCostLines({
      deterministicTasks: 2,
      aiChapters: 5,
      aiBaselineCalls: 1,
      aiTechniqueBatches: 3,
    })
    expect(lines).toHaveLength(4)
    expect(lines[2]).toContain("续写基线：1 次 AI 调用")
    expect(lines[3]).toContain("技法性质重判：约 3 批")
  })
})

describe("formatResumeTime 恢复时间格式化", () => {
  test("格式化为 HH:mm", () => {
    const d = new Date(2026, 9, 16, 20, 51)
    expect(formatResumeTime(d.getTime())).toBe("20:51")
  })

  test("补零", () => {
    const d = new Date(2026, 9, 16, 8, 5)
    expect(formatResumeTime(d.getTime())).toBe("08:05")
  })
})

describe("formatEta 预计剩余时间格式化", () => {
  test("格式化为「约 N 分钟」", () => {
    expect(formatEta(5 * 60_000)).toBe("约 5 分钟")
    expect(formatEta(90_000)).toBe("约 2 分钟")
  })

  test("最小 1 分钟", () => {
    expect(formatEta(500)).toBe("约 1 分钟")
  })
})

describe("isWorkerStale worker 活性判定", () => {
  test("lastPollAt 为 undefined 时不视为 stale（旧服务端）", () => {
    expect(isWorkerStale(undefined, Date.now())).toBe(false)
  })

  test("10 秒内不视为 stale", () => {
    const now = Date.now()
    expect(isWorkerStale(now - 9_000, now)).toBe(false)
  })

  test("超过 10 秒视为 stale", () => {
    const now = Date.now()
    expect(isWorkerStale(now - 11_000, now)).toBe(true)
  })
})
