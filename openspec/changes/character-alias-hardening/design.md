# Design

## Context

角色身份解析存在两套写法：已统一的 `resolveCharacterByNameOrAlias` / `resolveCharacterReference`（`character-resolver.ts`、`drift-guards.ts`）与散落在工具/状态提交/候选收件箱的 `WHERE name = ?` 精确匹配。别名机制只有在**所有读写入口**共用同一解析时才能防止重复建档与错误引用；同时，抽取端不约束命名（泛称直接成为 `name`）会持续制造坏数据。

## Decisions

### D1：统一解析入口（P0）

- `state-commit.ts` `case "relationship"`：进入弱关系分流/冲突检测/写库前，用 `bindingView` 的 `resolveCharacterReference` 解析 `char_a_id` / `char_b_id`（UUID → 亲属称谓 → 归一化正式名 → 唯一别名），解析结果用于 `findRelationshipConflicts`、弱关系候选 payload 与写入字段。
- `state-commit.ts` `case "character"` `action="update"`：当 `data.name` 经别名/亲属称谓解析命中当前真实角色（与既有正式名不同且属于 `aliasBindings` / `ambiguousAliases` / `kinshipBindings` / `ambiguousKinshipTerms`）时，不覆盖 `characters.name`；仅当新名与正式名不同且不属于任何别名/称谓时按真正改名处理。
- `setting-review-candidates.ts`：`acceptPendingSetting` 的 character 查重、`mergePendingSettings` 的 character 合并前、`resolveRelationshipCandidateEndpoint` 统一走 `resolveCharacterByNameOrAlias`；接受/合并的新角色保留 payload 中的 `aliases` 写入 `profile`。
- `tools/relationships.ts` `create_relationship` `resolveChar`：UUID 后改用 `resolveCharacterByNameOrAlias`（唯一别名命中返回真实 ID，共享别名报歧义）。
- `tools/characters.ts`：`manage_characters` 真正改名（`nextName !== existing.name`）时把旧正式名写入 `extraAliases`，旧名在正文/章纲/关系描述中继续可解析。

### D2：命名契约与泛称守卫

- 新增 `isGenericAddressTerm(name)`（`character-resolver.ts`）：对 `normalizeCharacterName(name)` 命中内置裸泛称集合（亲属称谓、职业/身份称谓、泛称：母亲、父亲、妈妈、爸爸、儿子、女儿、哥哥、姐姐、老师、医生、掌柜、老板、小二、管家、那人、此人、女子、男子、老人、老者、少年、少女、黑衣人、陌生人等）返回 true。带限定词的「大国母亲」「安老师」「王掌柜」不在集合中，不视为泛称。
- 三处抽取提示词（`cleaner.ts`、`observer.ts`、`director.ts` 快速拆章「单读三产出」）写入同一命名契约：`name` 取本名/全名 > 代号/绰号 > 特定化称谓；裸泛称不得作 `name`；能唯一归属既有角色写 `aliases`，不能归属不建正式角色（候选/待定/忽略）。`observer` 的「name/title 必须与原文逐字一致」收紧为「本名/代号取原文专名」。
- 确定性守卫（防 LLM 不遵守）：`save_novel_settings` / `manage_characters` / 候选接受与合并 / `commitState` character create 在「未解析到既有角色」且 `isGenericAddressTerm(name)` 时拒绝新建正式角色并给出改名/别名指引；若泛称作为唯一别名命中既有角色则照常复用。

### D3：别名感知的检索、守卫与体检

- `tools/settings.ts`：`search_settings` 的 character 分支加载 `profile` 并在 JS 内匹配 `parseCharacterAliases`；`list_settings` 角色行追加 `｜称谓：…`；`check_novel_settings` 单独输出 `  称谓：…` 且 `档案扩展` 不再重复 `aliases=`。
- `drift-guards.ts` `detectKinshipEntityDrift`：判断句内是否使用既有角色名时同时检查该角色 `aliases`；`relationship-context.ts` `selectProtectedRelationships` 增加可选 `characterAliases` 映射参与 `keywordHit`；`continuity-check.ts` `findTicMissings` 同时检查 `aliases`。
- `tools/arcs.ts` `target_character_id` 与 `arc-backfill.ts` `nameToId` 使用别名索引（含正式名与归一化别名）。
- `settings-ops.ts` `check_settings_consistency` 新增 WARN：泛称角色名、多角色共享同一别名、别名撞另一角色正式名；`lint_settings` 同步列出泛称角色名条目。
- 低危：`archive.ts` `lookupDormantCharacters` 同时按别名匹配；`baseline.ts` 角色清单渲染 `称谓：…`；`delete_setting` / `commitState` 删除角色时 `retireFactsForEntityTx` 的 hint 键包含别名。

## Risks / Trade-offs

- [泛称词典误伤正常角色名] → 只匹配「无限定的裸泛称」的归一化后全文相等；带修饰的称谓（大国母亲/安老师/王掌柜）不在词典；命中且能解析到既有角色时仍照常复用。
- [观察者 update 不再改正式名导致真正改名丢失] → 只有 `data.name` 命中别名/称谓时跳过改名；传入全新名字时仍照常更新正式名。
- [别名体检产生噪声] → 仅作为 `check_settings_consistency` / `lint_settings` 的 WARN 提示，不阻断保存、不自动合并。
