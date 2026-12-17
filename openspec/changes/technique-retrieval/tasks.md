# Tasks

## 1. 数据模型、迁移与索引（novel-store）

- [ ] 1.1 增加 `techniques` 的可空 `when_to_use`、`problem_tags` 列并同步 Drizzle 表定义与幂等迁移，验证旧库打开自动加列、既有数据不变且新字段可读写
- [ ] 1.2 实现 `technique_fts` FTS5 trigram 索引及其同步/重建/回填路径，验证旧数据可检索、索引重建幂等、索引不可用时回退到表内字段匹配
- [ ] 1.3 新增 `technique_activation` 章节-技法-用途关联表、唯一约束与 `active` 状态，验证替换/清空/重新加入时激活集合正确、同一书/章/技法/用途不产生重复激活行、章节/书籍删除清理、跨书查询隔离与旧库迁移安全
- [ ] 1.4 实现 `techniques.novel_id` 归属策略与回填：agent 入库/查询/反馈只访问当前书，管理面板手工条目允许空归属；单书项目旧空值回填唯一书，多书项目不静默归属且不跨书返回；补充迁移与存储单测
- [ ] 1.5 运行 `packages/novel-store` 的 `bun typecheck`、oxlint 与受影响测试，确认新增列/索引/激活表通过旧库迁移与回归验证

## 2. 统一检索服务与技法元数据产出（plugin）

- [ ] 2.1 实现统一技法检索上下文：从当前章节标题、章节大纲/场景清单提取多场景并集，修订场景加入用户反馈与当前正文，移除整书 synopsis 对每章场景的决定权；补充多场景与修订检索单测
- [ ] 2.2 实现统一硬过滤与排序：书级隔离、内容性质双闸门、停用/归档排除、显式 `general` 场景通配、FTS/结构化匹配、反馈/置信度、饱和度、去重、未验证探索曝光与预算跳过超长条目；补充真实保存路径、大库相关性、门控与预算单测
- [ ] 2.3 扩展 `TechniqueEntry`、规范化层、`cleaner`/提取管线、CLI 提取/种子导入与保存工具契约以产出并持久化 `when_to_use`、`problem_tags` 与书级归属；验证旧记录缺字段仍可召回、保存到检索的真实路径可命中 `["general"]` 技法
- [ ] 2.4 修正 `applyP7Budget` 超长条目提前终止问题，并对齐 `director` 技法学习流程中残留的 `adult` 误标口径；补充预算与提示词一致性测试
- [ ] 2.5 运行 `packages/plugin` 的 `bun typecheck`、oxlint 与受影响测试，确认新增检索导出均被真实调用且无平行排序实现

## 3. 快照自动预选与运行时注入（plugin）

- [ ] 3.1 接入快照/检索运行时的 `technique_injection` 解析并输出可观察状态，覆盖缺省开启、显式 boolean `false`、非法值按开启与切换后下一次生效；补充配置与快照单测
- [ ] 3.2 改造上下文快照使用统一检索：注入开启时返回 2–3 张自动推荐技法卡与最多 5 条相关候选，接受默认 `purpose=draft` 并幂等记录自动激活，区分未激活候选和已激活卡，writer 可直接读取推荐卡而 pipeline 派发的 reviser 接收同一激活集合；补充快照输出与默认兜底测试
- [ ] 3.3 清理技巧通道重复与死路径：将 P7 的独立查询改为统一检索（或删除重复调用），移除 `memory_injection_snapshot` 的独立 `techniques` 字段/生成路径并更新其消费者/测试与 `writer` 提示词；验证运行时不存在两套不一致的技法列表
- [ ] 3.4 验证 `technique_injection=false` 时 writer/reviser 无推荐/激活技法指导、shadow 候选与反馈仍可用；验证注入开启且 pipeline 跳过激活工具时 writer 快照仍有默认推荐
- [ ] 3.5 运行 `packages/plugin` 的 `bun typecheck`、oxlint 与上下文/技法注入测试，确认预算不挤压 P0-P6 必需上下文

## 4. 按需工具、激活集合与 agent 权限（plugin）

