# Tasks

## 1. 章题识别原语与关联面

- [x] 1.1 扩展章题/卷题序号模式以接受「第」与数字、数字与量词之间的空白（`第 11 章`、`第 2 卷`）
- [x] 1.2 序列感知标题判定对章号/卷号接续的句读标点章题放行，书首带空白序号与明确标题分隔的标点章题作为起始章题，并保留不接续/无分隔的拒绝；新增供元数据确认场景使用的候选行判定
- [x] 1.3 `cleanText` 段落合并改用序列感知标题判定，带空白序号或带标点的章题行不被并入正文
- [x] 1.4 章号读取、标题残留修复、cleaner 补写标题剥离与 AI 拆章落章名字合成接受空白序号与带标点名字
- [x] 1.5 导入预览令牌解析器版本升到 `book-import-v5`，并同步 HttpApi 练习器 golden `previewToken`

## 2. 回归验证

- [x] 2.1 novel-store 标题单测覆盖空白序号、标点章题按序放行、书首空白序号+分隔与不接续/无分隔拒绝，以及卷题同规则
- [x] 2.2 server 单测覆盖快速拆章「第 11 章 你好，再见」结构解析与无空行时的清洗标题保护
- [x] 2.3 plugin 单测覆盖 AI 拆章取窗/落章保留原书名字，以及章号和标题清理对空白序号、带标点名字的解析
- [x] 2.4 在 `packages/novel-store`、`packages/server`、`packages/plugin` 运行相关聚焦测试与 `bun typecheck`，在 `packages/opennovel` 运行 `bun typecheck` 并核对 golden `previewToken`；对改动文件运行 oxlint，确认通过并检查无新增冗余/无用代码
- [ ] 2.5 人工冒烟：导入含「第 11 章 你好，再见」的书稿，确认快速拆章预览与 AI 拆章窗口/落章标题正确

## Implementation Commits

- `5ed5f9fa83` `fix(novel-store): 章题识别支持序号空白与标题标点`
- `1a924c9725` `fix(novel-store): 书首带空白序号的标点章题也可识别`

## Workflow follow-up

- 用户验收后同步主 specs、补记 Implementation Commits、归档、ff 合入 `main` 并清理分支。
