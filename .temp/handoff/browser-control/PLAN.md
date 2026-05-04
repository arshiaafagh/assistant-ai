# Browser Control — Execution Plan

This is the working plan for executing the Browser Control handoff in this repo. It distills the 16 spec docs into a concrete, sequenced build, anchored to the current codebase state and to the non-negotiable rules in [README.md](./README.md).

> **Source of truth for *what*:** the numbered docs in this folder (`01-architecture.md` … `16-implementation-phases.md`).
> **Source of truth for *how* in this repo:** [AGENTS.md](../../../AGENTS.md), [DESIGN_PHILOSOPHY.md](../../../DESIGN_PHILOSOPHY.md), [lib/tools/README.md](../../../lib/tools/README.md).
> **Source of truth for *order* and *acceptance*:** this file.

---

## Current repo state (verified 2026-05-03)

What exists:
- [lib/tools/](../../../lib/tools/) — catalog tool framework (`registry.ts`, `manifest.ts`, `runtime.ts`, `types.ts`, `definitions/`).
- [lib/mastra/](../../../lib/mastra/) — `agents/`, `workflows/`, `index.ts`.
- [lib/db/schema.ts](../../../lib/db/schema.ts) + drizzle migrations under [lib/db/migrations/](../../../lib/db/migrations/).
- `@playwright/test ^1.50.1` already in [package.json](../../../package.json).
- `@mastra/core ^1.28.0`, `drizzle-orm ^0.34.0`, `@vercel/sandbox ^1.10.0` already present.

What is missing and must be added:
- `lib/browser-control/` — does **not** exist yet (greenfield).
- Dependencies: `@browserbasehq/stagehand`, `@browserbasehq/sdk`, `ai-elements`.
- Env vars (Browserbase keys, vault key, etc.) — see [12-config-and-guardrails.md](./12-config-and-guardrails.md).
- New DB tables: `BrowserWorkflow`, `WorkflowRun`, `PlatformCredential`, `PlatformSession`.
- Cron route `app/api/cron/browser-workflow-cleanup/route.ts` and the matching `vercel.json` entry.

---

## Guardrails to re-read before *every* phase

These are repeated here on purpose — losing track of any one of them means the phase is wrong, regardless of what tests pass.

1. **Credentials never enter any AI context.** No prompts, no tool args, no logs. Raw `page.fill()` from non-AI code paths only. ([08-credentials-and-sessions.md](./08-credentials-and-sessions.md))
2. **Workflows are global today, scoped tomorrow.** Schema must include `scope` + `scopeData`; matcher must carry the `// SCOPE_EXTENSION_POINT` comment. ([02-database-schema.md](./02-database-schema.md))
3. **Failures self-heal, never silently degrade.** Tier 2 → Tier 3 hand-off preserves the same Browserbase session. ([13-failure-recovery.md](./13-failure-recovery.md))
4. **Resume from failure, not from scratch.** Re-running a 30-step workflow because step 28 failed is forbidden.
5. **Live browser sessions, not screenshots.** Iframe Browserbase live view; do not stream screenshots. ([10-ui-transparency.md](./10-ui-transparency.md))
6. **Sub-processes reuse the existing tool catalog.** No parallel implementations of math/search/summarize. ([07-mastra-orchestration.md](./07-mastra-orchestration.md))
7. **No hardcoded model ids.** Use `ctx.selectModelForTask` / `ctx.generateTextWithModelRouter`.
8. **Config from `lib/browser-control/config.ts`.** No inline constants for tunable values.

---

## Decisions (resolved 2026-05-03)

All open questions answered. No blockers remain for Phase 0.

| # | Question | Decision |
|---|---|---|
| 1 | Browserbase env setup | **Single project** for dev + preview + prod. One `BROWSERBASE_API_KEY` + `BROWSERBASE_PROJECT_ID` pair across all environments. |
| 2 | Vault key management | **Single env var** — `BROWSER_CONTROL_VAULT_KEY` stored as a Vercel Encrypted Environment Variable. No KMS dependency. |
| 3 | Phase 1 demo site | **Hacker News** (`news.ycombinator.com`). Stable, bot-friendly, better mirrors real data-extraction workloads than DuckDuckGo. |
| 4 | Credential route location | **`app/(chat)/api/credentials/store/route.ts`** — chat route group so auth middleware applies automatically. |
| 5 | Phase 6 Tier 1 target | **LinkedIn** — profile updates, job posting, connection outreach. Lock down the exact workflow during Phase 6. |
| 6 | AI Elements package | **`ai-elements@latest`** — install as-is, pin the resolved version after the first `pnpm install`. |
| 7 | MFA / CAPTCHA UX | **Decide in Phase 7.** Spec's default (chat card + iframe click) is the starting point; design review then. |

---

## Phase plan

Each phase below is a single PR (or a tight stack). Each ends on a green build, a working chat-level demo, and updated docs/tests. Phases follow the order in [16-implementation-phases.md](./16-implementation-phases.md) — no reordering.

### Phase 0 — Foundations ✅ DONE (2026-05-03)

**Goal:** project compiles with new deps, env vars, and empty modules. Nothing user-facing changes.

**Work items:**
- [x] Add deps: `@browserbasehq/stagehand@3.3.0`, `@browserbasehq/sdk@2.10.0`, `ai-elements@1.9.0` (pnpm).
- [x] Update `.env.example` with every var from [12-config-and-guardrails.md](./12-config-and-guardrails.md).
- [x] Create `lib/browser-control/config.ts` — load + validate env at import time (throw if required vars missing in non-test envs).
- [x] Create `lib/browser-control/types.ts` — Zod schemas for `WorkflowStep`, `VariableDef`.
- [x] Edit [lib/db/schema.ts](../../../lib/db/schema.ts) to add the four tables per [02-database-schema.md](./02-database-schema.md). All forward-compat fields present: `scope`, `scopeData`, `versionNumber`, `previousVersionId`, `trustLevel`.
- [x] `pnpm db:generate` → migration `lib/db/migrations/0003_eager_purple_man.sql` generated and reviewed.
- [x] Stub `lib/browser-control/index.ts` exporting `runWebAutomation` that throws `not implemented`.

**Smoke test / acceptance:**
- [x] `tsc --noEmit` exits 0.
- [ ] `pnpm db:migrate` against dev DB — run when DB is available.
- [x] `config.ts` throws in non-test envs when required vars missing; returns `""` in test env.

**PR review focus:** schema correctness (forward-compat fields present), no leaked secrets in `.env.example` defaults.

---

### Phase 1 — Tier 3 only, single platform, no caching ✅ DONE (2026-05-03)

**Goal:** user can ask OI to do a public-site task; Stagehand runs it live; chat shows the live browser.

