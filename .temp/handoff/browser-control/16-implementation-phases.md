# 16 — Implementation Phases

This document is the roadmap. It splits the feature into shippable, demoable phases, each with explicit acceptance criteria. Each phase produces a working chunk that can be tested end-to-end and reviewed.

The phases are ordered to **defer the riskiest pieces** (self-healing, sub-tool calls, hand-authored) and **ship a usable Tier 3 system first**.

---

## Phasing principles

1. **Always end on a green build.** No phase is complete until tests pass and the chat works end-to-end.
2. **No dead code.** If a phase introduces a module that's not yet used, it's not part of that phase. Move it to the phase where it's needed.
3. **Each phase is reviewable in isolation.** Phase docs say what files are touched and what the smoke test is.
4. **Configuration first.** Phase 0 sets up env vars and config so later phases never block on missing keys.

---

## Phase 0 — Foundations

**Goal:** the project compiles with new dependencies and env vars; nothing user-facing changes yet.

**Touches:**
- `package.json` — add `@browserbasehq/stagehand`, `@browserbasehq/sdk`, `ai-elements` (if not present).
- `.env.example` — document new env vars from [12-config-and-guardrails.md](./12-config-and-guardrails.md).
- `lib/browser-control/config.ts` — full config module with all entries.
- `lib/browser-control/types.ts` — Zod schemas for `WorkflowStep`, `VariableDef`, etc.
- `lib/db/schema.ts` — add four new tables (BrowserWorkflow, WorkflowRun, PlatformCredential, PlatformSession).
- Drizzle migration generated and applied.
- `lib/browser-control/index.ts` — placeholder export `runWebAutomation` that throws "not implemented".

**Acceptance:**
- `pnpm build` succeeds.
- `drizzle-kit migrate` applied cleanly to a dev DB.
- New env vars listed in the env template.
- `lib/browser-control/config.ts` throws on import if required env vars are missing.

---

## Phase 1 — Tier 3 only, single-platform, no caching

**Goal:** a user can ask OI to do a task on a website, OI uses Stagehand to do it live, the user sees the live browser. No workflow is saved yet. No credentials yet (use a public site for testing).

**Touches:**
- `lib/browser-control/browser/browserbase-client.ts` — session lifecycle (create, attach Playwright, teardown).
- `lib/browser-control/browser/live-view.ts` — fetch the iframe URL.
- `lib/browser-control/discovery/stagehand-runner.ts` — Stagehand setup.
- `lib/mastra/agents/browser-orchestrator.ts` — minimal orchestrator agent.
- `lib/browser-control/orchestration/agent.ts` + `orchestration/tools.ts` — `browser_navigate`, `browser_act`, `browser_observe`, `browser_extract`, `complete`, `fail`. **NO** `credential_inject`, `code_execution`, etc. yet.
- `lib/browser-control/orchestration/guardrails.ts` — watchdog (time + step limits).
- `lib/browser-control/index.ts` — implement Tier-3-only path.
- `lib/tools/definitions/web-automation.ts` — catalog tool.
- `lib/tools/registry.ts`, `lib/tools/manifest.ts` — register.
- `components/chat/browser-control/browser-control-panel.tsx` — live view iframe + simple thinking + step list.
- `lib/tools/types.ts` — extend `ToolProgressEvent` with `live-view`, `thinking`, `browser-action`.

**Acceptance:**
- User asks "search for 'rocket' on duckduckgo and tell me the first result." in the chat.
- Browser panel opens with the live view.
- The live view shows the browser navigating to duckduckgo.com.
- The agent searches, the live view updates, the chat shows step progress.
- The chat returns the first result text.
- Run is recorded in `WorkflowRun`.

---

## Phase 2 — Tier 3 saves workflows, Tier 2 replays them

**Goal:** after a successful Tier 3 run, the workflow is saved and reused. A second user (or the same user later) running the same task hits Tier 2 and runs faster with no AI calls.

**Touches:**
- `lib/browser-control/discovery/recorder.ts` — capture Stagehand actions during Tier 3.
- `lib/browser-control/discovery/sanitizer.ts` — convert `RecordedAction[]` → `WorkflowStep[]`, infer variables.
- `lib/browser-control/discovery/validator.ts` — validator agent + threshold check.
- `lib/browser-control/persistence/workflows.ts` — save/load workflows.
- `lib/browser-control/persistence/matching.ts` — domain + intent score lookup.
- `lib/browser-control/router.ts` — full Tier 1 (skip — empty registry) → Tier 2 → Tier 3 routing.
- `lib/browser-control/replay/engine.ts` — replay engine for Tier 2.
- `lib/browser-control/replay/selectors.ts` — selector resolution with fallbacks.
- `lib/browser-control/variables/extractor.ts` — extract variables from user goal.
- `lib/browser-control/variables/resolver.ts` — full resolver (no credentials yet).
- `lib/mastra/workflows/browser-discovery.ts` and `browser-replay.ts` — Mastra workflow wrappers.

