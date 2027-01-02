# Tasks

## 1. 角色进入 LLM 上下文的链路修复（plugin）

- [x] 1.1 `context.ts` 实现活跃角色并集模型：已有 `active=1` 角色的同时补充无任何状态行的未退场角色（复用排序与 P1 预算/人数约束）；保留 `active=0` 显式非活跃与退场角色的现有排除；补聚焦单测。
- [x] 1.2 `recall.ts` 将章纲/focus 提及过滤改为软优先（被提及角色排前，未提及活跃角色保留在后）；补聚焦单测。
- [x] 1.3 `tools/context-render.ts` 的 `renderSnapshotSection` 增加窄体「角色名单」段（名字 + 称谓 + 标记，排除已退场）；补渲染测试。
- [x] 1.4 `context-source.ts` 增加角色签名 `charactersKey`，角色信息变化时 `renderUpdate` 全量重渲而非仅输出通知；补埋点/渲染测试。
- [x] 1.5 `agents/director.ts` 调整 AI 拆章步骤顺序：设定入库（`save_novel_settings`）先于落章（`import_split_commit`），技法入库保持在落章后；更新提示词测试。

## 2. 验证

- [x] 2.1 运行 `openspec validate character-context-visibility --strict`、`packages/plugin` typecheck、oxlint 与聚焦单测，确认无回归。

## Implementation Commits

- `9c5a6be3fd` `fix(plugin): 角色落入 LLM 上下文的可见性修复`
- `07efef9813` `fix(plugin): 拆章设定入库先于落章写入角色状态`