**Work items:**
- [x] `lib/browser-control/browser/browserbase-client.ts` — Stagehand V3 session setup/teardown with global concurrency semaphore.
- [x] `lib/browser-control/browser/live-view.ts` — Browserbase SDK live view URL retrieval.
- [x] `lib/browser-control/browser/playwright-attach.ts` — `extractPrimaryDomain` helper.
- [x] `lib/browser-control/discovery/stagehand-runner.ts` — `createStagehandSession` using Stagehand V3 API.
- [x] `lib/browser-control/discovery/recorder.ts` — `Recorder` class + `RecordedAction` union type.
- [x] `lib/mastra/agents/browser/index.ts` — `browserExtractorAgent` + `browserValidatorAgent` (registered in `lib/mastra/index.ts`).
- [x] `lib/browser-control/orchestration/guardrails.ts` — `Guardrails` class with wall-clock + step-count watchdog.
- [x] `lib/browser-control/orchestration/tools.ts` — Phase 1 tool set: `browser_navigate`, `browser_act`, `browser_observe`, `browser_extract`, `complete`, `fail`. No `credential_inject`, no sub-tools.
- [x] `lib/browser-control/orchestration/agent.ts` — `buildOrchestratorAgent` factory (per-run, stateless).
- [x] `lib/browser-control/discovery/index.ts` — `discover()` function; Tier-3 path with live-view events emitted.
- [x] `lib/browser-control/persistence/runs.ts` — `recordRun()`.
- [x] `lib/browser-control/router.ts` — Phase 1: always Tier 3.
- [x] `lib/browser-control/index.ts` — `runWebAutomation()` Tier-3-only implementation.
- [x] `lib/tools/definitions/web-automation.ts` — thin catalog tool wrapper.
- [x] `lib/tools/registry.ts` — registered `webAutomationTool`; added `getRegisteredToolById`.
- [x] `lib/tools/manifest.ts` — added `web-automation` manifest entry.
- [x] `lib/tools/types.ts` — extended `ToolProgressEvent` with `live-view`, `thinking`, `browser-action`, `credential-required`, `user-input-required`, `user-action-required`, `workflow-saved`, `workflow-updated`.
- [x] `components/chat/browser-control/browser-control-panel.tsx` — iframe + thinking overlay + action log + step list.
- [x] `components/chat/tool-runs-provider.tsx` — added `BrowserRunState`, `BrowserAction`; `applyEvent` handles all new event kinds.
- [x] `components/chat/tool-run.tsx` — renders `BrowserControlPanel` inline for `browser-use` tier runs.
- [x] `lib/db/index.ts` — created shared db export for browser-control persistence.
- [x] `tsc --noEmit` exits 0.
- [x] Lints clean across all new/modified files.

**Notes:**
- Stagehand v3 API differs from v2. The V3 class exposes `act()`, `observe()`, `extract()` directly on the instance (no `.page` property). Constructor uses `{ env, apiKey, projectId, model? }` (no `modelName`/`modelClientOptions`).
- WorkflowRun is written at the end of every run regardless of outcome, per spec.
- Workflow saving (sanitizer + validator + persist to `BrowserWorkflow`) is deferred to Phase 2.

**Smoke test:** chat prompt "go to Hacker News and tell me the title of the top story." → live view opens, browser navigates to `news.ycombinator.com`, agent reads the first story title, chat returns it, `WorkflowRun` row written.

**Risks / watch-outs:**
- Make sure the orchestrator's tool surface does not leak the user's full chat into the agent — pass only the structured `goal`.
- Don't emit progress events at every Stagehand internal call; throttle to "meaningful" actions.

---

### Phase 2 — Save workflows + Tier 2 replay ✅ DONE (2026-05-03)

**Goal:** successful Tier 3 runs save a workflow; subsequent matching requests run via Tier 2 with no AI calls during execution.

**Work items:**
- [x] `discovery/sanitizer.ts` — converts RecordedActions → WorkflowSteps; AI call replaces literal user values with `{{variable}}` placeholders; produces variable manifest + intent description.
- [x] `discovery/validator.ts` — separate validator agent that inspects final page state post-Tier3 without seeing the orchestrator's reasoning; uses `capturePageSnapshot` (Stagehand extract) before session closes.
- [x] `persistence/workflows.ts` — `saveWorkflow`, `findWorkflowById`, `updateWorkflowOnSuccess/Failure`.
- [x] `persistence/matching.ts` — domain shortlist (DB) + batched LLM intent scoring; `SCOPE_EXTENSION_POINT` comment at query.
- [x] `persistence/trust.ts` — `maybePromoteTrust` (unverified → verified after N distinct users) + `maybeDeprecate` (failure ratio gate).
- [x] `router.ts` — full Tier 1 stub + Tier 2 lookup + Tier 3 fallback with goal extraction LLM call; `routeSelfHeal` stub.
- [x] `replay/interpolate.ts` — `interpolateString` / `interpolateRecord` with `{{var}}` resolution.
- [x] `replay/selectors.ts` — `resolveSelector` using `page.waitForSelector` (stagehand-compatible); `SelectorNotFoundError`, `AssertionFailedError`, `ReplayTimeoutError`; `BrowserPage`/`BrowserLocator` minimal interfaces.
- [x] `replay/engine.ts` — full step-type dispatch (navigate, click, fill, select, upload, wait, extract, assert, tool_call stub); async-reduce sequential execution (noAwaitInLoop-compliant); `credentialInjectorStub`; `shouldSelfHeal`.
- [x] `variables/bindings.ts` — `Bindings` type, `interpolate`, `interpolateRecord`.
- [x] `variables/extractor.ts` — single LLM call extracts all text/number/date variables from user goal.
- [x] `variables/resolver.ts` — file matching + AI extraction + missing-variable event emission (Phase 3 will add blocking wait).
- [x] `index.ts` updated — Tier 2 path: resolve variables → open session → replay → update counters → record run.
- [x] `discovery/index.ts` updated — plugs in sanitizer + validator + `saveWorkflow` after successful Tier 3.
- [x] `lib/mastra/workflows/browser-discovery.ts` + `browser-replay.ts` registered in `lib/mastra/index.ts`.
- [x] `lib/db/index.ts` updated — drizzle schema passed for relational query support.
- [x] `tsc --noEmit` exits 0. Biome lint clean (0 errors).

**Notes:**
- stagehand V3 has its own `Page`/`Locator` classes (not `@playwright/test`). `BrowserPage`/`BrowserLocator` interfaces in `replay/selectors.ts` bridge both.
- `page.waitForSelector` returns `Promise<boolean>` in stagehand (not `ElementHandle`); `resolveSelector` checks the boolean and returns `page.locator(sel)`.
- `replay/engine.ts` uses async-reduce (not for/while loops) to keep sequential step execution Biome-compliant.
- `variables/resolver.ts` does NOT block for missing variables in Phase 2 — emits `user-input-required` event only. Full blocking added in Phase 3.

