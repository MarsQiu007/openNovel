# state-delta-commit Specification

## Purpose

定义 observer 状态 delta 从工具输入到落库提交的可靠性契约，确保结构错误、字段缺失与章节归属错误在写入前被发现，不再产生外键失败或静默丢数据。

## Requirements

### Requirement: Structured observer delta input

The `commit_observer_delta` tool SHALL accept a structured `delta` array as its primary input. Each entry MUST contain `fact_type`, `action`, a non-empty `entity_id`, and an object `data`. The tool MAY continue accepting a legacy `delta_json` string, but MUST validate it with the same rules. Malformed input MUST fail with the offending entry and field path before any database write.

#### Scenario: Structured delta array accepted

- **WHEN** the caller passes a structured `delta` array containing valid entries
- **THEN** the tool validates and commits the entries without requiring JSON string serialization

#### Scenario: Invalid outer shape rejected before write

- **WHEN** the caller passes an object instead of an array, omits `fact_type` or `action`, or supplies an empty `entity_id`
- **THEN** the tool returns a parameter failure naming the invalid entry and field path
- **AND** no state log or materialized row is written

#### Scenario: Legacy delta_json stays validated

- **WHEN** the caller passes a legacy `delta_json` string
- **THEN** the tool parses it and applies the same outer-shape and fact-specific validation as the structured input

### Requirement: Fact-specific delta validation without silent drops

Before opening the write transaction, the commit MUST validate fact-specific data: `tension` create/update entries require numeric `data.level` between 0 and 10; `timeline` entries only support `action=create` and require a non-empty `data.event`. Any invalid entry MUST fail the whole delta with its index and field path, and MUST NOT leave partial logs or materialized rows.

#### Scenario: Tension missing level is rejected

- **WHEN** a `tension` entry supplies `score` instead of `data.level`
- **THEN** the tool rejects the delta with an error pointing to `data.level`
- **AND** no tension row or state log is written

#### Scenario: Timeline missing event is rejected

- **WHEN** a `timeline` entry omits `data.event` or uses a non-create action
- **THEN** the tool rejects the delta with an error pointing to the offending field
- **AND** no memory fact or state log is written

#### Scenario: Valid tension and timeline entries materialize

- **WHEN** the delta contains a valid `tension` entry with `level` and a valid `timeline` entry with `event`
- **THEN** the tension row and timeline memory fact are both materialized

### Requirement: Authoritative chapter_summary chapter binding

For `chapter_summary` entries, the commit MUST write the tool's `chapter_id` argument as the summary `chapter_id`. When `data.chapter_id` is omitted or empty, it MUST fall back to the tool argument; when supplied as a non-empty value different from the tool argument, the delta MUST be rejected before writing. The stored `chapter_summaries.chapter_id` MUST equal the tool argument.

#### Scenario: Missing data.chapter_id falls back to tool chapter_id

- **WHEN** a `chapter_summary` create omits `data.chapter_id` while the tool call provides a valid `chapter_id`
- **THEN** the summary is stored with the tool's `chapter_id` and no foreign-key failure occurs

#### Scenario: Mismatched data.chapter_id is rejected

- **WHEN** `data.chapter_id` contains a non-empty ID different from the tool's `chapter_id`
- **THEN** the tool rejects the delta before writing
- **AND** no summary, state log, or FTS row is created

#### Scenario: Legacy chapter metadata submission succeeds

- **WHEN** the legacy chapter metadata path submits a `chapter_summary` without `data.chapter_id`
- **THEN** the summary uses the supplied chapter argument and the submission completes
