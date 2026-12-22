# Spec Delta

## ADDED Requirements

### Requirement: 技法沉淀统一与同类迭代

拆章清洗、对话学习、CLI 提取与种子导入 SHALL 走同一条沉淀管线：入库前按规范化名称与内容相似度在当前书籍库（不含 archived/retired 条目）中查重；名称相同或内容高度相似时 MUST 合并为同一条目的迭代——证据去重追加、问题标签与场景标签取并集、适用时机为空时补齐、指令与原理以更完整的表述替换，且 MUST NOT 降低既有 status 与 confidence；仅无匹配时新建条目。CLI 导入 MUST 同样经过该管线，不得绕过查重直接新建重复条目。

#### Scenario: 拆章入库自动合并相似技法

- **WHEN** 拆章 cleaner 产出的技法与库中已有条目名称相同或内容高度相似
- **THEN** 合并为该条目的一次迭代，不新建重复条目

#### Scenario: 同类迭代累积

- **WHEN** 同一技法经多章学习后再次入库
- **THEN** 证据累积、问题标签与场景标签并集、更完整的指令或原理替换旧值，status 与 confidence 不降级

#### Scenario: CLI 导入同样查重

- **WHEN** CLI 提取或种子导入的某条技法与库内已有条目同名
- **THEN** 合并到已有条目而非新建重复 id

### Requirement: 相似合并显式确认通道

自动相似合并 SHALL 在结果中返回命中方式（`name`/`similarity`）与相似度；调用方可传 `merge_target_id` 显式合并（不受相似阈值限制）或 `force_new` 显式跳过相似合并直接新建；未达合并阈值但达到提示阈值（指令 bigram Jaccard ≥ 0.70 且名称 ≥ 0.40）的相近候选 SHALL 作为 `similar_candidates` 提示（最多 3 条 id/名称/相似度），由调用方决定是否显式合并。`merge_target_id` 与 `force_new` 同时传入 MUST 以参数错误拒绝；`merge_target_id` 成功时 `matched_by` SHALL 为 `explicit`。

#### Scenario: 显式合并目标优先

- **WHEN** 调用方传入 `merge_target_id` 指向某条已有技法
- **THEN** 直接合并到该条目（即使相似度未达自动合并阈值），不新建条目

#### Scenario: 显式拒绝相似合并

- **WHEN** 候选与库中条目相似度达到自动合并阈值但调用方传 `force_new`
- **THEN** 跳过相似合并并新建条目

#### Scenario: 自动相似合并返回命中信息

- **WHEN** 候选通过内容相似度命中并自动合并
- **THEN** 结果返回 matched_by=similarity 与 similarity 分数，便于审计

#### Scenario: 相近未达阈值提示候选

- **WHEN** 候选与库中某条目达到提示阈值但未达自动合并阈值
- **THEN** 新建条目并在结果中返回最多 3 条 similar_candidates 供调用方以 `merge_target_id` 显式确认合并

## MODIFIED Requirements

### Requirement: 同名合并保留已有状态与置信度

同名或高相似技法入库合并时 SHALL 合并证据条目（按 excerpt 去重），且 MUST NOT 降级已有条目的 `status` 与 `confidence`——尤其不得把 `verified` 条目降级为 `unverified`；合并允许保持或提升状态与置信度（例如种子导入的 verified 条目命中已有 unverified 时提升为 verified）。

#### Scenario: 合并证据且保留已验证状态

- **WHEN** 新候选与库中 `verified` 技法同名
- **THEN** 证据合并到已有条目，该条目保持 `verified` 状态与原置信度

#### Scenario: 重复证据不去重失败

- **WHEN** 合并来源的证据与已有证据 excerpt 相同
- **THEN** 证据列表中该 excerpt 只出现一次

#### Scenario: 种子导入提升已有条目

- **WHEN** 种子导入（verified）的技法与库中一条 unverified 技法同名
- **THEN** 合并证据后该条目提升为 verified，confidence 取较高值
