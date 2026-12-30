/**
 * 行级标题判定测试：序列感知匹配器（含序号空白与按章号接续放行的句读标点章题）。
 */
import { describe, test, expect } from "bun:test"
import { makeHeadingLineMatcher, matchHeadingCandidate, matchHeadingLine } from "../src/heading.js"

describe("makeHeadingLineMatcher", () => {
  test("无标点章题行按原规则识别并推进章序", () => {
    const matchLine = makeHeadingLineMatcher()
    expect(matchLine("第七章 U盘")?.kind).toBe("chapter")
    expect(matchLine("他打开了U盘。")).toBeNull()
    expect(matchLine("第九章 各怀鬼胎")?.number).toBe(9)
  })

  test("序号与量词之间的空白不影响章题识别", () => {
    const matchLine = makeHeadingLineMatcher()
    expect(matchLine("第 1 章 起点")?.number).toBe(1)
    expect(matchLine("第   2   章 你好")?.number).toBe(2)
    expect(matchLine(" 第 3 章 空白 环绕 ")?.number).toBe(3)
    expect(matchHeadingLine("第 11 章 你好")).toMatchObject({ kind: "chapter", number: 11 })
  })

  test("含 ？！ 的章题行章号接续时放行", () => {
    const matchLine = makeHeadingLineMatcher()
    expect(matchLine("第七章 U盘")).not.toBeNull()
    const punctuated = matchLine("第八章   学习资料？视频？")
    expect(punctuated?.kind).toBe("chapter")
    expect(punctuated?.number).toBe(8)
    // 放行后章序继续推进
    expect(matchLine("第九章 各怀鬼胎")?.number).toBe(9)
  })

  test("含句读标点的章题行按章号接续放行", () => {
    const matchLine = makeHeadingLineMatcher()
    matchLine("第 10 章 前一章")
    const punctuated = matchLine("第 11 章 你好，再见")
    expect(punctuated).toMatchObject({ kind: "chapter", number: 11, title: "第 11 章 你好，再见" })
    expect(matchLine("第 12 章 学习资料。视频；对话！")?.number).toBe(12)
  })

  test("含句读标点但章号不接续的行拒绝（台词/正文不误判）", () => {
    const matchLine = makeHeadingLineMatcher()
    matchLine("第七章 U盘")
    expect(matchLine("第三章你看了吗？我没看")).toBeNull()
    expect(matchLine("第九章 学习资料，视频。")).toBeNull()
    expect(matchLine("第八章 学习资料？视频？")?.number).toBe(8)
  })

  test("卷题序号空白与标点同样按卷序接续识别", () => {
    const matchLine = makeHeadingLineMatcher()
    expect(matchLine("第 1 卷 风起")?.kind).toBe("volume")
    expect(matchLine("第 2 卷 云涌，雷鸣")).toMatchObject({ kind: "volume", number: 2 })
    const other = makeHeadingLineMatcher()
    expect(other("第 1 卷 风起")).not.toBeNull()
    expect(other("第 3 卷 云涌，雷鸣")).toBeNull()
  })

  test("书首允许第 1 章带标点；带空白序号与标题分隔的标点章题可作为起始章题，其余无序列不放行", () => {
    const first = makeHeadingLineMatcher()
    expect(first("第一章 起点？")?.number).toBe(1)
    const spaced = makeHeadingLineMatcher()
    expect(spaced("第 11 章 你好，再见")?.number).toBe(11)
    expect(spaced("第 12 章 下一章，继续")?.number).toBe(12)
    expect(spaced("第 13 章：再下一章，继续")?.number).toBe(13)
    const noSpaceOrdinal = makeHeadingLineMatcher()
    expect(noSpaceOrdinal("第八章 学习资料？视频？")).toBeNull()
    expect(noSpaceOrdinal("第八章：学习资料？视频？")).toBeNull()
    const noSeparator = makeHeadingLineMatcher()
    expect(noSeparator("第 11 章你好，再见")).toBeNull()
    expect(noSeparator("第三章，他开始行动")).toBeNull()
    expect(noSeparator("第三章你看了吗？我没看")).toBeNull()
  })

  test("stateless matchHeadingLine 对带标点行保持拒绝（原语义不变）", () => {
    expect(matchHeadingLine("第八章 学习资料？视频？")).toBeNull()
    expect(matchHeadingLine("第七章 U盘")?.number).toBe(7)
  })
})

describe("matchHeadingCandidate", () => {
  test("允许标题内标点但仍受行独占长度限制", () => {
    expect(matchHeadingCandidate("第 11 章 你好，再见")?.number).toBe(11)
    expect(matchHeadingCandidate(`第 1 章 ${"长".repeat(40)}`)).toBeNull()
    expect(matchHeadingCandidate("")).toBeNull()
  })
})
