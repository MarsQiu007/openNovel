import { describe, expect, test } from "bun:test"
import { architectAgent } from "../../src/novel-writer/agents/architect.js"
import { auditorAgent } from "../../src/novel-writer/agents/auditor.js"
import { cleanerAgent } from "../../src/novel-writer/agents/cleaner.js"
import { cutterAgent } from "../../src/novel-writer/agents/cutter.js"
import { directorAgent } from "../../src/novel-writer/agents/director.js"
import { ideatorAgent } from "../../src/novel-writer/agents/ideator.js"
import { insightOrganizerAgent } from "../../src/novel-writer/agents/insight-organizer.js"
import { librarianAgent } from "../../src/novel-writer/agents/librarian.js"
import { observerAgent } from "../../src/novel-writer/agents/observer.js"
import { outlinerAgent } from "../../src/novel-writer/agents/outliner.js"
import { pipelineAgent } from "../../src/novel-writer/agents/pipeline.js"
import { reflectorAgent } from "../../src/novel-writer/agents/reflector.js"
import { researchAgent } from "../../src/novel-writer/agents/research.js"
import { reviserAgent } from "../../src/novel-writer/agents/reviser.js"
import { techniqueCuratorAgent } from "../../src/novel-writer/agents/technique-curator.js"
import { writerAgent } from "../../src/novel-writer/agents/writer.js"
import { WRITING_PLUGIN_TOOL_IDS } from "../../src/novel-writer/agents/permissions.js"
import { createWritingTools } from "./runtime-assembly-helpers.js"

const highImpactTools = [
  "delete_chapter",
  "delete_setting",
  "cascade_execute",
  "accept_pending_setting",
  "merge_pending_settings",
  "resolve_conflict",
  "deduplicate_characters",
  "deduplicate_relationships",
  "update_project_config",
  "repair_split_title_blocks",
]

const writingAgents = [
  directorAgent,
  architectAgent,
  auditorAgent,
  cleanerAgent,
  cutterAgent,
  ideatorAgent,
  insightOrganizerAgent,
  librarianAgent,
  observerAgent,
  outlinerAgent,
  pipelineAgent,
  reflectorAgent,
  researchAgent,
  reviserAgent,
  writerAgent,
  techniqueCuratorAgent,
]

