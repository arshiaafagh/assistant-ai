# Active multi-phase build — pointer

This file is intentionally short. The canonical specs live in:

- **Durable agentic platform** (tasks, Inngest, scheduler, resumable streaming, server-controlled model routing): [`docs/features/agentic-platform/PLAN.md`](docs/features/agentic-platform/PLAN.md) — phases P0 through P8. Tracker: [`docs/features/agentic-platform/PROGRESS.md`](docs/features/agentic-platform/PROGRESS.md).
- **Org procedures** (admin-authored playbooks injected at planner time, sub-skill linkage): [`docs/features/org-procedures/PLAN.md`](docs/features/org-procedures/PLAN.md). Tracker: [`docs/features/org-procedures/PROGRESS.md`](docs/features/org-procedures/PROGRESS.md). Depends on agentic-platform P1 and P3.

**Subagents:** before starting any task in either feature, read the corresponding PLAN.md (full design) and PROGRESS.md (claim a phase, see what's done). The ownership protocol is documented in `docs/features/agentic-platform/PLAN.md` §0.1 — claim a phase by editing PROGRESS.md before any code edits.

Key rule: all new task-system code paths must be gated behind `TASKS_ENABLED` from `lib/feature-flags.ts`.
