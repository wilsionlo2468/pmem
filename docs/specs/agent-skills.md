# Agent skills: sync project state into agent sessions

Status: shipped - `pman brief` + `pman skill install` (claude/agents/generic targets, idempotent, embedded snapshot); MCP server still open
Owner: wilsonlo
Introduced: 2026-12-04

## Goal

Let any coding agent (Copilot, Claude, Cursor, ...) load the current project
state from pman at the start of a session and write durable state changes back
during the session, via a packaged skill document instead of ad-hoc prompts.

## Background

Agents currently lose project context between sessions. pman already holds
the durable state (registry, notes, specs, stack, SBOM); what is missing is a
standard, portable way for agents to consume and update it.

## Scope

- A `pman skill` (or `pman brief`) command that renders a compact,
  agent-readable project brief: project metadata, active specs + drift
  status, recent notes (decisions first), stack overview.
- Skill documents emitted in a de-facto agent format (e.g. SKILL.md) so
  agents auto-discover them in the repo or via PMAN_HOME.
- Documented write-back contract: which commands an agent may call
  (`note add --source agent`, `spec update` after human review) and which it
  must never touch without confirmation (`rm`, project deletion).
- Optional MCP server later; the skill doc is the v1 carrier.

## Non-goals

- No session recording: pman stays curated-state, not a chat log.
- No agent execution; the skill only instructs and reports.

## Acceptance

1. Running the skill install inside a registered repo produces a skill doc
   an agent can read without pman installed.
2. `pman brief --json` output is deterministic and under ~2k tokens for a
   typical project.
3. An agent session can record a decision note without any human-typed
   command, and the note shows `source: agent`.

4. Skill docs are re-generated idempotently by 'pman skill install'.