describe("novel-writer agent permissions", () => {
  test("known plugin tool list matches the registered novel-writer tool surface", () => {
    const registered = [...Object.keys(createWritingTools()), "tool_insight"].sort()
    expect([...WRITING_PLUGIN_TOOL_IDS].sort()).toEqual(registered)
  })

  test("marks high-impact director tools as ask and keeps pipeline tools allowed", () => {
    for (const tool of highImpactTools) {
      expect(directorAgent.permission[tool]).toBe("ask")
    }

    // restore_chapter_version 追加新版本而不删除历史，纯可逆操作，直接放行
    expect(directorAgent.permission.restore_chapter_version).toBe("allow")
    // update_chapter 只改标题/状态（错误类别 not_found/param_error/gate_blocked 自带指引），直接放行
    expect(directorAgent.permission.update_chapter).toBe("allow")

    expect(pipelineAgent.permission.read_chapter_content).toBe("allow")
    expect(pipelineAgent.permission.commit_state_delta).toBe("allow")
    expect(pipelineAgent.permission.update_chapter).toBe("allow")
  })

  test("every writing agent declares an explicit effect for every known plugin tool", () => {
    for (const agent of writingAgents) {
      for (const tool of WRITING_PLUGIN_TOOL_IDS) {
        expect(["allow", "ask", "deny"], `${agent.name}.${tool}`).toContain(agent.permission[tool])
      }
    }
  })

  test("limited agents cannot silently invoke destructive or administrative plugin tools", () => {
    for (const agent of writingAgents.filter((agent) => agent.name !== "director")) {
      expect(agent.permission.delete_chapter, agent.name).toBe("deny")
      expect(agent.permission.delete_setting, agent.name).toBe("deny")
      expect(agent.permission.update_project_config, agent.name).toBe("deny")
      expect(agent.permission.tool_insight, agent.name).toBe("deny")
      expect(["ask", "deny"], `${agent.name}.cascade_execute`).toContain(agent.permission.cascade_execute)
    }
  })

  test("role-specific plugin tools remain explicitly allowed", () => {
    expect(architectAgent.permission.save_novel_settings).toBe("allow")
    expect(architectAgent.permission.plan_story_arc).toBe("allow")
    expect(architectAgent.permission.backfill_story_arcs).toBe("allow")
    expect(auditorAgent.permission.check_novel_settings).toBe("allow")
    expect(auditorAgent.permission.submit_chapter_review).toBe("allow")
    expect(ideatorAgent.permission.read_setting).toBe("allow")
    expect(ideatorAgent.permission.save_novel_settings).toBe("deny")
    expect(librarianAgent.permission.memory_search).toBe("allow")
    expect(observerAgent.permission.check_novel_settings).toBe("allow")
    expect(observerAgent.permission.plan_story_arc).toBe("allow")
    expect(observerAgent.permission.record_arc_beat).toBe("allow")
    expect(outlinerAgent.permission.generate_chapter_outline).toBe("allow")
    expect(outlinerAgent.permission.assemble_context_snapshot).toBe("allow")
    expect(pipelineAgent.permission.write_chapter).toBe("allow")
    expect(pipelineAgent.permission.commit_observer_delta).toBe("allow")
    expect(pipelineAgent.permission.submit_chapter_review).toBe("allow")
    expect(reflectorAgent.permission.read_chapter_content).toBe("allow")
    expect(reviserAgent.permission.revise_chapter).toBe("allow")
    expect(researchAgent.permission.browser).toBe("allow")
    expect(researchAgent.permission.write_chapter).toBe("deny")
    expect(writerAgent.permission.write_chapter).toBe("allow")
    expect(writerAgent.permission.manage_characters).toBe("allow")
  })

  test("技法工具权限按角色最小化", () => {
    for (const agent of [writerAgent, reviserAgent]) {
      expect(agent.permission.search_techniques, agent.name).toBe("allow")
      expect(agent.permission.read_technique, agent.name).toBe("allow")
      expect(agent.permission.activate_techniques, agent.name).toBe("allow")
      expect(agent.permission.save_technique, agent.name).toBe("deny")
      expect(agent.permission.verify_technique, agent.name).toBe("deny")
      expect(agent.permission.promote_technique, agent.name).toBe("deny")
    }
    expect(auditorAgent.permission.search_techniques).toBe("allow")
    expect(auditorAgent.permission.read_technique).toBe("allow")
    expect(auditorAgent.permission.record_technique_feedback).toBe("allow")
    expect(auditorAgent.permission.activate_techniques).toBe("deny")
    expect(auditorAgent.permission.confirm_techniques).toBe("deny")
    expect(auditorAgent.permission.save_technique).toBe("deny")
    expect(outlinerAgent.permission.search_techniques).toBe("allow")
    expect(outlinerAgent.permission.read_technique).toBe("allow")
    expect(outlinerAgent.permission.activate_techniques).toBe("deny")
    expect(outlinerAgent.permission.confirm_techniques).toBe("deny")
    expect(pipelineAgent.permission.search_techniques).toBe("allow")
    expect(pipelineAgent.permission.read_technique).toBe("allow")
    expect(pipelineAgent.permission.activate_techniques).toBe("allow")
    expect(pipelineAgent.permission.confirm_techniques).toBe("allow")
    expect(pipelineAgent.permission.save_technique).toBe("deny")
    expect(pipelineAgent.permission.verify_technique).toBe("deny")
    expect(pipelineAgent.permission.promote_technique).toBe("deny")
    expect(directorAgent.permission.search_techniques).toBe("allow")
    expect(directorAgent.permission.read_technique).toBe("allow")
    expect(directorAgent.permission.save_technique).toBe("allow")
  })
  test("browser 工具族仅 research 放行，其余写作 agent 显式 deny", () => {
    // browser deny 必须位于通配 "*" 之后（findLast 取最后匹配），对齐 generate_chapter_outline 先例
    for (const agent of [
      directorAgent,
      architectAgent,
      pipelineAgent,
      writerAgent,
      observerAgent,
      reflectorAgent,
      auditorAgent,
      reviserAgent,
      outlinerAgent,
      librarianAgent,
    ]) {
      expect(agent.permission.browser, agent.name).toBe("deny")
      expect(
        Object.keys(agent.permission).indexOf("browser"),
        agent.name,
      ).toBeGreaterThan(Object.keys(agent.permission).indexOf("*"))
    }
    // ideator 是 "*" deny 的只读 agent，通配已覆盖 browser，无需显式条目
    expect(ideatorAgent.permission["*"]).toBe("deny")
    expect(researchAgent.permission.browser).toBe("allow")
  })

  test("code_mode 仅 director/pipeline 放行，其余写作 agent 显式 deny 或通配覆盖", () => {
    expect(directorAgent.permission.code_mode).toBe("allow")
    expect(pipelineAgent.permission.code_mode).toBe("allow")
    for (const agent of [
      architectAgent,
      auditorAgent,
      librarianAgent,
      observerAgent,
      outlinerAgent,
      reflectorAgent,
      reviserAgent,
      writerAgent,
    ]) {
      expect(agent.permission.code_mode, agent.name).toBe("deny")
      expect(
        Object.keys(agent.permission).indexOf("code_mode"),
        agent.name,
      ).toBeGreaterThan(Object.keys(agent.permission).indexOf("*"))
    }
    // ideator/research 通配 deny 已覆盖 code_mode，无需显式条目
    expect(ideatorAgent.permission["*"]).toBe("deny")
    expect(researchAgent.permission["*"]).toBe("deny")
  })
})
