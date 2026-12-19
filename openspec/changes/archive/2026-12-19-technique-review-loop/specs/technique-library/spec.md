# Spec Delta

## ADDED Requirements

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
