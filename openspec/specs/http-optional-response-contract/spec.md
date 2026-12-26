# http-optional-response-contract Specification

## Purpose

统一 HttpApi 非流式 JSON 成功与错误响应中可选字段的线上编码、OpenAPI 描述与客户端生成类型，消除「契约声明可选无空、线上却发 null」的漂移，同时保证请求入参兼容与本地数据读取不受影响。

## Requirements

### Requirement: 非流式响应可选字段无值省略键

HttpApi 非流式 JSON 成功响应与错误响应中，未声明可空的可选字段在无值时 MUST 在 JSON 中省略该键，MUST NOT 编码为 `null`；即使服务端内部构造了显式 `key: undefined` 的对象也 SHALL 省略该键。该规则适用于顶层字段、嵌套对象字段、数组元素内字段以及错误响应 `data` 内的可选字段。

#### Scenario: 空页分页游标省略键

- **WHEN** 请求会话列表或消息列表且对应方向没有记录使分页游标无值
- **THEN** 响应 JSON 的 `cursor` 对象省略无值的 `previous`/`next` 键且不包含 `null` 值

#### Scenario: 嵌套可选负载省略键

- **WHEN** 非流式响应返回压缩消息、压缩事件数据或模型能力列表且其中可选统计、错误、原因或系统更新开关字段无值
- **THEN** 对应 JSON 对象省略这些可选键而非输出 `null`

#### Scenario: 错误响应可选字段省略键

- **WHEN** 接口返回声明了可选上下文标识字段的错误且对应标识未提供
- **THEN** 错误 JSON 省略未提供的可选字段键，必填的 `message` 或错误标识字段仍完整返回

#### Scenario: 可选字段有值时正常输出

- **WHEN** 可选字段具有符合声明类型的值，或内层声明可空字段显式取 `null` 值
- **THEN** 响应按声明类型输出该值（显式可空字段的 `null` 值照常输出 `null`），不省略也不改变其值

### Requirement: 非流式响应契约描述与生成客户端类型一致

非流式 JSON `success`/`error` 的可选字段在 OpenAPI 文档、`@opennovel-ai/client` 生成类型与 legacy SDK 生成类型 SHALL 与「无值省略键」的实际 wire 行为一致：这些可选键 SHALL 为非必填属性，其非可空类型声明不得附带实际不会发送的 `null` 分支（内层显式声明可空的字段除外）。生成代码 SHALL 由仓库生成脚本产出。

#### Scenario: 会话游标与能力字段类型收敛

- **WHEN** 检查会话列表、消息列表分页游标与模型能力系统更新字段的 OpenAPI schema 及客户端类型
- **THEN** 这些字段均为非必填可选属性，且其类型声明不包含非契约的 `null` 分支

#### Scenario: 多套客户端契约描述一致

- **WHEN** 对比 `@opennovel-ai/client` 生成类型、legacy SDK 生成类型与 OpenAPI 文档对同一会话分页游标和模型能力可选字段的声明
- **THEN** 三者在字段可选性与值类型（是否允许 `null`）上保持一致

#### Scenario: 生成物可重复生成无漂移

- **WHEN** 按仓库生成命令重新生成客户端与 OpenAPI 及 legacy SDK 代码并提交后再次执行生成
- **THEN** 生成文件内容无进一步差异，且不存在手工修改生成目录的行为

### Requirement: 请求入参与事件流既有语义边界保持

既有请求 `payload`/`query` 中声明为可选的字段 SHALL 保持原有 HTTP 解码兼容范围：原本接受显式 `null` 的请求字段仍接受 `null` 与省略键；legacy 配置更新请求传 `null` 删除配置键的语义保持不变。SSE 事件流与本地持久化事件的线上/存储编码格式及存量数据解码兼容性 SHALL 保持既有行为。

#### Scenario: 非共享请求可选字段仍容忍 null

- **WHEN** 调用方向既有接受 `null` 的请求 `payload` 或 `query` 可选字段发送显式 `null` 或省略该键
- **THEN** 请求按原有规则成功解码，不因响应编码收敛而返回参数校验错误

#### Scenario: 配置更新传 null 删除键语义不变

- **WHEN** 调用方向 legacy 配置更新接口的共享可选配置字段传显式 `null`
- **THEN** 服务端按既有规则将其用于删除对应配置键，且返回的配置 JSON 中该无值字段省略键而非回显 `null`

#### Scenario: SSE 与持久数据编码行为不变

- **WHEN** 订阅会话事件 SSE 流、订阅服务器事件 SSE 流或读取本地持久化事件与历史消息
- **THEN** 事件线上字节与存储编码中的可选字段省略行为与变更前一致，存量本地数据无需迁移即可正常解码

### Requirement: 非流式响应可选字段防回归约束

系统 SHALL 具备自动化契约守卫，覆盖已注册的 v2 与 legacy 非流式 JSON `success` 与 `error` 编解码契约（含嵌套引用对象与错误负载），验证非 `NullOr` 可选字段在内部值为 `undefined` 时不会被编码为 JSON `null`，并对请求/响应共享字段验证请求解码兼容性不被破坏。

#### Scenario: 引入泄漏可选字段触发守卫失败

- **WHEN** 在非流式响应或错误契约中引入会把显式 `undefined` 编码为 `null` 的非可空可选字段并运行契约守卫测试
- **THEN** 守卫测试失败并指出对应端点与字段路径

#### Scenario: 全量统一后守卫通过

- **WHEN** 将全部非共享非流式响应/错误可选字段与共享配置字段完成省略键编码收敛后运行契约守卫测试
- **THEN** 所有受检非流式 `success`/`error` 契约的可选字段编码检查与共享字段请求解码等价检查全部通过
