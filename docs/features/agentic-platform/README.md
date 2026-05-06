# Durable Agentic Platform Feature

**Status:** In development (Phase 0 complete)

This directory contains the specification, implementation plan, and progress tracking for evolving the chat platform into a durable agentic system.

## Quick links

- **[PLAN.md](PLAN.md)** — Full architectural specification. Start here for design details, phase breakdown, file paths, and implementation guidance.
- **[PROGRESS.md](PROGRESS.md)** — Operational tracker with checkbox-level progress per phase. Update this as work completes.

## What we're building

Transforming a stateless HTTP-per-turn chat app into a durable agentic platform:

- **Tasks survive disconnects** via Inngest durable workflows
- **Orchestrator produces DAG plans**, dispatches parallel subagents with right-sized models
- **Scheduler** for cron and one-shot automation
- **Resumable streaming** — close laptop, come back, see live progress
- **Server-controlled model routing** — cheap meta-router picks the best model per task

## Feature scope

This is a **platform capability** feature, not a vertical market feature. It unlocks the infrastructure needed for future vertical packs (real estate, legal, etc.) but does not itself include vertical domain knowledge.

**Out of scope for this feature:**
- Vertical-specific skill packs (e.g., real estate listing templates)
- Onboarding wizard for SMB vertical domain
- UI polish or user-facing docs
- Performance optimization (ship working, tune later)

Those come after the platform is stable.

## For subagents

Before starting any task related to tasks, scheduling, orchestration, subagents, model routing, Inngest, or streaming:

1. Read [PROGRESS.md](PROGRESS.md) to find your phase and what's already done
2. Read [PLAN.md](PLAN.md) for full design details, file paths, and verification steps
3. Update [PROGRESS.md](PROGRESS.md) as you complete checkboxes
4. Reference the plan's "Critical files reference" section when editing

## Phase ordering

```
P0 ─ P1 ─┬─ P2 (model router)         ← Subagent A
          ├─ P3+P6 (orchestrator)      ← Subagent B
          ├─ P4 (streaming + task UI)  ← Subagent C
          └─ P5 (scheduler)            ← Subagent D
                    └─ P7 (chat-route)
                         └─ P8 (update docs)
```

P1 is the blocker. P2–P5 run in parallel after P1. P7 integrates everything. P8 updates general project docs.
