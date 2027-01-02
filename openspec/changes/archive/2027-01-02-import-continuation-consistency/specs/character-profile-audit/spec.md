# Spec Delta

## MODIFIED Requirements

### Requirement: LLM 审计档案对照

auditor 深度审计 SHALL 逐角色对照档案：维度「外貌描述」的判定 SHALL 引用档案 appearance 与正文描写比对，维度「性格一致」的判定 SHALL 引用档案 speech/tone/personality 及代表台词校验言行与对话；档案行经既有设定检查工具返回获取，审计指示 SHALL 要求档案非空时以其为对照源。档案为空的角色 SHALL 按既有方式仅凭 description 审计。设定聚焦轻量审计与流水线快检只要包含角色维度，SHALL 同样执行档案对照，MUST NOT 以快检为由跳过。

#### Scenario: 深度审计引用档案判定

- **WHEN** auditor 执行全量审计且某活跃角色档案 speech/tone 非空
- **THEN** 审计指示要求其对话判定引用该档案的说话习惯与语气，违反时「性格一致」维度可记 FAIL/WARN

#### Scenario: 轻量模式同样生效

- **WHEN** auditor 以设定聚焦模式审计（含角色连续性维度子集）
- **THEN** 档案对照指示在角色维度子集内同样生效

#### Scenario: 快检模式不得跳过档案对照

- **WHEN** 流水线因确定性检查 PASS 而触发 auditor 快检，且本章出场角色档案含 speech/tone
- **THEN** auditor 仍逐角色核对说话习惯与语气，发现通用腔或语癖丢失时给出 WARN 或 FAIL，而非直接标记跳过

## ADDED Requirements

### Requirement: 确定性 PASS 快检覆盖角色关系与文风维度

写作流水线在确定性检查返回 PASS 时，若本书存在非空风格指南或任一角色档案非空，auditor 快检 SHALL 在既有世界观规则维度之外，同步核查角色一致性、关系一致性及叙事视角/语言风格/节奏/描写密度维度，MUST NOT 将全部角色与文风维度直接标记为「跳过」。语言风格核查 SHALL 对照风格规则与文风锚点识别叙事腔调漂移、视角偏移及模板化套话；仅有世界观设定且无任何风格指南与角色档案的新书，可保持原有三维快检。

#### Scenario: 有基线的书 PASS 后仍审人物与文风

- **WHEN** 已完成续写基线的导入书生成新章，确定性检查返回 PASS
- **THEN** auditor 快检仍输出角色一致性、关系一致性与语言风格维度的实际判定，而非全部标为跳过

#### Scenario: 检出文风漂移进入修订闭环

- **WHEN** 原作风格为冷峻克制，新章却出现大量夸张感叹、模板化打脸旁白或视角跳变
- **THEN** auditor 在语言风格或叙事视角维度给出 FAIL/WARN 并附正文证据，流水线按既有路径进入修订

#### Scenario: 空白新书保持轻量快检

- **WHEN** 既无风格指南也无任何角色档案的新书确定性检查返回 PASS
- **THEN** auditor 快检保持既有世界观三维聚焦，不增加额外审计开销
