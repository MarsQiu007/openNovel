/**
 * 技法链路 prompt 对齐测试：工具输出、pipeline、writer/reviser/auditor/outliner 与 director
 * 的段落名、字段和触发条件必须一致，避免单侧改名造成链路静默断裂。
 */

import { describe, test, expect } from "bun:test"
import { pipelineAgent } from "../../src/novel-writer/agents/pipeline.js"
import { writerAgent } from "../../src/novel-writer/agents/writer.js"
import { reviserAgent } from "../../src/novel-writer/agents/reviser.js"
import { auditorAgent } from "../../src/novel-writer/agents/auditor.js"
import { outlinerAgent } from "../../src/novel-writer/agents/outliner.js"
import { directorAgent } from "../../src/novel-writer/agents/director.js"
import { formatTechniquesForShadow } from "../../src/novel-writer/technique-inject.js"

describe("技法链路 prompt 对齐", () => {
  test("pipeline 步骤 2.5 引用的指导/池/候选段落名与快照输出标题一致", () => {
    expect(pipelineAgent.prompt).toContain("═══ 写作技法指导（已激活，可交付 writer/reviser）")
    expect(pipelineAgent.prompt).toContain("═══ 技法池摘要")
    expect(pipelineAgent.prompt).toContain("═══ 技法候选")
  })

  test("pipeline 步骤 2.5 引用的候选行格式与 formatTechniquesForShadow 输出一致", () => {
    const lines = formatTechniquesForShadow([
      {
        entry: {
          id: "tech_x",
          name: "测试技法",
          principle: "",
          instruction: "指令",
          sceneTypes: ["dialogue"],
          level: "paragraph",
          evidence: [],
          commonMisuse: "",
          confidence: 0.8,
          status: "verified",
          scope: "general",
          embedding: null,
          usageCount: 0,
          lastUsedAt: null,
          createdAt: 0,
          updatedAt: 0,
        },
        matchScore: 0.8,
      },
    ])
    expect(lines[0]).toMatch(/^- \[tech_x\] 测试技法（置信度:0\.80）：指令$/)
    expect(pipelineAgent.prompt).toContain("- [技法ID] 名称（置信度:x.xx｜匹配原因｜适用：...）：指令")
  })

  test("pipeline → auditor 的 retrieved_techniques 字段与 auditor 反馈指令一致", () => {
    expect(pipelineAgent.prompt).toContain("retrieved_techniques")
    expect(pipelineAgent.prompt).toContain("`id`、`name`、`instruction`、`source`")
    expect(auditorAgent.prompt).toContain("retrieved_techniques")
    expect(auditorAgent.prompt).toContain("record_technique_feedback")
    expect(auditorAgent.prompt).toContain("technique_id")
    expect(auditorAgent.prompt).toContain("was_used")
    expect(auditorAgent.prompt).toContain('source="active"')
    expect(auditorAgent.prompt).toContain('source="shadow_candidate"')
  })
})

describe("技法学习与查询 prompt 对齐（director）", () => {
  test("director 提示词包含学习触发示例与范围确认", () => {
    expect(directorAgent.prompt).toContain("来学习这本书籍的写作技巧")
    expect(directorAgent.prompt).toContain("默认整本学习")
    expect(directorAgent.prompt).toContain("只处理该章")
    expect(directorAgent.prompt).toContain("MUST NOT 触发本流程")
  })

  test("director 提示词包含检索元数据与合并判断步骤", () => {
    const prompt = directorAgent.prompt
    expect(prompt).toContain("when_to_use")
    expect(prompt).toContain("problem_tags")
    expect(prompt).toContain("search_techniques(query=...")
    expect(prompt).toContain("merge_target_id")
    expect(prompt).toContain("不得改动已有条目的 status 与 confidence")
  })

  test("director 提示词包含逐章报告与完成汇总格式", () => {
    const prompt = directorAgent.prompt
    expect(prompt).toContain("新学 N 条、合并 M 条、拒绝 K 条")
    expect(prompt).toContain("完成汇总")
    expect(prompt).toContain("被拒绝候选及原因")
  })

  test("director 工具表登记检索、读取与兼容激活入口", () => {
    const prompt = directorAgent.prompt
    expect(prompt).toContain("save_technique")
    expect(prompt).toContain("search_techniques")
    expect(prompt).toContain("read_technique")
    expect(prompt).toContain("activate_techniques")
    expect(prompt).toContain("confirm_techniques")
  })

  test("director 具备技法评审、作者确认转正与固化的对话流程", () => {
    const prompt = directorAgent.prompt
    expect(prompt).toContain("verify_technique")
    expect(prompt).toContain("promote_technique")
    expect(prompt).toContain("看看我的技法库")
    expect(prompt).toContain("作者明确确认后调用")
    expect(prompt).toContain("MUST NOT 因置信度高、反馈好或使用次数多而自行转正或固化")
    expect(prompt).toContain("确认该技法为 verified")
  })

  test("通用技法存疑口径统一为 general", () => {
    expect(directorAgent.prompt).toContain("通用写法或判断存疑一律标 general")
    expect(directorAgent.prompt).not.toContain("拿不准一律标 adult")
  })
})

describe("技法召回评估 prompt 对齐（pipeline）", () => {
  test("注入开启时：技法池摘要 → curator 精挑 → 校验失败重试/兜底 → 重取快照交付", () => {
    const prompt = pipelineAgent.prompt
    expect(prompt).toContain("technique-curator")
    expect(prompt).toContain("read_technique_pool")
    expect(prompt).toContain('activate_techniques(purpose="draft"')
    expect(prompt).toContain("sections")
    expect(prompt).toContain("fallback: true")
    expect(prompt).toContain("MUST NOT** 把步骤 2 的池摘要快照传给 writer")
    expect(prompt).toContain("active_technique_briefs")
  })

  test("注入开启时 auditor 使用最新激活集合", () => {
    const prompt = pipelineAgent.prompt
    expect(prompt).toContain("active_technique_ids")
    expect(prompt).toContain('source="active"')
    expect(prompt).toContain("未激活候选不进入 auditor 反馈")
    expect(prompt).not.toContain("confirmed_techniques")
    expect(prompt).not.toContain("确认列表（id/名称/指令）替代原候选")
  })

  test("shadow mode 报告候选并全部交给 auditor 反馈", () => {
    const prompt = pipelineAgent.prompt
    expect(prompt).toContain("技法检索(shadow): N 条技法候选")
    expect(prompt).toContain("步骤 4 全部映射为 `retrieved_techniques` 传给 auditor")
    expect(prompt).toContain("不调用 `activate_techniques` / `confirm_techniques`")
  })

  test("writer/reviser/auditor/outliner 提示词体现按需技法纪律", () => {
    for (const agent of [writerAgent, reviserAgent]) {
      expect(agent.prompt).toContain("search_techniques")
      expect(agent.prompt).toContain("read_technique")
      expect(agent.prompt).toContain("activate_techniques")
      expect(agent.prompt).toContain("MUST NOT 出现技法名称")
      expect(agent.prompt).toContain("content_nature")
      expect(agent.prompt).toContain("shadow 模式")
    }
    expect(auditorAgent.prompt).toContain("只包含本轮激活集合")
    expect(auditorAgent.prompt).toContain("MUST NOT 自行激活、检索或添加数组外的技法")
    expect(outlinerAgent.prompt).toContain("purpose=\"outline\"")
    expect(outlinerAgent.prompt).toContain("MUST NOT 调用 `activate_techniques`")
  })
})
