# Tasks

## 1. 构建期快照

- [x] 1.1 构建脚本生成 changelog 快照 JSON 到 packages/app 静态资源目录（缺失时跳过不阻塞开发构建）

## 2. 应用侧

- [x] 2.1 highlights 数据源改为远端优先、内置快照兜底，复用既有解析与去重
- [x] 2.2 远端失败不产生重复请求风暴（维持一次性加载语义）

## 3. 验证

- [x] 3.1 app 包单测：回退路径、优先级、静默跳过
- [x] 3.2 packages/app 目录 bun typecheck 与 oxlint 通过
- [x] 3.3 桌面端人工冒烟：模拟远端 404 时版本升级弹窗仍能出现

## Implementation Commits

- `bcf9ebfa96` `feat(app): 版本亮点数据源远端优先内置快照兜底`