- [ ] 4.1 升级 `search_techniques` 支持自然语言 `query`、`purpose`、可选书/章节/`content_nature`、场景/层级过滤、`cursor` 分页与类别浏览，返回紧凑候选卡及匹配原因，并保留既有参数兼容；补充问题检索、分页、空结果、shadow 门控与权限测试
- [ ] 4.2 新增 `read_technique` 与 `activate_techniques`（`confirm_techniques` 保留兼容别名），支持 `replace`（0–3 条，空列表清空）与 `add`（合并后 1–3 条）模式，校验当前书、内容性质、停用状态、上限与幂等激活，返回可执行技法卡并记录激活集合；补充工具、激活集合与幂等边界测试
- [ ] 4.3 更新 `permissions.ts` 中 pipeline/writer/reviser/auditor/outliner/director 的技法工具权限：writer/reviser 获得检索/读取/激活且不可保存/转正/晋升，auditor 仅检索/读取/反馈，outliner 仅检索/读取，并验证各入口传递同一章节 `content_nature`；补充权限矩阵与成人章节传播测试
- [ ] 4.4 更新各写作 agent 提示词、pipeline 步骤 2.5 与技法工具描述：写明章节 `content_nature` 传播、自动推荐读取、具体问题触发条件、writer/reviser 用 `add` 增补或按需检索→激活、pipeline 用 `replace` 调整最终集合、outliner 用 `purpose=outline` 避免触发 draft 激活、无需要不强制调用、正文不写技法名称、auditor 共享激活集合，并移除 `verify_technique` 等关于记忆注入技巧卡的旧引用；补充提示词对齐测试
- [ ] 4.5 更新工具注册与类型/输入 Schema，运行 `packages/plugin` 的 `bun typecheck`、oxlint 与结构化工具测试，确认无未引用工具导出与旧确认流程冲突

## 5. 反馈闭环、审计与可观测性（plugin / novel-store）

- [ ] 5.1 改造 auditor 反馈链路：注入模式仅评估本轮激活集合，shadow 模式评估全部候选，记录 `was_used`/评分/评语；注入模式下未激活技法不产生使用反馈，shadow 候选反馈不计入注入统计；补充自动预选与按需激活均可进入审计的测试
- [ ] 5.2 分离激活集合、最终注入与实际使用统计：改造写章/修订成功落库路径，按章节/技法去重累计注入，自动预选/检索/清空不累计；auditor 的 `was_used` 单独影响使用统计与反馈成功率；补充重复激活、未使用反馈与饱和度预算测试
- [ ] 5.3 对齐反馈状态机：反馈只更新置信度，`unverified` 转 `verified` 仍需作者显式确认；移除旧的自动转正/双源全局库行为或测试假设，补充置信度与转正测试
- [ ] 5.4 增加技法检索/自动预选/主动搜索/激活/最终注入/空结果/实际使用/P7 裁剪指标，验证指标失败不阻断写作；补充指标单测
- [ ] 5.5 运行 `packages/novel-store` 与 `packages/plugin` 的 `bun typecheck`、oxlint 与相关测试，确认新旧反馈路径无重复计数或跨书读写

## 6. 集成验收与收尾清理

- [ ] 6.1 构造导入/拆章夹具：包含大量 `unverified` 通用技法、含“冲突”的简介与对话/悬念章纲，验证自动推荐、writer 跳过确认仍可见、按问题主动检索激活、auditor 收到同一激活集合；同时覆盖 `technique_injection=false`、general/adult 与多书隔离
- [ ] 6.2 运行集成验证：`packages/novel-store` 与 `packages/plugin` 的受影响测试、`bun typecheck`、oxlint，并运行 `openspec validate technique-retrieval --strict`；确认两条旧链路无运行时调用方
- [ ] 6.3 穷举检查新增导出、调用方、配置键、持久化状态与测试：清理无人引用的导出/死代码、重复排序与未消费查询通道，确认无 `any`、无全局库召回、无 `verified`-only 重复技巧源；将检查结果记录到实现说明
- [ ] 6.4 检查公开 Protocol/HttpApi 未变更；若实现阶段确需公开契约变更，先更新设计并执行 `cd packages/client && bun run generate`，验证生成物与 HttpApi 场景一致
- [ ] 6.5 核对 `import-continuation-consistency` 的归档状态并消解注入 requirement 冲突：若其已落地，更新 `technique-injection` 中“流水线注入指引与缺省配置一致”为自动预选 + 可调整语义；若尚未归档，更新对应 delta 或记录明确的合并不变量，验证不存在“必须确认才可注入”与默认推荐并存
- [ ] 6.6 核对 `technique-ui` 的单书库面板约束：确认当前面板无全局库来源徽标/归属选择且 `scope` 编辑与双闸门说明仍保留，不修改 app 代码；若发现不一致则阻断并更新设计

## Workflow follow-up

- 完成人工冒烟验收后再执行推送前全量质量门（全仓 `bun turbo typecheck`、受影响包全量测试；若触碰 HttpApi 则运行 `packages/opennovel` 的 httpapi 练习器）。
- 收集带 `OpenSpec-Change: technique-retrieval` 的实现提交并写入 `tasks.md` 的 Implementation Commits，运行 strict validate、同步主 specs 后归档。
- 核对 `import-continuation-consistency` 的归档状态：若其先落地，先用本变更 delta 改写其新增的 `流水线注入指引与缺省配置一致` requirement 为“运行时自动预选 + pipeline 可调整 + 显式关闭 shadow”，再合并 `technique-injection`/`technique-library` 的其他 requirement，避免两套注入规则并存。