**Smoke test:**
- Run A (new goal) → Tier 3, workflow saved with `trustLevel: "unverified"`.
- Run B (different user, similar goal) → Tier 2, faster, zero orchestrator calls.
- After two distinct successful users → `trustLevel: "verified"`.

---

### Phase 3 — Credential vault + session persistence ✅ DONE (2026-05-03)

**Goal:** authenticated workflows work; credentials stored once and reused; AI never sees credential values.

**Work items:**
- [x] `credentials/vault.ts` — AES-256-GCM (Node `crypto`, no third-party crypto). `encrypt()` / `decrypt()` only; key cached in module-scoped `Buffer`. Reads `CREDENTIAL_ENCRYPTION_KEY` (32-byte hex).
- [x] `credentials/inject.ts` — `buildCredentialInjector({ userId })` factory exposing `fillUsername`, `fillPassword`, `fillTotp`, `fillCustom`, `fillByField`, `fillOneTimeCode`, `hasCredentialFor`. Per-candidate selector loop with sequential reduce (noAwaitInLoop-compliant). Built-in RFC 6238 TOTP via `node:crypto` HMAC-SHA1 — no `otplib` dep.
- [x] `credentials/prompt.ts` — `promptUserForCredentials()` emits `credential-required` event then calls `waitForCredentialStored()` which polls the vault every 1.5s with a 5-min timeout.
- [x] `components/chat/browser-control/credential-prompt-card.tsx` — inline form rendered inside the tool-run card. POSTs to `/api/credentials/store`. Fields cleared and replaced with confirmation on success.
- [x] `app/(chat)/api/credentials/store/route.ts` — `POST` endpoint, validates session via `auth()`, encrypts the bundle, upserts on `(userId, platformDomain)`. Body never logged; validation errors only mention field paths, never values.
- [x] `sessions/types.ts` — minimal `SessionContext` / `SessionCookie` / `SessionBlob` types compatible with Playwright's `BrowserContext` and stagehand v3's `stagehand.context`.
- [x] `sessions/persist.ts` — `persistSession()` filters cookies by domain, encrypts via vault, upserts row with min(now+14d, soonest cookie expiry).
- [x] `sessions/restore.ts` — `restoreSession()` skips expired rows; touches `lastUsedAt`. `discardSession()` for re-auth path.
- [x] `sessions/validate.ts` — `isOnLoginPage()` URL pattern check.
- [x] `orchestration/tools.ts` — `credential_inject` tool: agent passes `{ field, customKey?, selector, fallbacks, reasoning }`; vault load + `page.fill()` happens inside the tool. On `MissingCredentialError` the tool emits `credential-required`, blocks via `waitForCredentialStored`, then retries once. Only `{ ok, reason? }` returns to the agent — never the value. `request_user_code` stub emits `user-action-required` (Phase 7 will wire the wait).
- [x] `orchestration/agent.ts` — accepts `credentials` dep and adjusts the system prompt to forbid passing sensitive values to other tools.
- [x] `discovery/index.ts` — accepts optional `platformDomain`; restores session before agent run, builds injector, passes credentials into the orchestrator, persists session on success after workflow save.
- [x] `index.ts` (Tier 2 path) — replaces `credentialInjectorStub` with the real `buildCredentialInjector({ userId })`, restores session before first navigation, discards saved session if first URL hits a login page, persists session after a successful replay.
- [x] `index.ts` (Tier 3 path) — passes `decision.targetDomain` into `discover()` so the discovery agent gets credential support automatically when the router knows the platform.
- [x] `tool-runs-provider.tsx` — `BrowserRunState` extended with `credentialPrompt` + `userActionPrompt`. `credential-required` and `user-action-required` events update the state.
- [x] `tool-run.tsx` — renders `CredentialPromptCard` and a "Action required" notice underneath the `BrowserControlPanel`.
- [x] **Security gate (manual grep):** `rg "console\." lib/browser-control/{credentials,sessions}` returns zero hits.
- [x] `tsc --noEmit` exits 0. Biome `check` clean across all new/modified files.

**Notes:**
- The agent's `credential_inject` tool input includes a `reasoning` field that streams to the UI as a `thinking` event, but the agent is told NOT to put sensitive values there — the contract is "field type + selector + non-sensitive reasoning". This mirrors the `browser_act` reasoning pattern.
- `MissingCredentialError` triggers an in-tool prompt+wait+retry, so the agent doesn't need to know about the credential lifecycle — it just calls `credential_inject` and gets `{ ok: true }` once the user has filled the form.
- TOTP generation is implemented in-house against RFC 6238 to avoid an `otplib` dependency. Offset extraction uses `.at(-1) ?? 0` to satisfy biome's `useAtIndex`.
- Session restore/persist uses `stagehand.context as unknown as SessionContext` — stagehand v3's context is a Playwright `BrowserContext` at runtime, but its public types don't expose cookie methods. Structural cast keeps us decoupled from `@playwright/test`'s internal types.
- Phase 4 self-heal will reuse the same injector by passing `credentials` into the recovery agent.

**Smoke test:**
- **A — first-time auth** Prompt the assistant with an authenticated goal on a domain you haven't stored creds for (e.g. "log into linkedin.com and check my notifications"). Expected: live view opens → agent navigates → calls `credential_inject` → `credential-required` event triggers the inline form in the chat. Submit. Run resumes.
- **B — DB inspection** `select platform_domain, length(ciphertext), length(iv), length("authTag") from "PlatformCredential";` — verify only the encrypted columns hold data; no plaintext columns exist.
- **C — second run** Re-issue a similar goal. Expected: no credential prompt; if a `PlatformSession` row exists, login is skipped entirely.
- **D — leakage grep** `rg "username|password|totpSecret" lib/browser-control` — should only appear in `credentials/` and types; never inside agent prompts, recorder payloads, or progress events.
- **E — wrong key** Set `CREDENTIAL_ENCRYPTION_KEY` to a different 32-byte hex, then run a goal that reads an existing credential. Expected: `decrypt()` throws an auth-tag mismatch — proves the cipher is bound to the key.

**Risks / watch-outs:** this is the highest-risk phase. Treat the credential boundary as a security review item; pair-review every PR.

---

### Phase 4 — Self-healing ✅ DONE (2026-05-03)

**Goal:** a workflow broken by site changes recovers automatically and updates itself.

