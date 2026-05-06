READ THIS BEFORE EVERY IMPLEMENTATION.

If your run needs information about design, and platform UI philosophy, always read DESIGN_PHILOSOPHY.md

To add or change **chat catalog tools** (model tools with UI progress), follow `lib/tools/README.md`.

---

## Active multi-phase builds

Two large feature builds are in progress. Each lives in `docs/features/<name>/` with a canonical PLAN.md (full design) and PROGRESS.md (checkbox tracker, owner field). Read both files before doing any work in the listed scope.

### 1. Durable Agentic Platform — `docs/features/agentic-platform/`

**Scope:** tasks, scheduling, orchestration, subagents, model routing, Inngest, resumable streaming.

- Spec: [`docs/features/agentic-platform/PLAN.md`](docs/features/agentic-platform/PLAN.md)
- Tracker: [`docs/features/agentic-platform/PROGRESS.md`](docs/features/agentic-platform/PROGRESS.md)
- Phases: P0 (flags) → P0.5 (provider setup) → P1 (schema + Inngest, blocks all) → P2/P3/P4/P5 (parallel) → P7 (chat-route integration) → P8 (project docs).
- Hard rule: all new task-system code paths must be gated behind `TASKS_ENABLED` from `lib/feature-flags.ts`.

### 2. Org Procedures — `docs/features/org-procedures/`

**Scope:** admin-authored markdown playbooks per organization, injected into the planner system prompt; explicit sub-skill linkage to existing `tool-skills/` directory.

- Spec: [`docs/features/org-procedures/PLAN.md`](docs/features/org-procedures/PLAN.md)
- Tracker: [`docs/features/org-procedures/PROGRESS.md`](docs/features/org-procedures/PROGRESS.md)
- Depends on agentic-platform P1 (schema) and P3 (planner).
- Sibling, not blocking — agentic-platform can ship without procedures, but procedures need the platform's planner to integrate.

---

## Subagent ownership protocol

To work on a phase: open the relevant PROGRESS.md, change `Owner: _unassigned_` to `Owner: <your-handle>`, and commit that edit *before* any code edits. Release by reverting to `_unassigned_`. Two agents must never hold the same phase concurrently. See `docs/features/agentic-platform/PLAN.md` §0.1 for full rules.
