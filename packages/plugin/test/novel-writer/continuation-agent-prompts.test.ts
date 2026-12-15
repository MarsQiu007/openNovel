/**
 * 导入续写一致性（import-continuation-consistency 第 6 组）：
 * writer 原作风格与人物档案最高优先级总则、pipeline 原样传递与 PASS 快检分档、
 * auditor 风格维度锚点对照与轻量快检档案/文风不跳过契约。
 */
import { describe, test, expect } from "bun:test"
import { writerAgent } from "../../src/novel-writer/agents/writer.js"
import { auditorAgent } from "../../src/novel-writer/agents/auditor.js"
import { pipelineAgent } from "../../src/novel-writer/agents/pipeline.js"

describe("writer 原作风格与人物档案最高优先级总则", () => {
  const prompt = writerAgent.prompt

  test("总则位于 33 条写作规则之前，声明原作风格为最高优先级", () => {
    const generalIdx = prompt.indexOf("## 原作风格与人物档案最高优先级总则")
    const rulesIdx = prompt.indexOf("## 写作规则")
    expect(generalIdx).toBeGreaterThan(-1)
    expect(rulesIdx).toBeGreaterThan(generalIdx)
    expect(prompt).toContain("非空基调、视角、时态、风格规则或文风锚点")
    expect(prompt).toContain("默认网文量化指标自动让位")
    expect(prompt).toContain("对话占比不低于 30%")
    expect(prompt).toContain("每 1000 字至少一个爽点")
    expect(prompt).toContain("MUST NOT 为凑 30% 对话占比或每千字爽点破坏原作腔调")
  })

  test("角色五维档案与代表台词为同级言行硬约束，无风格指南保持默认规则", () => {
    expect(prompt).toContain("人物档案与代表台词是言行硬约束")
    expect(prompt).toContain("与 P5 世界观硬约束同级")
    expect(prompt).toContain("MUST NOT 写成无差别的通用腔或模板化人设")
    expect(prompt).toContain("无风格指南时保持默认")
  })
})

describe("pipeline 写作分派与 PASS 快检分档", () => {
  const prompt = pipelineAgent.prompt

  test("步骤 3 要求原样传递风格指南、文风锚点、角色档案与代表台词", () => {
    expect(prompt).toContain("必须原样传递快照中的风格指南段")
    expect(prompt).toContain("风格规则与「文风锚点」段、活跃角色五维档案与代表台词")
    expect(prompt).toContain("原作风格优先于默认网文量化指标")
  })

  test("步骤 4 PASS 分支区分有基线书 16 维快检与空白新书 3 维快检", () => {
    expect(prompt).toContain("本轮快检维度：23/24/25 + 1-5 + 6-9 + 28-31（共 16 维）")
    expect(prompt).toContain("本轮快检维度：仅 23/24/25（共 3 维）")
    expect(prompt).toContain("叙事腔调漂移、视角偏移、模板化套话与人物言行偏离")
    expect(prompt).not.toContain("附 deterministic 报告全文，指示 auditor 仅重点跑 23/24/25 这 3 维")
  })

  test("模板插值在运行时已展开，不残留未转义占位符", () => {
    expect(prompt).not.toContain("${FEEDBACK_INTENT_AUDITOR_PROMPT}")
    expect(prompt).not.toContain("${FEEDBACK_INTENT_EXECUTOR_PROMPT}")
  })
})

describe("auditor 风格锚点对照与快检不跳过契约", () => {
  const prompt = auditorAgent.prompt

  test("前置动作读取风格规则与文风锚点作为对照源", () => {
    expect(prompt).toContain("获取 style_guide 的基调、视角、时态、规则")
    expect(prompt).toContain("「文风锚点」原文摘录")
  })

  test("风格维度 28-31 对照 POV、规则与锚点，排除默认网文指标误判", () => {
    expect(prompt).toContain("人称漂移、无过渡的全知跳头或视角越界")
    expect(prompt).toContain("证据须同时引用正文原句与对应风格规则/锚点原文")
    expect(prompt).toContain("MUST NOT 以「每千字爽点不足」「未按四段式配比」等默认商业网文指标判 FAIL/WARN")
    expect(prompt).toContain("MUST NOT 以「对话占比不足 30%」等默认指标判 FAIL/WARN")
  })

  test("settings_focus 快检支持两档子集，含角色/风格维度时不得跳过档案与文风核查", () => {
    expect(prompt).toContain("基线快检（16 维）")
    expect(prompt).toContain("空白新书快检（3 维）")
    expect(prompt).toContain("档案与文风不得因快检跳过")
    expect(prompt).toContain("MUST NOT 以快检为由直接标跳过")
  })
})
