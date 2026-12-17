# chapter-review-submission Specification

## Purpose

约束章节评审提交的维度名称与连续性审计清单保持一致，让模型在提交前即可看到合法枚举，避免自造维度名造成无效提交。

## Requirements

### Requirement: Chapter review dimensions use shared enumeration

`submit_chapter_review` MUST restrict every submitted dimension name to the shared continuity dimension enum (37 deterministic dimensions plus `书籍坐标泄漏`). The tool-facing input schema MUST expose that enum, and names outside it MUST be rejected before persistence with a failure naming the invalid dimension(s).

#### Scenario: Valid dimension names are accepted

- **WHEN** the auditor submits review entries whose dimension names all belong to the shared continuity enum
- **THEN** the review is persisted with its dimension results

#### Scenario: Invented dimension names are rejected before persistence

- **WHEN** a submission contains names outside the shared enum, such as `角色一致性` or `关系一致性`
- **THEN** the tool rejects the submission with a field-path error
- **AND** no chapter review row is created

#### Scenario: Model-facing schema exposes the enum

- **WHEN** the tool input schema is materialized for the model
- **THEN** the `dimension` property enumerates the same names as the shared `CONTINUITY_DIMENSIONS` source
