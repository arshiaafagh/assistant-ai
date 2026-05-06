# Org Procedures Feature

**Status:** Spec complete (Phase 9.0). Implementation not started — depends on agentic-platform P1 and P3.

This directory contains the spec, plan, and progress tracker for the **org procedures** feature: admin-authored markdown playbooks per organization that the AI follows when planning tasks.

## Quick links

- **[PLAN.md](PLAN.md)** — full architectural specification. Start here for design details, schema, resolver, planner integration, admin UI, file paths.
- **[PROGRESS.md](PROGRESS.md)** — operational tracker with checkbox-level progress per phase.

## What this feature is

A single brokerage signs up, the platform admin sits down with them and captures their procedures — *how do you upload a listing, how do you intake a client, what approvals are required at which steps* — into markdown. Those procedures are stored against the org and injected into the AI's planning prompt. From then on, every task that org runs follows their playbook.

The mechanism is simple: a DB table of org-scoped markdown documents, a resolver that picks relevant ones for a given goal, and a system-prompt injection point in the planner. No model fine-tuning, no embedding magic in v1.

## What this feature is NOT

- **Not vertical content.** This ships the *primitive*. The actual real-estate / legal / finance procedure libraries are content the platform team or partners author later, using this primitive.
- **Not a fine-tune.** Procedures are dynamic prompt context, not training data.
- **Not a skill replacement.** Tool-level skills (`tool-skills/<id>/SKILL.md`) describe technical capabilities of a tool. Procedures describe business logic of an org. Procedures *cite* skills by id; the two are complementary, not competing.

## How it relates to the agentic platform

- **Hard depends on** agentic-platform P1 (schema infra) and P3 (planner exists).
- **Soft depends on** agentic-platform P7 (chat route routes through `maybeOrchestrate`, which calls the resolver).
- The agentic-platform PLAN.md already reserves the parameter slot in `planTask` (§7.6) so this feature wires in without a refactor.

## For subagents

Before starting work in this feature:

1. Read [PLAN.md](PLAN.md) end-to-end. The schema, resolver, and planner-integration sections are tightly coupled.
2. Read [PROGRESS.md](PROGRESS.md), claim a phase by setting Owner before pushing any code.
3. Confirm agentic-platform P1 is `✅ Complete` before starting Phase 9.1 — schema migrations must stack, not race.
4. Reference `lib/tools/skills/index.ts:1–120` as the resolver-shape precedent. Do not reinvent the parser; mirror it.

## Phase ordering

```
[agentic-platform P1: ✅] ─── Phase 9.1 (org schema) ─┐
                                                       ├─ Phase 9.3 (resolver) ─┐
[agentic-platform P3: ✅] ─── Phase 9.2 (procedure schema) ─┘                   ├─ Phase 9.4 (planner integration) ─┐
                                                                                                                     ├─ Phase 9.5 (sub-skill linkage)
                                                                                                                     └─ Phase 9.6 (admin API + UI)
```

Phases 9.5 and 9.6 are parallelizable once 9.4 lands.
