# Browser Control — Handoff Package

This is the implementation specification for OI's **Web Automation** feature, internally code-named "Browser Control."

This document is the entry point. Read this first, then follow the reading order below or jump to specific topics as needed.

> **For implementing agents (Sonnet 4.6, GPT 5.5, etc.):**
> Always read [AGENTS.md](../../../AGENTS.md), [DESIGN_PHILOSOPHY.md](../../../DESIGN_PHILOSOPHY.md), and [lib/tools/README.md](../../../lib/tools/README.md) before starting any task. They establish project-wide conventions this feature must follow.

---

## What we're building

A tool inside the OI chat catalog that executes tasks on external websites. The user describes a task in natural language, provides inputs (data, files, credentials), and the tool runs the task end-to-end on a real cloud browser.

The system has **three execution tiers**, checked in priority order:

| Tier | Source | Speed | When |
|---|---|---|---|
| **Tier 1** — Hand-Authored | Playwright TypeScript files in the repo | Fastest | Explicitly written by OI engineers for high-frequency, high-reliability tasks |
| **Tier 2** — Cached Workflow | AI-discovered workflow saved to DB, replayed via Playwright | Fast | A previous Tier 3 run learned this task and saved it |
| **Tier 3** — AI Discovery | Stagehand + LLM driving a live browser | Slower, more expensive | First time the platform sees a task; falls back here when Tier 1/2 don't match or self-heal |

Workflows discovered in Tier 3 are saved **globally** (all users benefit) and become Tier 2 on subsequent runs. The system gets faster and smarter with usage.

---

## Hard architectural rules (non-negotiable)

These are constraints that must hold in all phases of implementation:

1. **Credentials never enter any AI context.** Username, password, MFA codes, session tokens, API keys — none of these are ever passed in a prompt, tool argument, or model-visible string. They are injected directly into the DOM via raw Playwright `page.fill()` from non-AI code paths. See [08-credentials-and-sessions.md](./08-credentials-and-sessions.md).
2. **Workflows are global today, scoped tomorrow.** All saved workflows are accessible to every user during initial rollout. The schema must include a `scope` column so that future scoping (per-user, per-industry, per-region) is an additive change, not a migration.
3. **Failures self-heal, never silently degrade.** A Tier 2 replay that fails mid-run hands off to Tier 3 from the failure point, completes the task, and updates the saved workflow. The user always sees either success or an explicit failure — never a stuck state.
4. **Resume from failure, not from scratch.** When a workflow fails, retries resume from the last successful step. Browser state (cookies, navigation, form values) is preserved across the handoff. Re-running an entire 30-step workflow because step 28 failed is forbidden.
5. **Live browser sessions, not screenshots.** The UI embeds Browserbase's live view URL in an iframe. We do not stream screenshots step-by-step. See [10-ui-transparency.md](./10-ui-transparency.md).
6. **Sub-processes reuse the existing tool catalog.** When a workflow needs to do math, search the web, or summarize content, the orchestrator agent calls back into OI's existing tools (`code-execution`, `research`, `summarize`) rather than building parallel implementations. See [07-mastra-orchestration.md](./07-mastra-orchestration.md).

---

## Reading order

Read the docs in this order if you're new to the feature:

1. [01-architecture.md](./01-architecture.md) — System overview, components, data flow.
2. [02-database-schema.md](./02-database-schema.md) — Drizzle tables and migrations.
3. [03-tier-routing.md](./03-tier-routing.md) — How requests get routed to Tier 1/2/3.
4. [04-tier-1-hand-authored.md](./04-tier-1-hand-authored.md) — Hand-authored workflow format.
5. [05-tier-2-replay.md](./05-tier-2-replay.md) — Replay engine and self-healing.
6. [06-tier-3-discovery.md](./06-tier-3-discovery.md) — Stagehand discovery flow.
7. [07-mastra-orchestration.md](./07-mastra-orchestration.md) — Mastra agents and sub-tool calls.
8. [08-credentials-and-sessions.md](./08-credentials-and-sessions.md) — Vault, encryption, AI isolation.
9. [09-variables-and-resolution.md](./09-variables-and-resolution.md) — Variable types and resolution.
10. [10-ui-transparency.md](./10-ui-transparency.md) — Live browser embed and progress UI.
11. [11-tool-integration.md](./11-tool-integration.md) — Registering as an OI catalog tool.
12. [12-config-and-guardrails.md](./12-config-and-guardrails.md) — Env vars and durability config.
13. [13-failure-recovery.md](./13-failure-recovery.md) — Resume, self-heal, MFA, CAPTCHA.
14. [14-validation-and-trust.md](./14-validation-and-trust.md) — Success validation and trust scoring.
15. [15-ttl-and-cleanup.md](./15-ttl-and-cleanup.md) — 30-day TTL cron and soft-delete.
16. [16-implementation-phases.md](./16-implementation-phases.md) — Phased rollout plan.

