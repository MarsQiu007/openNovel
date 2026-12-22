/**
 * novel-writer 插件工具权限矩阵辅助。
 *
 * 已知插件工具必须得到显式 allow / ask / deny；"*": "allow" 只保留给内置工具，
 * 不用于隐式授权插件工具。新增插件工具时需同步更新本清单，测试会校验与注册面一致。
 */

export type PermissionEffect = "allow" | "ask" | "deny"

/** 当前 novel-writer 插件注册的已知工具（113 个写作工具 + V2 动态注册的 tool_insight）。 */
export const WRITING_PLUGIN_TOOL_IDS = [
  "accept_pending_setting",
  "activate_techniques",
  "advance_chapter",
  "annotate",
  "assemble_context_snapshot",
  "backfill_story_arcs",
  "batch_accept_pending_settings",
  "begin_writing_batch",
  "cascade_check",
  "cascade_create_tasks",
  "cascade_execute",
  "cascade_list_pending",
  "cascade_rebuild_refs",
  "cascade_resolve",
  "cascade_status",
  "check_continuity",
  "check_novel_settings",
  "check_project_config",
  "check_relationships",
  "check_settings_consistency",
  "commit_observer_delta",
  "commit_state_delta",
  "confirm_techniques",
  "create_relationship",
  "deduplicate_characters",
  "deduplicate_relationships",
  "delete_chapter",
  "delete_setting",
  "description_history",
  "diff_chapter_version",
  "distill_continuation_baseline",
  "editorial_review",
  "evaluate",
  "foreshadow_list",
  "foreshadow_plant",
  "foreshadow_resolve",
  "generate_chapter_outline",
  "generate_master_outline",
  "generate_volume_outline",
  "get_hook_stats",
  "get_writing_batch",
  "impact_plan",
  "impact_semantic_review",
  "import_split_commit",
  "import_split_extract",
  "import_split_finalize",
  "import_split_window",
  "init_novel",
  "lint_settings",
  "list_annotations",
  "list_chapter_reviews",
  "list_chapter_versions",
  "list_chapters",
  "list_cleanup",
  "list_conflicts",
  "list_novels",
  "list_pending_settings",
  "list_settings",
  "list_story_arcs",
  "lookup_closed_threads",
  "lookup_dormant_characters",
  "lookup_past_volumes",
  "manage_characters",
  "memory_lookup",
  "memory_maintenance",
  "memory_search",
  "merge_pending_settings",
  "organize_settings",
  "plan_story_arc",
  "polish_paragraph",
  "promote_technique",
  "propose_cleanup",
  "read_chapter_content",
  "read_chapter_outline",
  "read_chapter_version",
  "read_outline",
  "read_outline_canvas",
  "read_setting",
  "read_technique",
  "read_technique_pool",
  "recall_history",
  "record_arc_beat",
  "record_hook",
  "record_technique_feedback",
  "record_technique_feedback_batch",
  "reject_pending_setting",
  "rename_world_category",
  "repair_chapter_sequence",
  "repair_split_title_blocks",
  "report_annotation_execution",
  "resolve_annotation",
  "resolve_conflict",
  "restore_chapter_version",
  "review_volume",
  "revise_chapter",
  "save_chapter_memory",
  "save_chapter_techniques",
  "save_novel_settings",
  "save_technique",
  "search_chapters",
  "search_settings",
  "search_techniques",
  "submit_chapter_review",
  "tool_insight",
  "update_chapter",
  "update_novel",
  "update_project_config",
  "update_setting",
  "validate_state_delta",
  "verify_technique",
  "volume_rollup",
  "write_chapter",
  "write_outline_canvas",
  "write_world_map_draft",
] as const

export type WritingPluginToolID = (typeof WRITING_PLUGIN_TOOL_IDS)[number]

/**
 * 构造 agent 权限表：内置工具仍由 "*": "allow" 保持原语义，已知插件工具逐项写入显式规则，
 * 未列入 plugins/ask/deny 的已知插件工具默认 deny；无工具或全禁用的内置 agent 可把 base 设为 deny。
 */
export function pluginPermissions(input: {
  plugins?: readonly WritingPluginToolID[]
  ask?: readonly WritingPluginToolID[]
  deny?: readonly WritingPluginToolID[]
  base?: PermissionEffect
  core?: Readonly<Record<string, PermissionEffect>>
}): Record<string, PermissionEffect> {
  const allowed = new Set(input.plugins ?? [])
  const asked = new Set(input.ask ?? [])
  const denied = new Set(input.deny ?? [])
  const plugins = Object.fromEntries(
    WRITING_PLUGIN_TOOL_IDS.map((tool): [WritingPluginToolID, PermissionEffect] => [
      tool,
      denied.has(tool) ? "deny" : asked.has(tool) ? "ask" : allowed.has(tool) ? "allow" : "deny",
    ]),
  )
  return { "*": input.base ?? "allow", ...plugins, ...input.core }
}