**Acceptance:**
- First run: Tier 3, takes longer, saves workflow with `trustLevel: "unverified"`.
- Second run by another user with similar goal: Tier 2, completes faster with no orchestrator calls.
- `WorkflowRun.tier` correctly logs `"3"` for first, `"2"` for second.
- `BrowserWorkflow.runCount` and `successCount` increment.
- After 2 distinct users complete successfully, `trustLevel` flips to `"verified"`.

---

## Phase 3 — Credential vault and session persistence

**Goal:** workflows on authenticated sites work. Credentials are stored once and reused. The AI never sees credential values.

**Touches:**
- `lib/browser-control/credentials/vault.ts` — AES-256-GCM encrypt/decrypt.
- `lib/browser-control/credentials/inject.ts` — `CredentialInjector` factory.
- `lib/browser-control/credentials/prompt.ts` — first-run UI prompt.
- `app/(chat)/api/credentials/store/route.ts` — POST endpoint.
- `lib/browser-control/sessions/persist.ts`, `restore.ts`, `validate.ts` — session lifecycle.
- `lib/browser-control/orchestration/tools.ts` — add `credential_inject` and `request_user_code` tools.
- `lib/browser-control/discovery/recorder.ts` — record `credential_fill` actions.
- `lib/browser-control/replay/engine.ts` — handle `credential_fill` step type.
- `components/chat/browser-control/credential-prompt-card.tsx` — inline credential entry form (AI Element).
- Lint rule or grep test that ensures no `console.*` calls in `credentials/` or `sessions/`.

**Acceptance:**
- User attempts a task on an authenticated site without stored credentials. Chat prompts for credentials.
- After entering, run continues; login succeeds; task completes.
- Credentials stored in DB encrypted (verified by inspecting the row — ciphertext is unreadable).
- Second run: no prompt, session cookies restored, login skipped (or succeeds invisibly).
- Verified by code review: no `console.log` of credentials anywhere; no credential values in any prompt or tool result.

---

## Phase 4 — Self-healing

**Goal:** a workflow that breaks because the site changed automatically recovers via Stagehand and updates itself.

**Touches:**
- `lib/browser-control/replay/self-healing.ts` — full self-heal flow.
- `lib/browser-control/router.ts` — `routeSelfHeal` entrypoint.
- `lib/browser-control/persistence/workflows.ts` — version increment + previous-version archival.
- `lib/browser-control/discovery/index.ts` — accepts a `recoveryContext` argument.

**Acceptance:**
- Take a saved workflow. Manually edit one of its CSS selectors to a non-existent value (simulate site change).
- Run the workflow. Tier 2 starts, fails at the broken step, self-heal kicks in.
- Live view continues without closing.
- Self-heal completes the task.
- New workflow version saved (`versionNumber: 2`, `previousVersionId` set).
- Old version marked `status: "archived"`.
- Chat shows `◎ Workflow updated.`

---

## Phase 5 — Sub-tools (calling OI catalog tools mid-workflow)

**Goal:** a workflow can do calculations, web research, or summarization in the middle of executing browser steps, by calling existing OI tools.

**Touches:**
- `lib/tools/registry.ts` — export `getRegisteredToolById`.
- `lib/browser-control/orchestration/sub-tools.ts` — `buildSubToolWrapper`.
- `lib/browser-control/orchestration/tools.ts` — register `code_execution`, `research`, `summarize` as orchestrator tools.
- `lib/browser-control/replay/engine.ts` — handle `tool_call` step type.
- `lib/browser-control/discovery/recorder.ts` — record `tool_call` actions.
- `lib/browser-control/discovery/sanitizer.ts` — convert recorded `tool_call` to step.
- `lib/browser-control/variables/bindings.ts` — runtime bindings for outputs.

**Acceptance:**
- User asks "go to property listing site, extract the price, calculate 5% of it, fill the commission field with the result." 
- Tier 3 run: agent navigates, extracts price, calls `code_execution` to compute 5%, fills commission.
- Workflow saved with steps including `extract`, `tool_call`, `fill`.
- Replay: same flow, no orchestrator calls — `extract` runs, `tool_call` invokes `code-execution`, `fill` completes.

---

## Phase 6 — Hand-authored Tier 1

**Goal:** OI engineers can author bulletproof workflows in TypeScript that run before any DB lookup.

**Touches:**
- `lib/browser-control/hand-authored/types.ts`, `registry.ts`, `runner.ts`.
- `lib/browser-control/hand-authored/workflows/_example.ts` — generic illustrative example committed to repo.
- `lib/browser-control/router.ts` — Tier 1 lookup before Tier 2.

**Acceptance:**
- One real-world hand-authored workflow exists for a target platform the team chooses.
- It runs when the matching goal is requested (logged in `WorkflowRun.tier = "1"`).
- It bypasses Tier 2 even when a Tier 2 workflow exists for the same domain.
- A Playwright unit test exercises the workflow against a fixture page.

---

## Phase 7 — Cleanup, MFA/CAPTCHA, full guardrails

**Goal:** v1 is shippable. All edge cases handled, all guardrails enforced.

