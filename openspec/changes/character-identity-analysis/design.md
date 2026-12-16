# Design

## Context

`character-resolver.ts` 已提供「UUID → 归一化正式名 → 唯一别名」解析与泛称判定；但创建入口在解析未命中后直接新建角色，不做角色信息分析。`state-commit.ts` 的 `deduplicateCharacters` 虽扫描疑似同指候选，但只覆盖描述线索词与名称包含两种信号，且未在导入收尾调用。

## Decisions

### D1：确定性同指候选分析器（`character-identity.ts`）

- `findCharacterIdentityCandidates({ candidate, existing, existingRelationships, candidateRelationships })` 对单个待新增角色与既有角色逐个比对，返回 `{ characterId, characterName, kind, strength, reason }[]`：
  - `strong`（阻断直接新建）：`same_ref_clue`（候选或既有角色描述含「本名/原名/即/也就是」并提及对方）；
  - `weak`（允许新建但输出告警）：`shared_alias`（候选 aliases 已是既有角色名称/别名，共享称谓由解析歧义与体检告警兜底）、`description_mention`（描述提及对方）、`name_containment`（名称包含+描述互证）、`relationship_overlap`（与同一对象有同一类排他关系，仅限亲属/婚恋类型，避免多徒弟/多朋友误报）、`qualified_address`（`大国母亲` 的限定词对应既有角色且存在关系；或 `安老师` 与 `安香茹` 同姓且描述含职业词）。
- `findCharacterPairCandidates(characters, relationships, limit=30)` 复用同一分析器做全书两两扫描，返回去重后的候选列表，供 `deduplicate_characters` 与 `import_split_finalize` 使用。

### D2：写入入口接入方式

- `save_novel_settings`：加载既有关系，并对批内 `relationship` 条目做端点解析得到 `candidateRelationships`；新建角色前运行分析器——strong 推入错误（该条不建档），weak 推入 `warnings` 并附在输出中。
- `manage_characters`：新建分支与真正改名分支同样运行分析器（strong → `param_error` 阻断；weak → 输出告警）。
- 候选收件箱（`acceptPendingSetting` / `mergePendingSettings`）：角色候选建档前运行分析器，strong 返回 `{ ok: false, error }`；weak 不阻断（收件箱本身是人工确认面）。
- `commitState`（observer）：`character` create 解析未命中且非泛称时运行分析器，strong 转入候选区（`enqueueToPending`，`unresolved_reason` 写明疑似同指），不建正式角色；同时把 `data.aliases` 写入新建角色 `profile`。

### D3：导入收尾与提示词

- `import_split_finalize` 在写简介/类型后以 `findCharacterPairCandidates` 扫描全书并追加 `【角色同指候选】` 段（仅报告，不自动合并）；metadata 增加 `identity_candidates` 计数。
- director 提示词：AI 拆章收尾汇总列出 finalize 返回的候选；导入整理收尾汇总前调用 `deduplicate_characters(dry_run=true)`；导入整理单读子代理 dispatch 前附 `check_novel_settings(scope="characters")` 角色名册。
- cleaner / observer 提示词新增「同一人物多个称呼只建一张卡（other names → aliases）」。

## Risks / Trade-offs

- [weak 候选误报造成噪声] → weak 仅告警不阻断，且排他关系重叠只对亲属/婚恋类型启用；强信号仅保留共享别名与明确「本名/原名」线索。
- [导入收尾对账增加角色两两比对开销] → 纯内存确定性比对，限制候选上限 30，对百人级角色表开销可忽略。
