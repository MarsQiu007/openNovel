# Spec Delta

## MODIFIED Requirements

### Requirement: 初始化产出档案

architect 创建或完善角色、以及导入续写基线蒸馏补建主要角色档案时，SHALL 按档案 schema 逐维度产出内容；核心维度逐项可由用户要求，SHALL NOT 将可结构化的设定只写进 description 而绕过档案。导入续写基线蒸馏 SHALL 同时为主要角色提取可在原文逐字追溯的代表台词作为言行锚点；对已有非空档案维度的角色，初始化与重跑 SHALL 只补空缺维度，不覆盖既有非空值。

#### Scenario: 新角色建档

- **WHEN** 用户要求创建「左脸有疤、句尾带哼声、外冷内热」的角色
- **THEN** architect 将三项分别落入 appearance、speech、personality 维度并落库，而非拼接进 description

#### Scenario: 导入蒸馏补齐五维与代表台词

- **WHEN** 导入书的主要角色仅有一句话简介，执行续写基线蒸馏
- **THEN** 系统从全书言行线索中提炼 appearance、speech、tone、personality、mannerism 并落库，同时保存可在原文追溯的代表台词

#### Scenario: 蒸馏不覆盖已有档案

- **WHEN** 某角色已由用户填写 speech 维度，续写基线蒸馏产出了不同的 speech 表述
- **THEN** 保留用户填写的 speech，仅补齐其余空缺维度
