# Tasks

## 1. 同指候选分析器与写时守卫（plugin）

- [x] 1.1 新增 `character-identity.ts`：实现 `findCharacterIdentityCandidates`（strong：共享别名、同指线索；weak：描述互提、名称包含+描述互证、排他关系重叠、限定称谓）与 `findCharacterPairCandidates` 全书两两扫描。
- [x] 1.2 接入 `save_novel_settings`、`manage_characters`（新建/改名）、候选收件箱接受与合并、`commitState` observer 新建：strong 阻断/转候选并给建议，weak 输出告警；`commitState` 新建保存 `data.aliases` 到 profile。
- [x] 1.3 `deduplicate_characters` 候选扫描改用新分析器（关系重叠/共享别名/限定称谓等仅报告信号），补聚焦测试。

## 2. 导入收尾对账与抽取提示词

- [x] 2.1 `import_split_finalize` 输出【角色同指候选】报告；更新 director 提示词（AI 拆章收尾列出候选、导入整理收尾调用 `deduplicate_characters(dry_run=true)`、单读子代理注入角色名册）。
- [x] 2.2 cleaner / observer 提示词补充「同一人物多个称呼只建一张卡、其他称呼写 aliases」。

## 3. 验证

- [x] 3.1 新增 `character-identity-analysis.test.ts` 覆盖上述场景；运行 `openspec validate character-identity-analysis --strict`、`packages/plugin` typecheck / oxlint / 聚焦测试。

## Implementation Commits

- d372113158 feat(plugin): 新增角色同指候选分析、写入守卫与导入收尾对账
