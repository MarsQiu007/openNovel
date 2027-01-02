# character-alias-resolution Specification

## Purpose

TBD - created by archiving change character-alias-hardening. Update Purpose after archive.

## Requirements

### Requirement: 角色身份解析覆盖全部读写入口

所有按名称引用角色的读写入口 SHALL 共用统一身份解析（UUID → 归一化正式名 → 唯一别名），包括 observer 状态提交的 relationship 端点、候选设定接受/合并与关系候选端点、`create_relationship`、弧光目标与回填、`search_settings`/`list_settings`/`check_novel_settings` 展示与检索、`manage_characters` 改名与审计守卫。通过别名命中既有角色的写入 MUST 复用既有角色 ID 且 MUST NOT 改写其正式名；`manage_characters` 真正改名 SHALL 把旧正式名保留为别名。共享别名 MUST 判歧义，MUST NOT 静默任选或新建角色。

#### Scenario: observer 关系端点用别名解析

- **WHEN** observer 提交 relationship delta，`char_a_id` 为「安老师」（既有角色「安香茹」的别名）、`char_b_id` 为「大国」
- **THEN** 关系写入指向「安香茹」与「大国」的真实角色 ID，冲突检测按解析后 ID 进行

#### Scenario: 别名命中更新不改正式名

- **WHEN** observer 对既有角色「安香茹」提交 action=update 且 `data.name` 为「安老师」
- **THEN** 状态记录归到「安香茹」，其 `characters.name` 仍为「安香茹」，不被覆盖为导出称谓

#### Scenario: 候选接受与合并按别名查重

- **WHEN** 收件箱接受或合并一个 name 为「大国母亲」的角色候选，而本书已有「安香茹」且别名含「大国母亲」
- **THEN** 不新建角色，提示已存在同指角色并走合并/补充别名流程

#### Scenario: 改名保留旧名为别名

- **WHEN** 通过 `manage_characters` 将角色「安香茹」改名为「安如」
- **THEN** 旧名「安香茹」写入该角色 `aliases`，按旧名引用仍可解析到同一角色

### Requirement: 角色命名契约与泛称守卫

角色抽取（AI 拆章 cleaner、observer、快速拆章单读三产出）与建档入口 SHALL 遵循命名契约：角色正式名取本名/全名，或无本名时的代号/绰号，或带限定且可唯一指向的特定化称谓（如「大国母亲」「安老师」）；裸泛称（母亲、父亲、老师、掌柜、那人、女子、老人、少年等）MUST NOT 作为角色正式名。原文只出现泛称时，能唯一归属既有角色 SHALL 写入该角色 `aliases`，不能归属 MUST NOT 新建正式角色（进入候选或忽略）。`save_novel_settings` / `manage_characters` / 候选接受与合并 / observer 状态提交在未解析到既有角色且名称为裸泛称时 SHALL 拒绝建档并给出指引；泛称作为既有角色唯一别名命中时 SHALL 照常复用。

#### Scenario: 拒绝以裸泛称新建角色

- **WHEN** 抽取输出或设定入库试图以 name=「母亲」新建不存在的角色
- **THEN** 建档被拒绝并提示改用本名/代号/特定化称谓或登记为既有角色别名

#### Scenario: 泛称唯一命中既有别名时复用

- **WHEN** 既有角色「安香茹」的 aliases 含「老师」且全书仅此一处，入库引用「老师」
- **THEN** 复用「安香茹」并补充别名，不新建角色

#### Scenario: 特定化称谓可作临时正式名

- **WHEN** 角色尚未出现本名，抽取仅能确认「大国母亲」这一带定语称谓
- **THEN** 允许以「大国母亲」作临时正式名建档，不得改用裸泛称「母亲」

### Requirement: 别名体检与审计守卫别名感知

