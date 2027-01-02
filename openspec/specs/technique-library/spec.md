# 技法库管理(technique-library)

## Purpose

管理写作技法的入库与生命周期:提供 LLM 逆向提取与人工种子两条入库路径,以本地 SQLite 存储,并通过 unverified → verified 状态机保证未经反馈验证的技法不会获得高置信度。

## Requirements

### Requirement: LLM 提取技法入库保持 unverified 初始状态

通过提取管线(分段 → 高亮 → 蒸馏 → 自过滤)得到的技法,提取命令完成时 SHALL 默认直接入库,入库时 SHALL 以 `unverified` 状态、0.5 置信度存储。提取结果 MUST 始终同时产出 JSON 文件(供人工审阅);用户显式传入退出选项时 SHALL 仅产出 JSON 文件,不入库。

#### Scenario: 提取并入库

- **WHEN** 用户运行提取命令且未显式退出入库
- **THEN** 提取的技法写入 JSON 文件,且每条以 `unverified`/0.5 存入技法库
- **THEN** 无任何一条被标记为 `verified`

#### Scenario: 仅提取不入库

- **WHEN** 用户运行提取命令并显式传入退出入库选项
- **THEN** 提取结果仅写入 JSON 文件,技法库无变更

### Requirement: 种子导入标记为 verified

人工精选的种子技法通过种子导入命令入库时，SHALL 以 `verified` 状态、0.8 置信度存储到当前书籍库，与 LLM 提取路径区分；命令 MUST NOT 提供或默认使用全局通用库归属。

#### Scenario: 导入种子

- **WHEN** 用户运行种子导入命令导入合法技法 JSON
- **THEN** 每条种子以 `verified`/0.8 存入当前书籍库，可被本书检索召回
- **THEN** 全局通用库中不新增条目

### Requirement: 提取质量自过滤

提取管线 SHALL 剔除无证据的技法候选,以及指令落在模糊措辞黑名单(如"要注意""避免过度"类不可操作指令)的候选;同名候选 SHALL 合并证据。

#### Scenario: 模糊指令被剔除

- **WHEN** 蒸馏产出的技法指令仅为"要注意对话节奏"
- **THEN** 该候选不进入提取结果,不计入入库数量

### Requirement: 技法库故障不影响写作主流程

技法库(文件损坏、表缺失、驱动异常)不可用时,写作流水线 SHALL 正常运行,技法相关步骤静默降级为空候选,不产生报错。

#### Scenario: 技法库损坏时写作

- **WHEN** 技法存储不可用且流水线运行
- **THEN** 写作流程正常完成,技法候选视为空

### Requirement: 层级判据统一入库

写作技法的 `level`（作用层级） SHALL 按统一判据产出：判据覆盖全部 5 个枚举值（paragraph/sentence/dialogue/description/transition），每个值一句可操作的判定定义，并说明与场景标签（scene_types）的分工——层级描述技法作用的最小文本单元，场景标签描述技法适用的叙事场景，二者不得混用同一判定逻辑。

判据 SHALL 以单一事实源维护，对话学习流程指引、`save_technique` 工具描述与提取蒸馏提示词 MUST 引用同一份判据文本，不得各自改写。

蒸馏提示词的 JSON 示例 MUST NOT 锚定单一层级值（不得以 `"level": "paragraph"` 这类写死示例诱导输出）；高亮阶段判定的层级 SHALL 作为参考信号传入蒸馏提示词，蒸馏输出为层级最终值；蒸馏未产出合法层级时按缺省值兜底。

#### Scenario: 学习流程按判据产出多样层级

- **WHEN** 用户发起"来学习这本书籍的写作技巧"且章节中存在句子级修辞、段落级结构、对话机制等不同粒度的技法
- **THEN** 入库技法的 level 按判据分布到对应枚举值，而非全部为 paragraph

#### Scenario: 蒸馏示例不锚定单一值

- **WHEN** 提取管线蒸馏一批含多种粒度技法的标记段落
- **THEN** 蒸馏提示词的示例不固定任一层级值，产出结果按判据覆盖多个枚举值

#### Scenario: 缺省兜底

- **WHEN** 蒸馏输出缺少 level 字段或值不在枚举内
- **THEN** 该技法按缺省层级入库，提取流程不报错

### Requirement: 存量层级重分类维护命令

系统 SHALL 提供一次性的技法层级重分类维护入口：只扫描当前书籍库的全部技法，按统一层级判据批量重判 level 并在原条目上更新（保留 id、状态、置信度与证据不变）。命令 MUST NOT 扫描或更新全局通用库，MUST NOT 提供全局库或双源范围选项。

