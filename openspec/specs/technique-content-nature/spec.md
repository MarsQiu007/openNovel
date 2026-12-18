# 内容性质分级(technique-content-nature)

## Purpose

为写作召回提供书级与章节级的内容性质判定能力：书级由 novels 表 `content_nature` 显式声明列判定（默认 `general`），章节级由调用方 agent 经工具参数给出，并据此对成人技法候选施加双闸门过滤，使成人内容技法只在真正写作成人内容时进入候选。

## Requirements

### Requirement: 书级内容性质显式声明判定
每本书的书级内容性质 SHALL 由 novels 表 `content_nature` 显式列判定（`'general' | 'adult'`，默认 `'general'`），运行时 MUST NOT 以书库技法存在性等被动信号推断。书级性质随显式写入变化（创建声明、检测确认、协议更新），adult 技法的增删不再影响书级判定。读取失败或缺失 MUST 按 `'general'` 从紧回落，不中断写作主流程。

#### Scenario: 显式声明为 adult 的书
- **WHEN** 该书 `content_nature='adult'`（创建声明或检测确认）
- **THEN** 写作召回启用章节级闸门，adult 技法在章节判定为成人时进入候选

#### Scenario: 默认普通书
- **WHEN** 该书 `content_nature='general'`（默认或显式声明）
- **THEN** 即使书库中存在 adult 技法，书级闸门也不放行，adult 技法不进候选

#### Scenario: 读列失败从紧回落
- **WHEN** 读取书级性质失败（数据库异常或行缺失）
- **THEN** 按 `general` 处理，adult 候选不出现，写作流程不中断

### Requirement: 章节级内容性质判断

组装写作上下文以及执行任何 agent 面向的技法检索、读取或激活时，调用方 agent SHALL 通过统一的 `content_nature` 工具参数给出当前章节的内容性质判断（成人/通用）；该参数仅在本书 `content_nature='adult'` 且书库存在 `scope=adult` 技法时影响候选。参数缺失或非法时系统 MUST 按非成人处理（从紧）；判断随当次调用生效，MUST NOT 持久化，且工具执行层 MUST NOT 为此发起额外 LLM 调用；同一章节轮次的快照与后续技法工具 SHALL 使用同一判断值，并由调用方随工具参数传递。

#### Scenario: 成人书中的非成人章节

- **WHEN** 书级性质为 adult 的书正在写作一场战斗章节，调用方判断本章为非成人
- **THEN** 该次快照、检索与激活结果均不含 adult 技法

#### Scenario: 参数未传从紧

- **WHEN** 调用方未传章节内容性质参数（旧提示词、自定义调用方）
- **THEN** 按非成人处理，adult 技法候选不出现

#### Scenario: 纯通用书快速路径

- **WHEN** 书库中不存在任何 adult 技法
- **THEN** 章节参数不影响候选，候选行为与既有完全一致

#### Scenario: 按需检索复用章节判断

- **WHEN** 成人书的成人章节先以 `content_nature="adult"` 完成快照组装，writer 随后以同一判断调用 `search_techniques` 或 `activate_techniques`
- **THEN** 这些工具按同一成人判断放行通过双闸门的技法，不会把同一章节误按通用章节过滤

### Requirement: adult 技法候选双闸门过滤

所有 agent 面向的技法入口——包括上下文快照、`search_techniques`、`read_technique` 与 `activate_techniques`——SHALL 对 `scope=adult` 技法应用同一双闸门：必须同时通过书级闸门（该书 `content_nature='adult'`）与章节闸门（当前章节判断为成人）才允许返回或激活；任一闸门不满足该技法 MUST NOT 进入候选、不得被读取或激活，且不写 shadow 日志。候选池 SHALL 只包含当前书籍库条目，MUST NOT 包含任何全局库条目。

#### Scenario: 通用书召回不到成人技法

- **WHEN** 当前书 `content_nature='general'` 进入写作流水线并调用任一 agent 技法工具
- **THEN** 快照、搜索、读取与激活结果均不含任何 `scope=adult` 技法

#### Scenario: 成人书的成人章节双源可见

- **WHEN** 当前书 `content_nature='adult'` 的当前章节判断为成人
- **THEN** 通过双闸门的受限分级技法可在快照、搜索、读取与激活入口出现，且候选只来自当前书籍库

#### Scenario: 闸门不波及全局技法

- **WHEN** 旧全局库已完成退役清理，任何书在任意章节检索候选
- **THEN** 候选结果不因旧全局库条目存在或内容性质闸门产生额外变化