设定体检 SHALL 报告三类别名问题（仅告警不自动修改）：角色名为裸泛称、多个角色共享同一别名、某角色别名与另一角色正式名冲突。角色漂移守卫与连续性检查 SHALL 识别角色别名：正文使用别名指代绑定角色时 MUST NOT 误报「未使用既有角色名」，正文仅用别名时应照常进行语癖与关系相关性检查。

#### Scenario: 正文使用别名不误报称谓漂移

- **WHEN** 角色「安香茹」别名含「安老师」，正文写「安老师是李四的母亲」
- **THEN** 称谓漂移检查识别「安老师」为该角色称谓，不产生误报

#### Scenario: 体检报告共享别名冲突

- **WHEN** 角色「安香茹」与「周建国」的 aliases 均含「老师」
- **THEN** 设定一致性体检输出共享别名的 WARN，不阻断保存也不自动合并

### Requirement: 角色新增前同指候选分析与写入守卫

所有新增角色入口（`save_novel_settings`、`manage_characters`、候选收件箱接受/合并、observer 状态提交）SHALL 在名称/别名解析未命中后，对候选角色与既有角色做确定性同指候选分析：描述含「本名/原名/即/也就是」同指线索、共享别名、描述互提、名称包含+描述互证、排他关系重叠（同一对象+同一亲属/婚恋关系类型）、限定称谓匹配（如「大国母亲」「安老师」）。强信号（描述含「本名/原名/即/也就是」同指线索并提及对方）命中 SHALL 阻止直接新建并返回疑似同指候选与建议（复用正式名写入 aliases 或走合并）；弱信号（共享别名、描述互提、名称包含+描述互证、排他关系重叠、限定称谓匹配）命中 MAY 允许新建但 SHALL 在工具输出/候选状态中提示疑似同指；无命中才正常建档。全流程 MUST NOT 自动合并角色。

#### Scenario: 新建异名角色命中强同指线索被阻断

- **WHEN** 本书已有「安香茹」，传入新角色「大国母亲」且描述写明「本名安香茹，大国的母亲」
- **THEN** 新增被拒绝并提示疑似同指「安香茹」，建议复用正式名并把「大国母亲」写入 aliases

#### Scenario: 限定称谓或关系重叠产生疑似同指提示

- **WHEN** 本书已有「安香茹」（与「大国」有母子关系）与「大国」，传入新角色「大国母亲」
- **THEN** 工具输出提示「大国母亲」疑似与「安香茹」同指（限定称谓/关系重叠），按既有规则继续处理并提醒确认

### Requirement: 全书角色同指候选扫描与导入收尾对账

`deduplicate_characters` 的疑似同指候选报告 SHALL 覆盖共享别名、描述互提、名称包含+描述互证、排他关系重叠与限定称谓等信号（仅报告，不自动合并）。AI 拆章收尾（`import_split_finalize`）SHALL 扫描全书角色并输出《角色同指候选》段，供汇总与用户确认；导入整理收尾 SHALL 调用 `deduplicate_characters(dry_run=true)` 汇报候选。

#### Scenario: 导入收尾报告异名同指候选

- **WHEN** AI 拆章完成收尾，库中存在「安香茹」「大国母亲」「安老师」三张独立角色卡
- **THEN** `import_split_finalize` 输出【角色同指候选】列出疑似同指组，不自动合并，提示确认后使用显式合并

### Requirement: 抽取端同人规则与导入名册注入

AI 拆章 cleaner 与 observer 提示词 SHALL 明确：同一人物出现多个称呼时只产出一张角色卡（正式名做 name，其余称呼写 aliases）；快速拆章导入整理的单读子代理 dispatch 前 SHALL 附上本书已有角色名册（含称谓），确保跨章抽取复用正式名。

#### Scenario: 同章多个称呼只建一张卡

- **WHEN** 同一章正文同时出现「安香茹」和「安老师」且是同一人物
- **THEN** cleaner 只输出一张角色卡（name=安香茹，aliases 含「安老师」），不拆成两张