---

## Glossary

| Term | Meaning |
|---|---|
| **Workflow** | A recorded, replayable sequence of browser actions with a variable manifest. |
| **Variable** | A placeholder in a workflow (`{{address}}`) resolved at runtime from user input, vault, or upstream step output. |
| **Variable Manifest** | The schema of variables a workflow expects: name, type, description. |
| **Step** | A single atomic action within a workflow: navigate, click, fill, select, upload, wait, extract, or tool-call. |
| **Selector** | A CSS, ARIA, or text-based locator for a DOM element. Each step stores a primary selector and ordered fallbacks. |
| **Stagehand** | The Browserbase library that drives a browser via LLM (`page.act("click upload")`). Used for Tier 3. |
| **Browserbase** | The cloud browser infrastructure provider. Hosts headless Chromium with anti-bot, proxy, and live-view support. |
| **Tier** | Execution mode (1, 2, or 3) selected per request. The user never sees the tier — it is internal. |
| **Trust Level** | Workflow lifecycle state: `unverified`, `verified`, or `deprecated`. See [14-validation-and-trust.md](./14-validation-and-trust.md). |
| **Self-Healing** | Tier 2 → Tier 3 fallback mid-run when a step fails (typically because the site changed). |
| **Vault** | The encrypted credential store. AES-256-GCM, server-managed key. |
| **Live View** | Browserbase's session URL that streams the live browser to an iframe in the OI UI. |
| **Sub-Process / Sub-Tool** | An OI catalog tool (`code-execution`, `research`, etc.) called from inside a browser workflow. |

---

## Tech dependencies (locked in)

These are the libraries and services this feature depends on. **Do not substitute alternatives without explicit product approval.**

- **`@browserbasehq/stagehand`** — AI-driven browser automation (Tier 3 only).
- **`@browserbasehq/sdk`** — Browserbase API client (session creation, live view URL, lifecycle).
- **`@playwright/test`** — Already in the project. Used by Tier 1 and Tier 2 (and as the underlying driver for Stagehand).
- **`@mastra/core`** — Already in the project. Used to orchestrate the discovery agent, sub-agents, and tool routing.
- **AI Elements** (`ai-elements@latest` from Vercel) — UI components for the chat-side display. See [10-ui-transparency.md](./10-ui-transparency.md).
- **Drizzle ORM** — Already in the project. Used for all new tables.
- **Node `crypto`** (built-in) — AES-256-GCM for the credential vault. No third-party crypto library.

Required environment variables are listed in [12-config-and-guardrails.md](./12-config-and-guardrails.md).

---

## What this feature is *not*

To prevent scope creep, the following are explicitly out of scope:

- A general-purpose browser SDK exposed to other parts of the codebase. The browser layer is internal to this tool.
- A workflow editor UI. Workflows are either created automatically (Tier 3) or hand-authored in the repo (Tier 1). There is no end-user authoring surface.
- Per-user workflow scoping. The schema is forward-compatible with scoping, but only `global` scope is implemented in v1.
- OAuth / SSO flows for third-party platforms. v1 supports username + password and persisted session cookies only.
- A standalone "browse the web" mode separate from a task. Every run must have a defined goal — there is no open-ended browsing.

---

## Acceptance criteria for v1 completion

The feature is considered complete for v1 (Phases 1–4 in [16-implementation-phases.md](./16-implementation-phases.md)) when:

- A user can ask OI to perform a task on a website that the system has never seen, and the task succeeds end-to-end.
- The same task by a different user, run later, executes via Tier 2 in measurably less time and with no AI calls during execution.
- Credentials are stored once and reused automatically across runs, never appearing in any chat message or model context.
- A site change that breaks Tier 2 is detected, recovered via Tier 3, and the workflow is updated — all without user intervention beyond the time waiting.
- Workflows unused for 30 days are soft-deleted by a cron job.
- The user sees the live browser, the AI's current action, and the step plan throughout the run.

If any of these criteria are not met, the feature is not v1-complete.