重分类 MUST 幂等可重跑：重复执行不产生重复数据，判定失败或输出超出枚举时保留原值；命令 SHALL 输出重判结果分布供人工审阅。

#### Scenario: 双源重分类

- **WHEN** 用户在任意书目录执行重分类命令，本书库有存量技法
- **THEN** 当前书籍库技法按判据重判 level，全局库不参与扫描，更新后的技法在面板展示新层级

#### Scenario: 幂等重跑

- **WHEN** 重分类命令执行成功后再次执行
- **THEN** 技法库无重复条目、无额外变更，结果分布与首次一致

#### Scenario: 非法判定保留原值

- **WHEN** 某条技法的 LLM 重判输出缺失、无法解析或超出枚举范围
- **THEN** 该技法保留原 level，命令继续处理其余条目并在结果报告中计数

### Requirement: 对话式学习入库保持 unverified 初始状态

通过写作 agent 在对话学习流程中调用入库工具保存的技法,SHALL 以 `unverified` 状态、0.5 置信度存储,与 LLM 提取管线路径一致;入库工具 MUST 复用模糊指令黑名单与无证据过滤,被拒绝的候选 MUST 在工具返回中说明原因。

#### Scenario: 工具落库初始状态

- **WHEN** agent 在学习流程中保存一条合法技法
- **THEN** 该技法以 `unverified`/0.5 存入技法库,可在 App 技法库面板查看

#### Scenario: 模糊指令候选被工具拒绝

- **WHEN** agent 保存的技法 instruction 命中模糊措辞黑名单或无证据
- **THEN** 工具拒绝入库并在返回中给出原因,技法库无变更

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

### Requirement: 技法内容性质维度与判断规则

技法 SHALL 携带 `scope` 内容性质（`general` | `adult`，默认 `general`）；所有入库与重判路径 SHALL 按「技法本身的内容用途」逐候选判断：仅当技法本身专门描述成人或情色场景写法时标 `adult`；通用叙事、文笔、对话、节奏与人物塑造技法，即使提取自成人书籍或判断存疑，也 SHALL 标 `general`，MUST NOT 因出处或存疑将通用技法标为 `adult`。`scope` SHALL 只用于当前书籍库召回的内容性质闸门，MUST NOT 决定条目写入全局库或本书库。种子导入 SHALL 默认写入当前书籍库。

#### Scenario: 学习时逐候选判断

- **WHEN** 学习 agent 处理一条“对话节奏控制”候选
- **THEN** 该候选按内容性质显式判定为 `general` 或 `adult`，判定结果不改变写入当前书籍库这一事实

#### Scenario: 存疑通用技法按通用入库

- **WHEN** 入库 agent 无法确定某条「留白与暗示写法」是否仅用于成人场景，且该技法指令本身不含成人内容
- **THEN** 该技法标为 `general`，可在通用书籍与普通章节正常参与召回

#### Scenario: 存量数据标注

- **WHEN** 当前书籍库中存在历史技法缺少 `scope` 值
- **THEN** 运行时按 `general` 处理，且该技法仍留在当前书籍库

#### Scenario: 种子默认全局

- **WHEN** 用户运行种子导入命令且未指定任何库归属选项
- **THEN** 种子技法写入当前书籍库，全局库不新增条目

### Requirement: 技法场景标签收敛至规范词表

所有入库路径（CLI 提取、对话学习、种子导入）产出的技法，其 `sceneTypes` MUST 只包含规范场景词表中的值（`action`、`dialogue`、`description`、`suspense`、`emotion_shift`、`transition`、`general`）；与词表求交后为空时 MUST 回退为 `["general"]`。该校验 MUST 在规范化层统一执行，不依赖单条路径的 LLM 自觉。

#### Scenario: 自由文本标签被收敛

- **WHEN** 对话学习产出的候选 `sceneTypes` 为 `["性感场景","约会场景"]`
- **THEN** 入库时非规范值被丢弃、空交集回退，最终入库标签为 `["general"]`

#### Scenario: 混合标签保留规范值

- **WHEN** 候选 `sceneTypes` 为 `["dialogue","约会场景"]`
- **THEN** 最终入库标签为 `["dialogue"]`

#### Scenario: 各入库路径行为一致

- **WHEN** 同一批候选分别经 CLI 提取、对话学习、种子导入入库
- **THEN** 三条路径的收敛规则与结果一致

#### Scenario: 标签缺省维持默认

