import { describe, expect, mock, test } from "bun:test"
import { createComponent, createRoot } from "solid-js"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import type { ServerNovelChaptersOutput, ServerNovelVolumesOutput } from "@opennovel-ai/client"
import * as realSdkContext from "@/context/sdk"
import * as realServerSdkContext from "@/context/server-sdk"
import * as realNovelClient from "@opennovel-ai/client"

let chaptersPayload: ServerNovelChaptersOutput = []
let volumesPayload: ServerNovelVolumesOutput = []

// 展开原始模块导出，仅覆盖测试所需字段，避免同进程后续加载的测试文件链接缺失导出
mock.module("@/context/sdk", () => ({
  ...realSdkContext,
  useSDK: () => () => ({ directory: "/test/dir" }),
}))
mock.module("@/context/server-sdk", () => ({
  ...realServerSdkContext,
  useServerSDK: () => () => ({ url: "http://127.0.0.1:4096", server: { http: {} } }),
}))
mock.module("@opennovel-ai/client", () => ({
  ...realNovelClient,
  OpenNovel: {
    make: () => ({
      "server.novel": {
        chapters: async () => structuredClone(chaptersPayload),
        volumes: async () => structuredClone(volumesPayload),
      },
    }),
  },
}))

const { useChapters, useVolumes } = await import("@/context/novel-queries")

function chapter(id: string, order: number, title: string, wordCount = 100) {
  return {
    id,
    novelId: "nov-1",
    title,
    order,
    status: "drafting",
    wordCount,
    createdAt: 1,
    updatedAt: 1,
  }
}

describe("章节与卷查询后台刷新引用稳定", () => {
  test("useChapters refetch 复用未变章节引用并更新变化字段", async () => {
    chaptersPayload = [chapter("ch-1", 1, "第一章", 100), chapter("ch-2", 2, "第二章", 200)]
    const client = new QueryClient()

    await new Promise<void>((resolve, reject) => {
      createRoot((dispose) => {
        createComponent(QueryClientProvider, {
          client,
          get children() {
            const query = useChapters(() => "nov-1")
            void (async () => {
              try {
                while (!query.data) await new Promise((r) => setTimeout(r, 10))
                const first = query.data
                expect(first[0]?.title).toBe("第一章")

                chaptersPayload = [chapter("ch-1", 1, "第一章", 100), chapter("ch-2", 2, "第二章（改）", 260), chapter("ch-3", 3, "第三章", 0)]
                await query.refetch()
                const next = query.data!
                expect(next).toHaveLength(3)
                expect(next[0]).toBe(first[0])
                expect(next[1]?.title).toBe("第二章（改）")
                expect(next[1]?.wordCount).toBe(260)
                expect(next[2]?.id).toBe("ch-3")
                dispose()
                resolve()
              } catch (error) {
                dispose()
                reject(error)
              }
            })()
            return null
          },
        })
      })
    })
  })

  test("useVolumes refetch 复用未变卷引用并更新卷名", async () => {
    volumesPayload = [
      { id: "vol-1", novelId: "nov-1", order: 1, title: "第一卷", summary: "", createdAt: 1 },
      { id: "vol-2", novelId: "nov-1", order: 2, title: "第二卷", summary: "", createdAt: 1 },
    ]
    const client = new QueryClient()

    await new Promise<void>((resolve, reject) => {
      createRoot((dispose) => {
        createComponent(QueryClientProvider, {
          client,
          get children() {
            const query = useVolumes(() => "nov-1")
            void (async () => {
              try {
                while (!query.data) await new Promise((r) => setTimeout(r, 10))
                const first = query.data
                volumesPayload = [
                  { id: "vol-1", novelId: "nov-1", order: 1, title: "第一卷", summary: "", createdAt: 1 },
                  { id: "vol-2", novelId: "nov-1", order: 2, title: "第二卷（修订）", summary: "", createdAt: 1 },
                ]
                await query.refetch()
                const next = query.data!
                expect(next[0]).toBe(first[0])
                expect(next[1]?.title).toBe("第二卷（修订）")
                dispose()
                resolve()
              } catch (error) {
                dispose()
                reject(error)
              }
            })()
            return null
          },
        })
      })
    })
  })
})
