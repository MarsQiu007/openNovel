# Tasks

## 1. 导入双模式与整书存档

- [x] 1.1 在 `packages/novel-store` 新增存档元数据表（novelID 唯一、内容哈希、编码、字数、存档时间、拆章游标进度）与随书删除级联；书级 `split_mode` 标记
- [x] 1.2 在 `packages/schema`/`packages/server` 增加导入拆章方式契约；AI 模式 analyze 仅输出预估（章数折算、任务量与 token 量级），不创建章节
- [x] 1.3 AI 模式 apply 建书事务内写存档文件（`.opennovel/sources/<novelID>.txt`，UTF-8 归一）与元数据，文件写失败整体回滚；提供存档读取接口
- [x] 1.4 在 `packages/app` 导入确认页新增拆章方式选择；AI 模式预览展示估算说明（进既有 locale 体系 zh/en/zht）
- [x] 1.5 新增/更新测试：双模式契约、建书即存档、删除级联、无存档书读取返回空、快速模式行为不变（packages/server novel-import-apply 等 246 测试全绿）

## 2. `cutter` 组章 agent 与执行器

- [x] 2.1 新增 `packages/plugin/src/novel-writer/agents/cutter.ts`（subagent）：衔接上下文 + 句流窗口输入契约、结构化输出（endSentence/title/segments/reason）、窗口硬上限、章题行强边界信号
- [x] 2.2 接入既有 `agent.cutter.model` 配置链与继承回落
- [x] 2.3 将句末切分原语（句末集合、引号闭合切点）下沉 `packages/novel-store` 共享模块，`packages/server` 的 novel-import/structure.ts 重构为同一来源
- [x] 2.4 实现确定性执行器工具：句流窗口提取、游标管理（存档元数据持久化）、输出硬校验（句末/引号闭合/单调/非空）、导入语义落章（与 write_chapter 写作门禁分离，标题/正文/分段）、字数软约束提示
- [x] 2.5 新增测试：输出契约解析、非法输出重试与失败计数、硬校验拒绝、游标单调、分段不改正文、章题书强边界落章（import-split-tools 64 测试全绿）

## 3. `cleaner` 清洗修复与设定自动入库

- [x] 3.1 新增 `packages/plugin/src/novel-writer/agents/cleaner.ts`（subagent）：单读全章三产出（修复后全文 + 设定抽取 + 技法候选）契约
- [x] 3.2 实现修复护栏：只修确定性错误、歧义不动、长度突变校验（超 10% 拒绝并降级结构清洗）、修复对照记录
- [x] 3.3 实现设定自动入库与合并（LLM 判断入库/合入，绕过审阅收件箱；技法沿用 save_technique 口径）；入库清单与轨迹入进度
- [x] 3.4 新增测试：三产出契约、护栏拒绝路径、自动入库与合并不重复新建、轨迹记录

## 4. AI 拆章队列

- [x] 4.1 director 编排指令新增 AI 拆章流程：预估 N 个组章单元 + 收尾单元，逐章单元 = 组章 → 清洗 → 写库 → 设定/技法入库；全书提前处理完时剩余单元跳过、预估不足由收尾单元吸收
- [x] 4.2 失败暂停语义：单章重试上限、连续失败熔断暂停并提示检查模型配置；MUST NOT 静默降级规则拆分；断点续跑从游标恢复
- [x] 4.3 收尾单元：基于成品章生成简介（update_novel）与汇总（预估/实际章数偏差、修复对照统计、设定入库与合并清单）
- [x] 4.4 无存档书（存量书与快速拆章书）AI 拆章入口不可用提示；快速导入书的既有 AI 整理流程保持不变
- [x] 4.5 新增/更新队列测试：建队形态、逐章推进、跳过与吸收、熔断暂停、续跑不重复组章

## 5. 验证与收尾

- [x] 5.1 检查未引入同类、冗余、无用代码；契约变更时在 `packages/client` 运行 `bun run generate` 并同步 codemode fixture
- [x] 5.2 受影响包 `bun typecheck` 与 oxlint 通过、`bun test` 全量通过；`packages/opennovel` 运行 `bun run test:httpapi`（至少 coverage 模式）
- [x] 5.3 用实测书籍（2.8 万字无章题 GB18030 TXT）人工冒烟：AI 模式存档可查、逐章组章章界落在叙事单元、分段合理、清洗修复对照可查、设定自动入库与合并、失败暂停续跑可用（另以 90 万字 GB18030 书籍《堕落系统》真实队列冒烟：76 章连续完成组章/清洗/落章/设定/技法/建卷/章题重排，熔断暂停与恢复语义符合预期）
- [x] 5.4 人工验收通过后执行全量回归（turbo typecheck 全量 + 受影响包全量测试），按 Workflow follow-up 完成提交、同步 specs、归档与推送（2026-12-04 全量回归：turbo typecheck 31/31；plugin 1399+隔离复跑全绿；novel-store 351；server 246；core 1452 全绿（工具数断言 99→105 已修）；app 787 通过、27 个 jsxDEV 失败为干净树同现基线；httpapi coverage/auth 全过、effect 模式 permission.create 本机失败经 main 对照复现确认为环境预存问题已立案 issue #35；oxlint 0 error；check:generated 无 diff；合并 main 后 typecheck 31/31 与冲突面聚焦测试全绿）