- **WHEN** 候选未提供 `sceneTypes`（undefined）
- **THEN** 维持既有行为，默认 `["general"]`

### Requirement: 技法库列表接口对坏数据行容错
技法库列表接口（`technique.list`）返回的每条技法 MUST 满足 `Technique` 协议契约：`lastUsedAt` 为可缺省字段，存储层 MUST NOT 对从未使用（`last_used_at = NULL`）的技法输出显式 `undefined` 值。当个别行因历史脏数据仍不满足契约时，接口 SHALL 跳过该坏行（记录 WARN 日志，含技法 id 与失败原因）并照常返回其余行，MUST NOT 因单行数据缺陷导致整个列表请求失败；技法库面板 MUST 在接口恢复后正常展示可用条目。

#### Scenario: 从未使用的技法正常列出

- **WHEN** 技法库中存在从未被召回使用（`last_used_at = NULL`）的技法，用户打开书内技法库面板
- **THEN** 列表接口正常返回这些条目（不含显式 undefined 字段），面板逐条展示，不出现"操作失败"

#### Scenario: 单行坏数据不拖垮列表

- **WHEN** 技法库中混入一条证据字段不合协议契约的历史脏数据行，用户打开技法库面板
- **THEN** 接口返回其余合法条目，坏行被跳过并留下 WARN 日志（含技法 id 与原因），面板展示可用条目而非整体报错

### Requirement: 技法证据入库完整性校验
所有入库路径保存的技法，其证据条目 MUST 满足 `TechniqueEvidence` 协议契约（`sourceTitle`、`sourceLocation`、`excerpt`、`annotation` 四字段均为字符串）。对话学习路径（`save_technique`）在写入前 SHALL 经统一的证据规范化：缺 `sourceTitle` 时以 `sourceLocation` 回填、其余缺失字符串字段补空串；规范化后仍不满足契约的候选 MUST 被拒绝入库，并在工具返回中说明原因。存量已入库的脏数据 SHALL 由幂等迁移自动修复，重复执行不产生重复写。

#### Scenario: 缺来源书名的证据被规范化入库

- **WHEN** agent 保存的技法证据缺少 `sourceTitle`，但带有 `sourceLocation`（来源位置/书名）
- **THEN** 入库条目以 `sourceLocation` 回填 `sourceTitle`（其余缺失字段补空串），技法正常入库且后续可被列表接口编码返回

#### Scenario: 不可修复的证据被拒绝

- **WHEN** agent 保存的技法证据缺失关键字段且无法按规则补全（如证据元素不是对象）
- **THEN** 该候选被拒绝入库，工具返回说明原因，技法库无变更

#### Scenario: 存量脏数据被幂等修复

- **WHEN** 数据库中存在缺少 `sourceTitle` 的历史技法行，服务打开数据库连接
- **THEN** 迁移自动回填缺失字段（`sourceTitle` 取 `sourceLocation`、其余补空串）；再次建连时迁移为纯 no-op，已有非空字段不被改写

### Requirement: 检索工具空结果反馈区分空库与无匹配

`search_techniques` 检索无结果时 SHALL 区分两种情形给出反馈：当前书籍库无条目时，明确反馈“本书技法库为空”；当前书籍库存在条目但当前过滤条件下无匹配时，反馈 MUST 包含本书库总条数、说明过滤条件命中 0 条，并提示可移除或放宽过滤条件，MUST NOT 表述为“技法库为空”。

#### Scenario: 有过滤条件但库非空

- **WHEN** 当前书籍库共 36 条技法且全部为 `unverified`，agent 以 `status=verified` 发起检索
- **THEN** 工具返回说明过滤后无匹配、本书库共 36 条且均为未验证状态，并提示可移除状态过滤，不得表述为技法库为空

#### Scenario: 双库均无条目

- **WHEN** 当前书籍库没有任何技法，且全局通用库已退役清理，agent 发起任意检索
- **THEN** 工具明确反馈本书技法库为空

### Requirement: 所有入库路径写入本书库

提取入库、种子导入、对话式学习保存和手工创建 SHALL 全部写入当前书籍库。任何入库路径 MUST NOT 创建、查询或依赖全局通用库；`scope` 造成的写法差异只允许作用于内容性质闸门。

#### Scenario: 提取结果入库

- **WHEN** 用户在当前书籍目录运行提取命令且未选择仅输出 JSON
- **THEN** 提取出的技法进入当前书籍库

#### Scenario: 对话学习入库

- **WHEN** 学习 agent 保存一条 `scope=general` 或 `scope=adult` 技法
- **THEN** 该技法进入当前书籍库，其他书籍不召回它

