# Spec Delta

## MODIFIED Requirements

### Requirement: Explicit plugin tool authorization

The system SHALL let an exact permission rule control a plugin tool by tool ID, and SHALL NOT treat a wildcard allow rule as implicit authorization for an undeclared plugin tool or a plugin-internal permission sub-action. A saved exact allow rule MUST authorize subsequent matching calls without a new prompt; exact ask and deny rules MUST override wildcard allow.

#### Scenario: Exact allow rule

- **WHEN** the active agent has `allow` for the plugin tool ID
- **THEN** the central gate allows execution without a new prompt

#### Scenario: Exact ask rule

- **WHEN** the active agent has `ask` for the plugin tool ID
- **THEN** the central gate requests approval even if a wildcard allow rule also exists

#### Scenario: Undeclared plugin tool

- **WHEN** only a wildcard allow rule exists for the plugin tool ID
- **THEN** the central gate requests approval

#### Scenario: Plugin-internal sub-operation

- **WHEN** a plugin tool requests an internal permission action such as an arc rebuild mode or organize apply operation
- **THEN** that sub-action is allowed without a prompt only when an exact rule (agent or saved) authorizes the matching action and resource
- **AND** a wildcard allow rule alone forces an approval request

#### Scenario: Saved exact allow

- **WHEN** the user approved a plugin tool or plugin sub-action with the always option
- **THEN** a later call matching the same exact action and resource proceeds without a new prompt

## ADDED Requirements

### Requirement: Bundled novel-writer agent plugin tool allowlists

Every bundled novel-writer agent SHALL declare an explicit allow, ask, or deny effect for every known novel-writer plugin tool ID. Unlisted or future plugin tools MUST NOT fall back to wildcard allow. Read-only and limited agents MUST NOT be authorized for destructive or administrative plugin tools, while high-impact tools explicitly assigned to an agent remain subject to confirmation.

#### Scenario: Read-only agent denied destructive tools

- **WHEN** the bundled observer, auditor, outliner, reflector, or writer permission map is inspected
- **THEN** destructive and administrative tools such as `delete_chapter`, `delete_setting`, and `update_project_config` are explicitly denied

#### Scenario: Role tools remain explicitly allowed

- **WHEN** a bundled agent calls a plugin tool assigned to its role, such as the writer calling `write_chapter` or the outliner calling `generate_chapter_outline`
- **THEN** the permission map contains an explicit allow rule for that tool

#### Scenario: High-impact tools stay confirmable

- **WHEN** an agent allowed to invoke a high-impact tool such as `cascade_execute` calls it
- **THEN** its permission map marks that tool as `ask`

#### Scenario: New plugin tool requires explicit review

- **WHEN** a new bundled plugin tool is added without a permission decision
- **THEN** a consistency test fails until the tool and each agent's explicit effect are reviewed