**Touches:**
- `app/api/cron/browser-workflow-cleanup/route.ts` — TTL cleanup cron.
- `vercel.json` — cron schedule.
- `lib/browser-control/concurrency.ts` — Postgres advisory locks.
- `lib/browser-control/quota.ts` — daily quota checks.
- MFA tools (`request_user_code`) and recording.
- CAPTCHA detection and `request_user_action`.
- All guardrails wired (time, steps, concurrency, daily quotas).
- Error message strings centralized in `lib/browser-control/errors.ts`.

**Acceptance:**
- A workflow unused for 30 days is auto-archived by the next cron run.
- A user trying a 2nd run while one is in progress sees the concurrency error.
- Time/step/daily-quota limits each produce the correct user-facing error.
- An MFA-required login flow works — chat prompts, user enters code, run resumes, code never logged.
- A CAPTCHA-protected page works — chat shows "solve in browser", user clicks in iframe, run resumes.

---

## Phase 8 (post-v1) — Future enhancements

These are explicitly **out of scope** for v1 but should be noted for the implementing team.

- **User/industry/region scoping:** activate the schema's `scope` and `scopeData` columns. See [15-ttl-and-cleanup.md](./15-ttl-and-cleanup.md).
- **OAuth and SSO:** support OAuth-based platform auth (Google, Microsoft) via `customFields` in the credential vault.
- **Workflow browsing:** chat command "list available workflows for trapmls.com" returns a summary.
- **Auditing UI:** admin tooling to view, archive, and edit `BrowserWorkflow` rows manually.
- **Tool-skill integration:** `tool-skills/web-automation-*` markdown playbooks attached to discovery prompts.
- **Hard-delete pass:** archive-after-30-days, hard-delete-after-120-days for old workflows.
- **Per-region Browserbase:** route browser sessions geographically based on the target site.
- **Cross-workflow chaining:** explicit "do task A then task B" with output flow.
- **Telemetry / analytics:** dashboards for run counts, failure rates, top platforms, top workflows.
- **Vercel Sandbox integration:** run sub-tool computations (code-execution) in Vercel Sandbox for stronger isolation.

---

## Acceptance test for the full v1

A scripted end-to-end test that exercises everything:

1. New user signs up.
2. User asks: "Go to [authenticated platform], log in with the credentials I'm about to give you, find item X, and download the report."
3. Chat prompts for credentials. User enters them.
4. Chat shows live view; orchestrator does the task; report is downloaded (file artifact in chat).
5. Workflow saved (`◎ Workflow saved for next time.`).
6. Second user (same goal, different credentials) runs the same request.
7. Tier 2 selected — run completes faster, fewer step events, no thinking overlay.
8. Workflow's `trustLevel` flips to `verified` after the second user's success.
9. Operator manually breaks one selector in the workflow (DB-edit). Third user runs same task.
10. Tier 2 starts, fails at broken step, self-heals via Tier 3, completes the task.
11. New workflow version saved (`versionNumber: 2`); old version archived.
12. Chat shows `◎ Workflow updated.`.

If all twelve steps pass, v1 is complete.

---

## Estimated phase-by-phase effort (rough)

For sizing only — not commitments:

| Phase | Estimate (engineer-weeks) |
|---|---|
| 0 — Foundations | 0.5 |
| 1 — Tier 3 only | 2 |
| 2 — Save + Tier 2 replay | 2 |
| 3 — Credentials + sessions | 2 |
| 4 — Self-healing | 1.5 |
| 5 — Sub-tools | 1 |
| 6 — Hand-authored | 1 |
| 7 — Cleanup, MFA/CAPTCHA, guardrails | 2 |
| **Total v1** | **~12 engineer-weeks** |

Phases 1–3 are critical path — they unlock useful behavior. Phases 4–7 are durability and feature completeness. Two engineers in parallel could compress this to ~8 calendar weeks if Phases 5 and 6 run alongside Phase 4.

---

## Final reminder for implementing agents

Re-read this checklist before starting any phase:

- ☐ Have you read `AGENTS.md`, `DESIGN_PHILOSOPHY.md`, `lib/tools/README.md`?
- ☐ Have you read this folder's `README.md` and the architecture doc?
- ☐ Are you using `ctx.generateTextWithModelRouter`/`ctx.selectModelForTask` instead of hardcoding model ids?
- ☐ Are credentials NEVER passing through any AI surface in your code?
- ☐ Are config values coming from `lib/browser-control/config.ts`, not inline constants?
- ☐ Are you matching the existing patterns in `lib/tools/definitions/research.ts` and `code-execution.ts` for tool structure?
- ☐ Have you added the `// SCOPE_EXTENSION_POINT` comment in the matcher query (Phase 2)?
- ☐ Are you wrapping browser actions through tools so the recorder captures them?
- ☐ Are you emitting progress events for every meaningful step (`ctx.step`, `ctx.emit`)?
- ☐ Have you tested manually in the chat UI, not just unit tests, before declaring a phase done?