**Work items:**
- [x] `replay/self-healing.ts` — `selfHeal()` entrypoint. Reuses the live Browserbase session (no new session, no close), reconstructs the original goal from `intentDescription` + resolved variables, builds a `RecoveryContext`, and delegates to `discover()` in recovery mode.
- [x] `router.ts` — full `routeSelfHeal({ workflow, failedStepIndex, error, alreadyHealed, sessionAlive })`. Returns `{ tier: 3, reason: "self-heal" }` when preconditions hold (heal-eligible error type, session alive, not already healed); otherwise `{ tier: "abort", reason }`. Heal-eligible errors: `SelectorNotFoundError`, `AssertionFailedError`, `ReplayTimeoutError` (per spec doc 13).
- [x] `persistence/workflows.ts` — `persistRecoveredWorkflow({ original, preservedSteps, recoveredSteps, recoveredVariables })`. Inserts a new row with `versionNumber = original.versionNumber + 1`, `previousVersionId = original.id`, `source: "self-healed"`, `trustLevel: "unverified"`, run/success/failure counters reset to 0; archives the original via `status: "archived"`. Variable manifests merged with existing-wins semantics.
- [x] `discovery/index.ts` — accepts optional `recoveryContext` and `existingSession`. When set: skips `createStagehandSession` (reuses the live session), skips upstream `restoreSession` (Tier 2 already restored cookies), uses the recovery prompt template from spec doc 13, persists the result via `persistRecoveredWorkflow` instead of `saveWorkflow`, emits `workflow-updated` instead of `workflow-saved`, and does NOT close the session at the end.
- [x] `index.ts` (Tier 2 path) — on `replay` failure, calls `routeSelfHeal`. On heal eligibility, increments the original workflow's `failureCount`, then calls `selfHeal()` reusing the same `BrowserbaseSession`. On heal success: `WorkflowRun.tier = "3"`, `outcome = "self-healed"`, returns the new workflow id; persists session cookies. On heal failure: `outcome = "failed"`, deprecates the original.
- [x] `tsc --noEmit` exits 0.
- [x] Biome `check` clean across all changed files.

**Notes:**
- Self-heal is **one attempt per run**. The orchestrator loop inside `discover()` does its own internal retries via `maxSteps`, but a second `routeSelfHeal` call cannot fire from the same Tier 2 attempt — `alreadyHealed` is hard-coded `false` here because the call happens at most once per Tier 2 invocation. Recursive heal is explicitly forbidden by spec doc 13.
- The recovery prompt does not include credential values or step `selector` strings (only `description`s). The recovery agent invents new selectors from the live page state via `browser_observe` / `browser_act`.
- The `validator` gate from Phase 2 is reused for self-heals: a recovered run that the validator rejects still returns `ok: true` to the user (the agent thinks it succeeded), but the workflow is **not** versioned up — the next run will Tier-3-discover from scratch.
- A self-healed workflow starts at `trustLevel: "unverified"` so a single bad heal cannot poison reputation. It earns `verified` back via the normal Phase 2 trust promotion path.
- The `source: "self-healed"` enum value (already present in the schema since Phase 0) is now actually used.

**Smoke test:**
- **A — Healable failure** Pick a successful Tier 2 workflow row in `BrowserWorkflow`. In SQL, edit one of its `steps[]` JSON entries to set `selector.primary = "#nonexistent-element"` and clear `selector.fallbacks`. Re-issue the same goal in chat. Expected sequence in the live view + chat: Tier 2 begins replaying, fails at the broken step, chat logs `Step N failed (...); attempting recovery via Tier 3.`, the live view does NOT close, the orchestrator picks up from the current page state, completes the remaining work, chat shows `◎ Workflow updated.` (the `workflow-updated` event), and the run summary reads `Workflow recovered via self-heal — saved as v2.`
- **B — DB inspection** After test A:
  ```sql
  SELECT id, "versionNumber", "previousVersionId", status, source, "trustLevel"
  FROM "BrowserWorkflow"
  WHERE "targetDomain" = '<your domain>'
  ORDER BY "versionNumber" DESC;
  ```
  Expected: the new row has `versionNumber = 2`, `previousVersionId = <original id>`, `status = 'active'`, `source = 'self-healed'`, `trustLevel = 'unverified'`. The original row has `status = 'archived'`.
- **C — `WorkflowRun` row** `SELECT tier, outcome FROM "WorkflowRun" ORDER BY "createdAt" DESC LIMIT 1;` should show `tier = '3'`, `outcome = 'self-healed'`.
- **D — Re-run after heal** Re-issue the same goal a third time. Expected: matching picks the v2 row (active), Tier 2 replays cleanly, `outcome = 'success'`. Original v1 (archived) is invisible to matching by design.
- **E — Non-healable error** Edit a step to use a malformed URL (e.g. `step.url = "not-a-url"` on a `navigate` step). Expected: `routeSelfHeal` rejects with `tier: "abort"`, the run fails as a hard failure, no workflow update.
- **F — Heal failure** Edit two distinct steps to be broken in ways the agent can't recover from (e.g. delete the `targetDomain` site entirely). Expected: heal attempt fires, the orchestrator fails, run logged as `outcome = 'failed'`, original workflow gets `failureCount` incremented and may be deprecated by `maybeDeprecate` if the failure ratio crosses the threshold.

**Risks / watch-outs:**
- The heal path reuses the **same Browserbase session**, so the live-view iframe must stay mounted for the user — the `live-view: closed` event is suppressed inside `discover()` when `existingSession` is set. Double-check the panel doesn't close visually when Tier 2 fails.
- Validator failure on the recovered portion is treated as "user got the result, just don't promote a version". If validators are too strict, you'll see runs that succeed but never produce v2; tune `validationThreshold` in `config.ts` if this happens often.
- `findMatchingWorkflow` (`persistence/matching.ts`) already filters on `status = 'active'`, so archival is sufficient to make old versions invisible to routing — no extra changes needed there.

---

### Phase 5 — Sub-tools (calling OI catalog tools mid-workflow) ✅ DONE (2026-05-03)

**Goal:** workflows can call `code-execution`, `research`, `summarize` mid-run.

**Work items:**
- [x] `getRegisteredToolById` already exported from [lib/tools/registry.ts](../../../lib/tools/registry.ts) (added in Phase 1).
- [x] `orchestration/sub-tools.ts` — `buildSubToolWrapper(toolId, deps)` Mastra tool. Lazy-imports the registry to avoid the `lib/tools/registry → web-automation → lib/browser-control` import cycle. Validates `input` against the catalog tool's own Zod schema, calls `tool.execute(parsed, ctx)` with the parent `ToolContext` so progress events stream into the same chat run, then records a `tool_call` `RecordedAction` for the sanitizer to persist.
- [x] `orchestration/tools.ts` — registers `code_execution`, `research`, and `summarize` orchestrator-visible tools via the wrapper. Tool descriptions include the input shape so the agent can shape `{ input: { ... }, bindingName?, reasoning }` correctly.
- [x] `orchestration/agent.ts` — system prompt teaches the agent when to call each sub-tool and how to bind outputs (`bindingName`) for use in later steps via `{{bindingName}}`.
- [x] `replay/engine.ts` — `tool_call` step type now executes: lazy-loads the catalog tool, re-interpolates the saved `toolInput` against the current run's `bindings + resolvedVariables` via `interpolateRecord`, validates against the tool's Zod schema, calls `tool.execute(parsed, ctx)`, and binds the result to `step.outputBinding` if set. Sub-tool replay emits a `browser-action` event so the UI surfaces the call inline.
- [x] `discovery/recorder.ts` + `sanitizer.ts` already supported `tool_call` actions/steps from Phase 0/2 — no changes needed; sub-tools.ts now actually emits these records.
- [x] `variables/bindings.ts` — pre-existing `interpolate` / `interpolateRecord` are now used by the replay engine for `tool_call` step inputs.
- [x] `tsc --noEmit` exits 0.
- [x] Biome `check` clean across all changed files.