## Workflow follow-up

- 涉及 schema/server 契约变更时：在 packages/client 运行 `bun run generate` 并同步 codemode fixture（对应任务 5.1）
- 人工冒烟验收通过后：全量回归（turbo typecheck 全量 + 受影响包全量测试 + httpapi 练习器 coverage 模式）→ 记录 Implementation Commits → `openspec validate narrative-unit-split --strict` → 同步主 specs → 归档 → ff 合并 main → CI 全绿确认 → 删除分支

## Implementation Commits

- 394d5950c1 docs(openspec): 建立 narrative-unit-split 提案
- 745754611b docs(openspec): narrative-unit-split 改为双模式逐章组章方案
- cc863c3314 docs(openspec): narrative-unit-split 穷尽式审查修订
- d4501d4cef feat(novel-store): 原文存档元数据与拆章方式标记
- 050702b211 feat(server): 导入拆章方式契约与 AI 模式建书存档
- 43b762b012 feat(app): 导入拆章方式选择与 AI 拆章预估预览
- e330a16d99 feat(novel-store): 句流切分原语下沉共享模块
- aecedda1c1 feat(plugin): 拆章组章 cutter agent 注册与模型配置链接入
- c62f6385e2 refactor(novel-store): 章题行检测原语下沉共享模块
- e1e0cbc0bb feat(plugin): AI 拆章执行器工具与组章结论契约
- bea6a989ea feat(plugin): 拆章清洗 cleaner agent 与清洗结论契约
- f94e1c3039 feat(plugin): director AI 拆章队列编排与熔断恢复语义
- efaca09f13 chore(openspec): narrative-unit-split 勾选收尾校验任务
- aedd7374fb feat(plugin): 拆章窗口原文引号缺陷警示与熔断指引
- fddf373059 fix(app): 导入向导长内容可滚动，底部按钮不再被裁切
- 1da63683a2 fix(plugin): 拆章 cutter/cleaner 在智能体设置中可见可配模型
- 01d3a4eec3 fix(core): 子代理继承父代理生效模型
- 9dc1f13044 fix(app): AI 拆章启动后跳转书籍会话
- d24b929f98 fix(plugin): AI 拆章未耗尽不得误判全书完成
- cece16a8b5 fix(plugin): 拆章落章参数模型可见且 pending 单元可跳过
- 240c3d5dc2 feat(plugin): 拆章字数硬闸门、段落归一与引号配平扩展
- 892f6261c8 fix(plugin): 引号配平容错孤儿右引号不再阻断组章
- a4653d87e4 feat(plugin): 单句 500 字上限识别并自愈超长引号开放
- e5e4b998c2 feat(plugin): 章题由执行器统一编排为第N章加名字
- 18ec82befb feat(plugin): AI 拆章识别卷题行自动建卷归属
- 4310931662 feat(plugin): 裸数字章题识别与纯序号章题拟名合成
- f31b5d5929 feat(plugin): 章题序号按全书连续章序以阿拉伯数字统一重排
- b43ce42e23 feat(plugin): AI 拆章收尾落库简介与类型分类
- 453daf334c refactor(plugin): 书籍类型校验改用类型守卫消除窄化断言
- 57c70f3690 fix(ui): fluid 输入框在弹性行内可收缩，不再挤飞固定宽兄弟
- b6a91f475c fix(plugin): 组章工具目标书解析补会话绑定，多书项目不再误报存档缺失
- a8214a5c67 fix(plugin): 全书开头元信息块并入第一章，拆章不再死锁
- 2ff5e7e55a fix(core): 工作队列连续受阻机械熔断，不再依赖编排自觉
- e07cec6522 fix(plugin): AI 拆章熔断语义对齐系统机械熔断
- 97b99dee58 fix(plugin): 组章引号闸口降级为定位警告，存档原文只读
- 23aaa463f8 feat(core): workrun 工具新增 pause 动作，死锁有了正规出口
- 3a6faacb45 fix(novel-store): 序列感知标题判定，带 ？！ 真章题不再误杀
- 61501e5365 fix(plugin): 拆章结构闸门全面自愈化，全书干跑 502 章零冲突
- 1a509db52f test(core): 工具数冒烟断言对齐 AI 拆章新增四工具
