# pman

pman is a personal, local project manager. One human and any number of AI
agent sessions share curated project memory and keep a project on track
through its specs.

## Language

**Scope**:
The repos a command applies to: the current worktree, one project, or all projects.
_Avoid_: Context, workspace

### Specs

**Spec**:
A Markdown file in the repository that states what the system must do and how far it has got. The record of truth for a project's direction.
_Avoid_: Requirements file, contract file, design doc

**Requirement**:
One tracked item inside a spec: a stable ID, a source, a priority, acceptance criteria, a status, and optional owner and evidence.
_Avoid_: Todo, ticket, user story

**As-built requirement**:
A requirement describing behavior the code already has. A new requirement describes what is not built yet.
_Avoid_: Existing requirement, legacy requirement

**Acceptance criteria**:
The observable conditions that make a requirement verified.
_Avoid_: Definition of done, test (a test is evidence)

**Evidence**:
A pointer to something a reviewer can check in order to believe a requirement is verified. Test, CI and report evidence can be checked by path; manual evidence cannot.
_Avoid_: Proof, executable evidence

**Verified**:
The status of a requirement whose acceptance criteria have been checked against verifiable evidence.
_Avoid_: Done, complete, closed

**Owner**:
Whoever is accountable for a requirement being resolved. An assignee does one task; an owner answers for a requirement.
_Avoid_: Assignee (for requirements)

### The gate

**Spec gate**:
The judgement of whether a scope is on track.
_Avoid_: Release check, CI gate

**Blocker**:
A finding that fails the spec gate. A warning is a finding that does not.
_Avoid_: Hygiene issue, error

**On track**:
The state of a scope whose spec gate has no blocker.
_Avoid_: Release ready, green, healthy

### Cold start

**Cold start**:
The first specs of an existing project.
_Avoid_: Import, export, reverse-engineering

**Briefing**:
What pman gives an agent before a cold start: the procedure, the format and an inventory of the project.
_Avoid_: Prompt, context pack

### Legacy

**Registered document**:
A document pman watches so it can report later changes. Not a spec.
_Avoid_: Spec, baseline