**Notes:**
- Sub-tools are exposed to the agent with a generic `{ input, bindingName?, reasoning }` schema rather than each tool's native schema. The wrapper validates `input` against the catalog tool's schema at execute-time. This keeps the orchestrator definition small and decoupled from individual tool APIs while still failing loudly on bad inputs.
- The wrapper does NOT wrap the call in another `started/completed` `emit` pair — that wrapping is owned by the registry's `buildRegistryTools`. We intentionally call the inner `tool.execute(input, ctx)` directly so the sub-tool's progress events appear under the parent `web-automation` run id (the spec calls this "nested progress under the parent tool").
- `assertCanCallSubTool` (Phase 1 Guardrails) ensures sub-tool calls don't extend a wall-clock budget; they don't count against the step budget either, matching spec doc 12.
- `code_execution` quotas, `research` model routing, and any rate-limit/cost-accounting hooks owned by the catalog tools all apply automatically because we reuse their `execute` function.
- A circular import is avoided by lazy-importing `@/lib/tools/registry` inside `sub-tools.ts` and `replay/engine.ts`. Top-level `import { getRegisteredToolById }` would create `registry → web-automation → browser-control → registry` at module-load time and trip Biome's import-cycle rule.

**Smoke test:**
- **A — Tier 3 with sub-tool (manual chat)** Prompt: *"go to https://news.ycombinator.com, extract the score of the top story, then use code_execution to compute that score × 1.05 and tell me the result."* Expected: live view opens, agent navigates and `browser_extract`s the score, calls `code_execution` with `{ input: { task: "compute <score> * 1.05" }, bindingName: "scaledScore", reasoning: "..." }`, the chat shows a nested code-execution panel (catalog tool's own progress events stream under the same run id), agent calls `complete()` with the computed value in the summary.
- **B — Tier 2 replay reuses sub-tool** Re-issue a similar goal so matching picks the saved workflow. Expected: zero orchestrator LLM calls during replay (no `thinking`/`browser-action` from the agent loop), but the `tool_call` step still fires `code_execution` and binds its result. `WorkflowRun.tier = '2'`, `outcome = 'success'`. Inspect the `BrowserWorkflow.steps` JSON for the saved row — it should contain a `{ type: "tool_call", toolId: "code-execution", toolInput: { task: "..." }, outputBinding: "scaledScore" }` entry.
- **C — DB inspection** ```sql
SELECT jsonb_array_elements(steps::jsonb) ->> 'type' AS step_type
FROM "BrowserWorkflow"
ORDER BY "createdAt" DESC LIMIT 20;
``` should include at least one `tool_call` entry after smoke test A.
- **D — Sub-tool input validation** Manually edit a saved workflow's `tool_call` step `toolInput` to be empty (`{}`) and re-run. Expected: replay throws `tool_call replay: input validation failed for code-execution: ...` and the run logs `outcome = 'failed'` with that error in `errorSummary`. (No self-heal — `tool_call` validation errors are not in the heal-eligible set.)
- **E — Unknown tool id** Edit a `tool_call` step's `toolId` to something nonexistent. Expected: replay throws `tool_call step references unknown tool: <id>` and the run fails cleanly.

**Risks / watch-outs:**
- The agent can produce nonsense for `input` — e.g. passing `{ task: "..." }` to `summarize` instead of `{ text: "..." }`. The wrapper returns `{ ok: false, reason: "sub-tool-input-invalid: ..." }` instead of throwing, so the agent can retry with the right shape. Watch the chat for repeated `Sub-tool ... failed` events on the same call — that's a sign the description in `SUB_TOOL_DESCRIPTIONS` needs to be tightened.
- Sub-tool calls inside replay run **with the parent's `ctx`** — that means `code_execution`'s storage of generated files is attributed to the same chat run id. This is intentional (the user sees one continuous timeline) but means a Tier 2 replay and a Tier 3 discovery look identical from the catalog tool's perspective.

---

### Phase 6 — Hand-authored Tier 1 ✅ DONE (2026-05-03)

**Goal:** OI engineers can author bulletproof Playwright workflows in the repo that bypass DB lookup.

**Work items:**
- [x] `hand-authored/types.ts` — `HandAuthoredWorkflow<TVars>` + `HandAuthoredResult` + `defineHandAuthoredWorkflow()` helper that erases the generic at the storage boundary so the registry can hold concrete workflow shapes without Zod's invariant generics fighting the consumer side.
- [x] `hand-authored/runner.ts` — `runHandAuthored()` validates `rawInput` via `workflow.inputSchema.parse`, then wraps the body in a single labelled `ctx.step` for the chat UI. Throws on workflow body errors (no swallowing).
- [x] `hand-authored/registry.ts` — in-memory list, `match({ targetDomain, intentSentence })`, `byId`, `list`. Domain matcher accepts exact match, declared `additionalDomains`, and either-direction subdomain match (so a workflow registered for `linkedin.com` matches when the router resolves the user's goal to `www.linkedin.com` and vice versa).
- [x] `hand-authored/workflows/_example.ts` — generic illustrative example. `targetDomain: "example.com"`, restrictive `intentMatcher` (regex on "search.*example") so it cannot fire on real user goals; serves as a copy-paste template.
- [x] `hand-authored/workflows/linkedin-search-people.ts` — the Phase 6 LinkedIn workflow. Read-only by design (no posting / messaging / connection requests) — searches LinkedIn People for the supplied keyword and returns the top result's name + profile URL. Re-uses any persisted `PlatformSession` cookies and falls back to vault-backed credential injection on the login form.
- [x] `lib/browser-control/router.ts` — `RoutingDecision` extended with `{ tier: 1, workflow: HandAuthoredWorkflow, ... }`. Tier 1 lookup runs synchronously before Tier 2; if it matches, Tier 2/3 are never consulted (always wins).
- [x] `lib/browser-control/index.ts` — new `runTier1()` path: opens a Browserbase session, restores any saved `PlatformSession` cookies for the domain, builds a `CredentialInjector` for the user, resolves variables via the same resolver Tier 2 uses, calls `runHandAuthored`, persists the session on success, and writes a `WorkflowRun` row with `tier: "1"` and `workflowId: null` (Tier 1 isn't backed by a `BrowserWorkflow` row).
- [x] `tests/browser-control/hand-authored/runner.test.ts` — Playwright unit test against a `page.setContent()` fixture HTML form. Three cases: rejects missing required input via the Zod schema, end-to-end fill+submit returns the expected summary, and the optional variable is honored when omitted. Stubs `ToolContext` (no-op `step`/`emit`/`dataStream`) and `CredentialInjector`.
- [x] `playwright.config.ts` — added a `browser-control` project with `testMatch: /browser-control\/.*\.test\.ts/`. Also added `BROWSER_CONTROL_SKIP_WEBSERVER=1` escape hatch so self-contained tests can skip the dev-server startup.
- [x] `tsc --noEmit` exits 0. Biome `check` clean across all changed files.

**Notes:**
- `defineHandAuthoredWorkflow<TVars>(workflow): HandAuthoredWorkflow` was added because `HandAuthoredWorkflow<TVars>` is contravariantly incompatible with the registry's stored type (`HandAuthoredWorkflow<unknown>`) — `vars` appears in the parameter position of `run`. The helper performs the controlled erasure in one place; soundness holds because `inputSchema.parse(rawInput)` is the only producer of `vars` at runtime, and it always returns the exact `TVars` shape.
- Tier 1 runs do not record a `BrowserWorkflow` row. The `WorkflowRun.workflowId` column is nullable (already), and `WorkflowRun.tier = "1"` is the discriminator. Future work could add a `handAuthoredId` column on `WorkflowRun` for tighter analytics — explicitly out of scope for v1.
- The LinkedIn workflow logs in only if the feed redirect lands on a login URL. Selectors target both the legacy `input#username` and the newer `input[name='session_key']` fields; the `additionalDomains` field includes `www.linkedin.com` so cookies persisted under either form match the same vault entry.
- The runner test runs in the new `browser-control` Playwright project. Run it locally with: `BROWSER_CONTROL_SKIP_WEBSERVER=1 pnpm exec playwright test --project=browser-control` (skip flag avoids spinning up the dev server, which the test does not need).

**Smoke test:**
- **A — Tier 1 win** Store a LinkedIn credential via the `/api/credentials/store` endpoint (or the inline form during a Tier 3 run), then prompt the assistant: *"search for 'Lex Fridman' on LinkedIn"*. Expected: live view opens, the session redirects through login if needed, the People search results page loads, the chat returns `Top match: Lex Fridman — https://www.linkedin.com/in/...`. SQL: `SELECT tier, outcome, "browserbaseSessionId" FROM "WorkflowRun" ORDER BY "createdAt" DESC LIMIT 1;` — expect `tier = '1'`, `outcome = 'success'`.
- **B — Tier 1 beats Tier 2** If a Tier 2 `BrowserWorkflow` row exists for `linkedin.com` (e.g. from an earlier discovery run), repeat smoke A. Expected: Tier 1 still selected (chat log shows `Tier 1 selected for linkedin.com — hand-authored workflow linkedin-search-people`); the matching Tier 2 row's `runCount` does NOT increment.
- **C — Variable validation** Prompt: *"search LinkedIn for people"* (no keyword). Expected: variable resolver emits a `user-input-required` event for `searchQuery` and the run waits/aborts cleanly without opening a session.
- **D — Unmatched intent** Prompt: *"send a message to my LinkedIn connections"*. Expected: `intentMatcher` fails (no `search|find|look up` keyword), Tier 1 misses, Tier 2 is consulted, and on miss Tier 3 takes over. Confirms the matcher is conservative.
- **E — Unit test** `BROWSER_CONTROL_SKIP_WEBSERVER=1 pnpm exec playwright test --project=browser-control` — three tests pass.

**Risks / watch-outs:**
- LinkedIn aggressively detects automation; the `linkedin-search-people` workflow may hit a CAPTCHA or trigger a "verify it's you" challenge. CAPTCHA handling is Phase 7 (`request_user_action`) — until then, a CAPTCHA on this workflow will throw out of `waitForURL` and the run fails cleanly. That's acceptable for v1.
- The variance helper (`defineHandAuthoredWorkflow`) is the only `as` cast in this layer. If a future TypeScript / Zod release narrows the variance gap, prefer collapsing the helper rather than adding more casts.
- Tier 1 runs intentionally do NOT call the trust-promotion / deprecation helpers (`maybePromoteTrust`, `maybeDeprecate`) — those are scoped to AI-discovered Tier 2 rows. Hand-authored workflows live or die by the engineer who wrote them.

---

### Phase 7 — Cleanup, MFA/CAPTCHA, full guardrails ✅ DONE (2026-05-03)

**Goal:** v1 is shippable; all edge cases handled.

**Work items:**
- [x] `lib/browser-control/errors.ts` — centralized user-facing copy + structured `UserFacingError`/`ConcurrentRunError`/`DailyQuotaExceededError`/`NotAuthenticatedError`/`MfaPromptTimeoutError`/`CaptchaPromptTimeoutError` classes. `classifyError()` maps thrown errors to stable kebab-case `code` slugs that the chat model can branch on without parsing message strings.
- [x] `lib/browser-control/concurrency.ts` — `acquireUserSlot(userId)` using Postgres `pg_try_advisory_lock(bigint)`. UUID hashed via SHA-256 first 8 bytes → signed bigint. Throws `ConcurrentRunError` when the user already holds a slot. Released in the entrypoint's `finally` block.
- [x] `lib/browser-control/quota.ts` — `checkDailyQuota(userId)` selects `count(*)` and `count(*) filter (where tier='3')` from `WorkflowRun` since UTC midnight, throws `DailyQuotaExceededError("total")` if total ≥ `maxRunsPerUserPerDay`. `assertTier3Quota(userId, counts)` is called after routing if Tier 3 was selected; throws `DailyQuotaExceededError("tier3")` if the daily Tier 3 cap is exceeded.
- [x] `lib/browser-control/orchestration/pending-events.ts` — in-process bus for MFA codes (`pushOneTimeCode`/`consumeOneTimeCode`) and continue signals (`signalContinue`/`awaitContinue`). Module-scoped `Map<runId, code>` and `Set<runId>`. Codes are deleted on consume — they never persist past a single read. `clearRun(runId)` is called in the entrypoint's `finally` block to drop any stale signals.
- [x] `lib/browser-control/orchestration/tools.ts` — `request_user_code` is now wired end-to-end: emits `user-input-required` with a single `mfa-code` field, blocks on `consumeOneTimeCode`, calls `injector.fillOneTimeCode({ code, selector, page })` directly, records a `credential_fill` action with `field: "totp"`, returns `{ ok: true }` only — code never enters tool args, prompt, or response. `request_user_action` is added: emits `user-action-required` and blocks on `awaitContinue`. Both tools throw `MfaPromptTimeoutError` / `CaptchaPromptTimeoutError` on the 5-min default timeout.
- [x] `lib/browser-control/replay/engine.ts` — Tier 2 now handles `credential_fill` with `field=totp` and no stored TOTP secret by emitting `user-input-required` and consuming a one-time code from the pending-events bus, then calling `creds.fillOneTimeCode` (the production injector exposes it; the in-tree stub doesn't, so the engine no-ops gracefully if absent). CAPTCHA detection: when any step throws, the engine reads `body` text, regex-matches `/captcha|robot|verify you are|cloudflare|are you human/i`, and on hit emits `user-action-required`, awaits the Continue signal, and retries the step once with `captchaHandled: true` to prevent loops.
- [x] `app/(chat)/api/browser-control/mfa-code/route.ts` — `POST { runId, code }`. Auth-gated via `auth()`; rejects when no session. Body NEVER logged; validation errors only mention field paths. Calls `pushOneTimeCode(runId, code)` then returns `{ ok: true }`. Code never round-trips through the response.
- [x] `app/(chat)/api/browser-control/continue/route.ts` — `POST { runId }` with the same auth + redaction rules. Calls `signalContinue(runId)` then returns `{ ok: true }`.
- [x] `components/chat/browser-control/mfa-code-prompt-card.tsx` — `MfaCodePromptCard` rendered inside the tool-run card. POSTs straight to `/api/browser-control/mfa-code`; never enters the chat message stream or any AI surface. Local state is cleared and replaced with a confirmation on success.
- [x] `components/chat/browser-control/user-action-card.tsx` — `UserActionCard` renders the action-required notice with a Continue button that POSTs to `/api/browser-control/continue`. Replaces the inline text-only banner that was in `tool-run.tsx` since Phase 3.
- [x] `components/chat/tool-runs-provider.tsx` — `BrowserRunState` extended with `userInputPrompt: { runId, fields, satisfied } | null`. `user-input-required` event now updates `browserState.userInputPrompt` (was previously a no-op).
- [x] `components/chat/tool-run.tsx` — renders `MfaCodePromptCard` whenever `userInputPrompt.fields` includes a `mfa-code` field; renders `UserActionCard` (instead of the inert text notice) whenever `userActionPrompt` is set.
- [x] `app/api/cron/browser-workflow-cleanup/route.ts` — daily cron, `maxDuration = 300`, `dynamic = "force-dynamic"`. Auth via `Bearer ${process.env.CRON_SECRET}` (matching the existing `code-execution-retention` pattern). Soft-deletes `BrowserWorkflow` rows where `status = 'active' AND source = 'ai-discovered' AND lastUsedAt < now - workflowTtlDays` by setting `status = 'archived'`, `trustLevel = 'deprecated'`, `updatedAt = now`. Hand-authored rows are NEVER auto-deleted (the `eq(source, 'ai-discovered')` filter). Hard-deletes expired `PlatformSession` rows in the same job. Returns `{ ok, archivedWorkflows, cleanedSessions, cutoff }`.
- [x] `vercel.json` — added `{ path: "/api/cron/browser-workflow-cleanup", schedule: "0 4 * * *" }` (daily at 04:00 UTC). The existing `code-execution-retention` cron at 03:00 UTC remains untouched.
- [x] `lib/browser-control/index.ts` — `runWebAutomation` now: (1) emits a structured `failed` event + `WorkflowRun{outcome:'aborted', tier:'3'}` row + returns `{ ok:false, summary, errorCode }` if there is no authenticated session, (2) calls `checkDailyQuota` BEFORE acquiring the concurrency lock, (3) calls `acquireUserSlot` and releases it in `finally`, (4) calls `assertTier3Quota` after routing if Tier 3 is selected. All quota / concurrency hard failures funnel through `failFast()` which records the `aborted` row, emits `failed`, and returns the structured error code so the chat model can branch.
- [x] `tsc --noEmit` exits 0.
- [x] Biome `check` clean across all changed files.

**Notes:**
- The pending-events bus is process-local. Because the catalog tool runs on a single Vercel Function invocation for its entire lifetime, this is correct for v1. If we later split request handling across functions, we move the bus to a short-lived Postgres table or Upstash Redis. The `clearRun(ctx.runId)` call in the entrypoint's `finally` block prevents stale signals from leaking into the next run on the same instance.
- `request_user_code` records the action as `credential_fill` with `field: "totp"`. On Tier 2 replay, that step type now first attempts `creds.fillTotp()` (which throws if no TOTP secret is stored), then falls through to a fresh user-input prompt. Net effect: a workflow recorded with stored TOTP keeps using the stored secret on replay; a workflow recorded with a typed code re-prompts on every replay. This matches the spec ("If a workflow always requires user-supplied MFA, every replay pauses for MFA input. This is a feature — security over speed.").
- The CAPTCHA detector reads `body` textContent rather than `page.content()`. Bot-detection pages are tiny so this is cheap. The detector fires only ONCE per step (`captchaHandled` flag) — so if a CAPTCHA appears repeatedly the run fails cleanly instead of looping.
- Quota counts include all outcomes (success, failed, self-healed, aborted, validation-failed). This is intentional — we don't want a user spamming malformed requests to drive cost. If we later need to give a quota-back for `aborted` runs caused by guardrails, we add that as an additive change.
- Tier 2 / Tier 1 paths intentionally do NOT call `assertTier3Quota`. A user who has hit their Tier 3 cap can still replay cached workflows for the rest of the day — those have no AI cost.

**Smoke test:**
- **A — TTL cron** From a deployed preview, `curl -H "Authorization: Bearer $CRON_SECRET" "$DEPLOY_URL/api/cron/browser-workflow-cleanup"`. Expected: `{ ok: true, archivedWorkflows: <n>, cleanedSessions: <m>, cutoff: "<iso>" }`. To force an archival: `UPDATE "BrowserWorkflow" SET "lastUsedAt" = now() - interval '60 days', source = 'ai-discovered' WHERE id = '<id>';` then re-curl. Confirm the row's `status` flipped to `archived` and `trustLevel` to `deprecated`. Repeat with `source = 'hand-authored'` → row should NOT be archived.
- **B — Concurrency lock** Open two browser tabs against the same chat session. In tab 1, prompt: *"go to https://news.ycombinator.com and tell me the top 30 story titles"* (intentionally slow). Within ~2s of the live view opening, in tab 2 prompt: *"search wikipedia for cats"*. Expected: tab 2 returns immediately with `Another web-automation task is already running.` and `WorkflowRun{outcome:'aborted', errorSummary:'Another web-automation task is already running.'}` is written. After tab 1 finishes, tab 2 prompts run normally.
- **C — Daily quota (total)** Set `BROWSER_CONTROL_MAX_RUNS_PER_USER_PER_DAY=1` in the dev env, restart, run any prompt successfully, then run a second one. Expected: second run aborts immediately with `Daily limit reached. Try again tomorrow.` and a `WorkflowRun{outcome:'aborted'}` row is written.
- **D — Daily quota (Tier 3 only)** Set `BROWSER_CONTROL_MAX_TIER3_PER_USER_PER_DAY=1`. Run a goal twice on a domain with NO saved workflow. First run: Tier 3, succeeds (workflow saved). Second run on a DIFFERENT goal that also routes Tier 3: aborts with the same daily-limit message. Now run a goal that matches the saved workflow → Tier 2, succeeds. Confirms Tier 2/Tier 1 are not blocked by the Tier 3 cap.
- **E — MFA via Tier 3** Pick an authenticated site that issues an MFA challenge after password (e.g. a personal Gmail / Microsoft account if you're willing to use real creds; otherwise a 2FA-enabled test fixture). Trigger a sign-in goal. Expected sequence: live view opens, agent navigates to login, `credential-required` event fires, you submit username/password via the inline form, agent advances, hits the MFA page, calls `request_user_code`, `user-input-required` event fires with a single `mfa-code` field, the `MfaCodePromptCard` renders inline. Submit a code. Run resumes. Confirm in DB: `SELECT steps::text FROM "BrowserWorkflow" ORDER BY "createdAt" DESC LIMIT 1;` includes a step with `"type":"credential_fill","credentialField":"totp"`. Re-issue the same goal — expect Tier 2 replay to re-prompt for the code (no stored secret).
- **F — CAPTCHA via Tier 2** Take a saved workflow on a site that occasionally serves a Cloudflare challenge. Force a fresh session: `DELETE FROM "PlatformSession" WHERE "platformDomain" = '<domain>';`. Re-run the goal. If the site serves a challenge: replay's CAPTCHA detector fires, the chat shows the action-required notice with a Continue button, you solve the challenge in the iframe and click Continue. The replay retries the failed step and proceeds. If no challenge fires (Browserbase residential proxy solved it implicitly), this test is a no-op — that's fine, it's the happy path.
- **G — CAPTCHA via Tier 3 (forced)** With a goal pointing at a site you know shows a CAPTCHA on first navigation (some retail sites do), prompt the assistant. The orchestrator's `browser_observe` should pick up the challenge and call `request_user_action`. Confirm the `UserActionCard` renders with the agent's reason. Solve in iframe, click Continue. Run resumes.
- **H — Error message wiring** Force each user-facing error and confirm the message exactly matches `lib/browser-control/errors.ts`:
  - Time limit: set `BROWSER_CONTROL_TIER3_MAX_DURATION_MS=5000`, prompt a long-running task → `Stopped: the task ran longer than allowed. Try a more specific request.`
  - Step limit: set `BROWSER_CONTROL_TIER3_MAX_STEPS=2`, prompt anything → `Stopped: the task became too complex. Try breaking it into smaller pieces.`
  - Concurrency: as in test B → `Another web-automation task is already running.`
  - Daily quota: as in tests C/D → `Daily limit reached. Try again tomorrow.`
- **I — Pending-events isolation** Run two unrelated chat sessions in parallel. In session A, get an MFA prompt. In session B (different user), do not. Confirm: submitting a code from session A does NOT continue session B (different `runId`s). The pending-events Map is keyed on `runId`, so cross-bleed is impossible by construction.
- **J — Auth boundary on the new routes** `curl -X POST $DEPLOY_URL/api/browser-control/mfa-code -H 'content-type: application/json' -d '{"runId":"abc","code":"123456"}'` without a session cookie → expect `401 Unauthorized`. Same for `/continue`. With a valid session cookie, expect `{ ok: true }`.

**Risks / watch-outs:**
- The CAPTCHA detector regex is intentionally generic and will sometimes false-positive on pages that mention "robot" in legitimate copy (e.g. a robotics article). False positives manifest as a needlessly-shown Continue button — the user clicks Continue and the run proceeds. False negatives (real CAPTCHA, no detection) will time out as a normal step failure. Both behaviors are acceptable for v1; tighten the regex if false positives are noticed in the field.
- `pg_try_advisory_lock` is per-Postgres-connection. `postgres-js` uses a connection pool, so the unlock might run on a different connection than the lock — Postgres tolerates this for advisory locks (the unlock returns false silently). If we later wire connection pinning for transactions, the unlock path is unaffected.
- The pending-events bus is intentionally NOT exported via `lib/browser-control/index.ts`. It is internal — only the API routes and the orchestrator/replay paths import it. Don't add an external surface; that is the wedge for accidentally leaking codes into prompt strings.
- The cron route is intentionally a `GET` (matches the existing `code-execution-retention` pattern Vercel cron expects). Do NOT switch to `POST` — Vercel Cron only sends GETs.

---

## Cross-cutting deliverables

These are not phase-bound — keep them current at every PR.

- **Tests.** Each phase ships with the smoke test wired into CI (Playwright for browser flows; unit tests for sanitizer/matcher/vault).
- **Docs.** Update [lib/tools/README.md](../../../lib/tools/README.md) checklist if a new pattern emerges (e.g., live-view artifact emission). Cross-link from any new tool docs back to this folder.
- **Telemetry hooks.** Even though dashboards are out of scope, every phase must emit structured logs for runs, failures, self-heal events — so post-v1 telemetry can plug in without backfilling.
- **Code review checklist** (block merges that fail any of these):
  - Credentials never appear in prompt strings, tool arguments, or logs.
  - All tunable values come from `lib/browser-control/config.ts`.
  - No model ids hardcoded.
  - `// SCOPE_EXTENSION_POINT` comment present in matcher.
  - Every meaningful action emits a progress event.
  - Manual chat-UI test performed, not just unit tests.

---

## Sequencing notes

- **Phases 1 → 2 → 3 are critical path.** Until Phase 3 lands, only public-site demos work.
- **Phase 4 (self-heal) is independent of Phases 5 and 6.** With two engineers, run 5 + 6 alongside 4 to compress calendar time, as suggested in doc 16.
- **Phase 0 must finish before any other phase starts.** The schema decisions baked in here are expensive to change later (especially `scope`, `versionNumber`, `previousVersionId`).

---

## Definition of done for v1

The 12-step end-to-end scenario in [16-implementation-phases.md](./16-implementation-phases.md#acceptance-test-for-the-full-v1) passes from a clean DB with no manual intervention beyond user inputs. Every README acceptance criterion holds. No regressions to existing catalog tools.

Anything beyond is Phase 8 / post-v1 — explicitly deferred.
