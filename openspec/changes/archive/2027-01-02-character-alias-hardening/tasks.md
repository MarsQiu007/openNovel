# Tasks

## 1. P0：角色引用统一解析与安全修复（plugin）

- [x] 1.1 `state-commit.ts`：observer relationship delta 的 `char_a_id/char_b_id` 经 `bindingView` 解析（UUID→称谓→正式名→唯一别名），解析结果用于冲突检测与写入；character `update` 命中别名/称谓时不覆盖正式名；补聚焦测试。
- [x] 1.2 `setting-review-candidates.ts`：`acceptPendingSetting`、`mergePendingSettings`、`resolveRelationshipCandidateEndpoint` 统一走别名解析，泛称未解析拒绝建档，保留 payload aliases；补聚焦测试。
- [x] 1.3 `tools/relationships.ts` `create_relationship` 的 `resolveChar` 支持唯一别名（共享别名报歧义）；`tools/arcs.ts` / `arc-backfill.ts` 角色引用与名称索引支持别名；补测试。
- [x] 1.4 `tools/characters.ts`：`manage_characters` 真正改名时把旧正式名保留为别名；补测试。

## 2. P1：命名契约、泛称守卫与别名可见性/体检

- [x] 2.1 新增 `isGenericAddressTerm` 泛称判定；`save_novel_settings` / `manage_characters` / 候选接受与合并 / `commitState` 建档前执行泛称守卫（已存在/唯一别名命中照常复用）。
- [x] 2.2 更新 `cleaner.ts`、`observer.ts`、`director.ts`（快速拆章单读三产出）命名契约提示词。
- [x] 2.3 `search_settings` 搜索命中别名；`list_settings` 展示称谓；`check_novel_settings` 单独渲染「称谓：…」；`detectKinshipEntityDrift`、`selectProtectedRelationships`、`findTicMissings` 识别别名；`archive` 休眠角色与 `baseline` 提示词/删除回收包含别名。
- [x] 2.4 `check_settings_consistency` / `lint_settings` 新增泛称角色名、共享别名、别名撞正式名告警（仅报告）。

## 3. 验证

- [x] 3.1 `openspec validate character-alias-hardening --strict`、`packages/plugin` typecheck / oxlint / 全量单测、根 `turbo typecheck`。

## Implementation Commits

- `2223c5acc0` `fix(plugin): 统一角色引用别名解析并加命名契约与泛称守卫`
