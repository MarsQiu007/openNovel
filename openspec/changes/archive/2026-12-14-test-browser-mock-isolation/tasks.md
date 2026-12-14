# Tasks

## 1. 修复浏览器单测 mock 隔离

- [x] 1.1 在 `packages/app/test-browser/novel-queries-reconcile.test.ts` 的 `mock.module` 中展开原始模块导出，保留测试覆盖字段
- [x] 1.2 以 `novel-queries-reconcile.test.ts` 在前的顺序运行 `./test-browser` 子集与完整 `./test-browser` 套件，确认零链接错误、全部通过
- [ ] 1.3 提交并推送，确认 GitHub Actions `generate`、`typecheck`、`test`、`CodeQL` 全部通过，归档提案并同步 `main`
