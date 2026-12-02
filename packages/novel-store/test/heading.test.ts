/**
 * 行级标题判定测试：序列感知匹配器（含 ？！ 真章题按章号接续放行）。
 */
import { describe, test, expect } from "bun:test"
import { makeHeadingLineMatcher, matchHeadingLine } from "../src/heading.js"

describe("makeHeadingLineMatcher", () => {
  test("无标点章题行按原规则识别并推进章序", () => {
    const matchLine = makeHeadingLineMatcher()
    expect(matchLine("第七章 U盘")?.kind).toBe("chapter")
    expect(matchLine("他打开了U盘。")).toBeNull()
    expect(matchLine("第九章 各怀鬼胎")?.number).toBe(9)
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

  test("含 ？！ 但章号不接续的行拒绝（台词/正文不误判）", () => {
    const matchLine = makeHeadingLineMatcher()
    matchLine("第七章 U盘")
    expect(matchLine("第三章你看了吗？我没看")).toBeNull()
    expect(matchLine("第八章 学习资料？视频？")?.number).toBe(8)
  })

  test("书首允许第 1 章带标点，非首章无序列不放行", () => {
    const first = makeHeadingLineMatcher()
    expect(first("第一章 起点？")?.number).toBe(1)
    const other = makeHeadingLineMatcher()
    expect(other("第八章 学习资料？视频？")).toBeNull()
  })

  test("含 。；，、… 的行一律拒绝", () => {
    const matchLine = makeHeadingLineMatcher()
    matchLine("第七章 U盘")
    expect(matchLine("第八章 学习资料，视频。")).toBeNull()
    expect(matchLine("第八章 学习资料、视频")).toBeNull()
    expect(matchLine("第八章 学习资料…视频")).toBeNull()
  })

  test("stateless matchHeadingLine 对带标点行保持拒绝（原语义不变）", () => {
    expect(matchHeadingLine("第八章 学习资料？视频？")).toBeNull()
    expect(matchHeadingLine("第七章 U盘")?.number).toBe(7)
  })
})