### Requirement: 技法管理接口只访问本书库

技法列表、详情、创建、更新与删除接口 SHALL 只访问当前书籍库；接口 MUST NOT 接受 `global`、`all` 或 `targetLibrary` 这类跨库范围/归属参数。更新 `scope` MUST NOT 触发跨库迁移。

#### Scenario: 列表只返回本书条目

- **WHEN** 客户端请求技法列表
- **THEN** 返回当前书籍库条目，不合并任何全局库条目

#### Scenario: 编辑性质不迁移

- **WHEN** 用户编辑某条技法的 `scope`
- **THEN** 接口在当前书籍库中更新该技法，不移动存储位置

### Requirement: 章节技法来源由系统确定

系统 SHALL 提供章节技法批量入库入口，接受 `chapter_id` 或 `chapter_number` 至少其一与结构化技法数组；两者同时提供时 MUST 指向同一章节。小说归属按显式 novel_id → 会话绑定（含父链继承）→ 单书兜底解析，跨书或不唯一时拒绝。章节来源书名和位置 SHALL 从章节及所属书籍确定，调用方 MUST NOT 手工抄写或留空；每条摘录 MUST 可追溯至该章正文或允许的存档原文。

#### Scenario: 合法章节技法自动补齐来源

- **WHEN** agent 使用真实章节 ID 保存带有该章原文摘录的技法
- **THEN** 系统填入书名与章节位置，按 unverified 或同名合并规则入库，证据四字段完整

#### Scenario: 章节序号定位并自动补齐来源

- **WHEN** 调用会话已绑定书籍或项目仅有一本书，agent 传入 `chapter_number` 保存技法
- **THEN** 系统解析对应章节并填入书名与章节位置，不要求调用方猜测章节 ID

#### Scenario: 章节 ID 与序号不一致

- **WHEN** 同一次调用同时提供 `chapter_id` 与 `chapter_number` 且指向不同章节
- **THEN** 工具返回参数错误且不写技法库

#### Scenario: 章节不存在或跨书不匹配

- **WHEN** 章节标识或序号不存在，或调用上下文试图把技法保存到章节所属书籍以外的书库
- **THEN** 对应请求被拒绝且不写库，不根据名称猜测另一章节或书籍

#### Scenario: 回退正文不匹配的摘录被拒绝

- **WHEN** cleaner 产出的摘录只存在于被回退拒绝的清洗文本中，无法在落章正文或允许的存档原文中追溯
- **THEN** 该技法候选标记证据不匹配，不影响已落章正文，也不保存不可追溯证据

### Requirement: 章节技法批量逐项结算

章节技法批量入库 SHALL 对每项返回输入索引、稳定名称与 created、merged 或 rejected 结果及原因。内容质量拒绝 SHALL 只影响对应项，成功项 MUST NOT 因其他项被拒绝而被自动整体重试；模糊指令、无证据、场景词表、内容性质和同名合并规则 MUST 与通用技法保存一致。异常存储失败 MUST 以失败形态返回，不得伪装成部分成功。

#### Scenario: 单项质量拒绝不拖回成功项

- **WHEN** 同批一个技法合法、另一个技法因指令模糊或无证据被拒绝
- **THEN** 返回逐项结果，合法项正常创建或合并，拒绝项不写库，编排方只处理拒绝项而不重提成功项

#### Scenario: 同名合并保留既有状态

- **WHEN** 章节批量技法与库中同名技法合并
- **THEN** 该项返回 merged，既有 status 与 confidence 不降级，新证据仍经过来源与质量校验

#### Scenario: 存储异常不伪装内容拒绝

- **WHEN** 批量入库发生意外存储故障
- **THEN** 工具返回明确失败，不能把未写入项报告为 created、merged 或普通内容拒绝

### Requirement: 技法检索元数据与全文索引

技法 SHALL 支持可选 `when_to_use`（适用时机）与 `problem_tags`（问题标签）字段；自动抽取、对话学习与种子入库路径 SHALL 产出或接受并保存这两个字段，缺失时以空值兼容；既有管理面板的手工条目可不含这两个字段。系统 SHALL 为当前书籍技法维护可按名称、原则、指令、常见误用、适用时机、问题标签与证据标注检索的全文索引，并在迁移时幂等回填索引；索引不可用时 MUST 回退到既有字段匹配并保持技法可检索。

#### Scenario: 新技法元数据可被检索

