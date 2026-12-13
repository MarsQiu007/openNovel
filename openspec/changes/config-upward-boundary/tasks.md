# Tasks

## 1. 向上遍历边界规范化

- [ ] 1.1 先补失败回归测试：`filesystem.test.ts` 覆盖 Windows 混用分隔符下 `findUp` / `up` / `globUp` 不越过 `stop`；`config.test.ts` 覆盖会话目录与项目根分隔符不一致时不因上级 `.novel` 触发自动装配
- [ ] 1.2 `packages/core/src/fs-util.ts`：在 `findUp` / `up` / `globUp` 入口规范化 `start` 与 `stop`，使新增回归用例转绿

## 2. 练习器诊断增强

- [ ] 2.1 `packages/opennovel/test/server/httpapi-exercise/index.ts`：`v2.session.permission.create` 的 `effect` 断言附带实际返回值

## 3. 验证与收尾

- [ ] 3.1 在 `packages/core` 运行 filesystem 与 config 聚焦测试及包内全量 `bun test`、`bun typecheck`，并在仓库根目录对改动文件运行 oxlint；自查无冗余、无用代码引入
- [ ] 3.2 在 `packages/opennovel` 运行 `bun typecheck`、HttpApi 练习器快速区间与完整 `bun run test:httpapi`（coverage / auth / effect），确认本机 Windows 下 `v2.session.permission.create` 全部通过
- [ ] 3.3 收集实现提交写入 `## Implementation Commits`，运行 `openspec validate config-upward-boundary --strict` 并同步 `novel-writer-wiring` 主规格

## Workflow follow-up

- 分支 `config-upward-boundary`，提交带 `OpenSpec-Change: config-upward-boundary` trailer
- 实现提交 → 记录提交 → `openspec validate config-upward-boundary --strict` → 同步 `novel-writer-wiring` 主规格 → 归档 → ff-only 合并 main → 推送并等待 CI 全绿 → 删除本地/远端分支并 prune → 评论并关闭 issue #35