- **WHEN** 学习流程保存一条带 `when_to_use: "对话显得直白时"` 与 `problem_tags: ["对话平淡", "潜台词不足"]` 的技法
- **THEN** 两个字段随技法持久化，并能通过问题标签或适用时机命中该技法

#### Scenario: 旧技法无需补字段仍可检索

- **WHEN** 存量技法没有 `when_to_use` 与 `problem_tags`
- **THEN** 系统仍能按其名称、原则、指令、场景或证据检索到该技法

#### Scenario: 索引重建幂等

- **WHEN** 同一书库连续执行两次技法索引迁移或重建
- **THEN** 条目集合与检索结果保持一致，不产生重复索引记录或数据丢失

#### Scenario: 索引不可用时回退匹配

- **WHEN** 技法全文索引不可用但技法表可读取
- **THEN** 检索回退到既有字段匹配并返回可用结果，不阻断写作主流程

### Requirement: 技法书级归属与跨书隔离

章节/学习/提取与种子等 agent 入库路径生成的技法行 SHALL 记录当前 `novel_id`，无法唯一确定时 MUST 拒绝写入而非落入共享池；所有 agent 面向的检索、读取、激活与反馈 SHALL 只访问当前书籍的技法。管理面板手工创建和历史目录级条目允许 `novel_id` 为空；这些记录在仅有一本书的项目中 SHALL 幂等归属该书，多书项目 MUST NOT 静默归属或跨书返回，直到被显式归属。

#### Scenario: 同一项目多本书互不串用

- **WHEN** 同一项目中的 A 书与 B 书各自保存技法，A 书进入续写
- **THEN** A 书只检索、读取并激活属于 A 书的技法，B 书技法不进入候选或反馈

#### Scenario: 单书项目旧数据自动归属

- **WHEN** 迁移打开一个仅有一本书且存在 `novel_id` 为空的旧技法行的项目
- **THEN** 这些旧行幂等归属当前唯一小说，下一次召回即可按该书使用

#### Scenario: 多书项目旧数据不静默猜测

- **WHEN** 一个包含多本书的项目存在 `novel_id` 为空的旧技法行
- **THEN** 该行不会被静默归属给任一书籍，也不会出现在任一本书的 agent 技法结果中，且数据保留供显式归属

### Requirement: 技法检索元数据的管理读写契约

管理接口返回的每条技法 SHALL 携带可选的 `whenToUse`（适用时机）与 `problemTags`（问题标签）字段，值为空时 SHALL 省略该字段；创建与更新接口 SHALL 接受这两个可选字段，更新请求提交空值时 SHALL 清空对应字段。既有不携带这两个字段的调用方 MUST 保持可用，旧本地数据 MUST 无需迁移即可正常读写。

#### Scenario: 读取带元数据的技法

- **WHEN** 一条技法保存时带有适用时机与问题标签
- **THEN** 管理接口返回的该技法对象包含 `whenToUse` 与 `problemTags`

#### Scenario: 旧数据省略字段

- **WHEN** 一条技法没有适用时机与问题标签
- **THEN** 返回的技法对象省略这两个字段，读写不受影响

#### Scenario: 更新清空元数据

- **WHEN** 更新请求把适用时机置为空串或把问题标签置为空数组
- **THEN** 该技法对应的元数据被清空，后续读取不再返回该字段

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

### Requirement: 存量技法内容性质批量重判

系统 SHALL 支持对当前书籍库中已标记为 `adult` 的技法进行批量内容性质重判：逐条依据技法名称、原理、指令与证据判断其是否专门描述成人或情色写法，仅保留确属成人专用的 `adult` 标记，其余改为 `general`。重判 SHALL 只更新内容性质与更新时间，MUST NOT 修改技法的证据、验证状态、置信度、场景标签或使用次数；重判 SHALL 幂等可续跑，已判定为成人专用的条目在后续批次中不重复调用模型。

#### Scenario: 误标通用技法恢复可见

- **WHEN** 普通导入书中有 20 条通用叙事技法被旧规则误标为 `adult`，用户触发重判或确认包含重判的升级
- **THEN** 其中通用技法被改回 `general`，无需将整本书改为成人性质即可在续写快照中正常召回

#### Scenario: 真正成人专用技法保持过滤

- **WHEN** 某条技法专门描述情色场景节奏控制，经重判确认为成人专用
- **THEN** 该技法保持 `adult`，在普通书与普通章节中仍被双闸门过滤

#### Scenario: 重判不损伤技法资产

- **WHEN** 一条已验证且带多条原文证据的技法被重判为 `general`
- **THEN** 其验证状态、置信度、全部证据与使用统计保持不变
