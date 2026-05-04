# 13 — Failure Recovery

This document defines what happens when things go wrong: replay failures, browser crashes, MFA prompts, CAPTCHA challenges, and the resume-from-failure mechanism. The promise is **the user never sees a stuck or silently-degraded run** — every failure resolves into a success, an explicit failure with a reason, or a self-heal that updates the workflow.

---

## Categories of failure

| Category | Example | Recovery path |
|---|---|---|
| **Selector failure** | Element disappeared after a redesign | Self-heal: hand off to Stagehand from the failed step |
| **Timeout** | A step took longer than `perStepTimeoutMs` | Retry up to `step.retries`, then self-heal |
| **Assertion failure** | Page state didn't match expectation | Self-heal |
| **Network failure** | Page failed to load | Retry the navigation up to 3 times, then abort |
| **Session crash** | Browserbase session died | Abort run, return failure to user |
| **MFA encountered** | Site demands a one-time code | Pause, ask user, resume |
| **CAPTCHA encountered** | Site shows CAPTCHA challenge | Pause, user solves in live view, resume |
| **Quota exceeded** | User hit daily limit | Hard fail with specific error message |
| **Validation failure (Tier 3)** | AI thought it succeeded but didn't | No save, run logged as `validation-failed` |
| **Credential missing** | No vault entry for platform | Pause, prompt user, resume |
| **Variable missing** | Required input not derivable | Pause, prompt user, resume |

---

## Self-healing — Tier 2 → Tier 3 mid-run

This is the central recovery mechanism. The replay engine returns `{ ok: false, failedStepIndex }` and the top-level orchestrator decides to self-heal.

### Preconditions for self-healing

- The error is one of: `SelectorNotFoundError`, `TimeoutError`, `AssertionFailedError`.
- The Browserbase session is still alive.
- We have not already self-healed in this run (one heal attempt per run; failure to heal = hard fail).

If any precondition fails, the run is aborted as a hard failure.

### Self-heal flow

```
INPUT:
  - existingWorkflow: the BrowserWorkflow being replayed
  - failedStepIndex: integer (the step that broke)
  - partialBindings: variables already extracted by earlier steps
  - session: the live Browserbase session (NOT closed)

PROCESS:
  1. Emit progress event: kind="log" message="Step N failed; recovering"
  2. Instantiate Stagehand attached to the same Browserbase session.
     The browser state is preserved exactly as Tier 2 left it.
  3. Construct a recovery prompt for the orchestrator agent that includes:
     - The original user goal.
     - The steps that ALREADY succeeded (descriptions only — no values).
     - The current state of the page (URL + small extracted snapshot).
     - The intent of the failed step (its description).
     - The remaining step descriptions.
  4. Run the orchestrator agent with the recovery prompt.
     - Bindings from successful steps are pre-loaded into the agent's context
       (only structural bindings — never credential values).
  5. The agent completes the workflow from the failed step onward.
  6. The recorder captures new actions for the recovered portion.
  7. After successful completion + validation:
     - Replace steps[failedStepIndex..] with the new actions.
     - Increment `versionNumber`.
     - Save with `previousVersionId` pointing to the prior row.
     - Mark prior version as `status="archived"`.
  8. Emit kind="workflow-updated" with the new version.

OUTPUT:
  - Same shape as a normal Tier 3 result.
```

### Self-heal recovery prompt template

```
USER GOAL: ${userGoal}

You are recovering a partially-completed workflow. The system was replaying a known
workflow but encountered an issue at step ${failedStepIndex + 1}. The browser is
currently at: ${currentUrl}

Steps that have already completed:
${completedSteps.map((s, i) => `${i + 1}. ${s.description}`).join("\n")}

The step that failed (intent only — selectors no longer apply):
> ${failedStep.description}

Remaining steps from the original plan:
${remainingSteps.map((s, i) => `${i + failedStepIndex + 1}. ${s.description}`).join("\n")}

Some bindings from earlier steps are available:
${availableBindings.map((b) => `- ${b.name}: ${truncate(b.value, 50)}`).join("\n")}

Continue from where the previous attempt failed. Use the available tools to complete
the remaining work. Do not re-run completed steps. The page is already in the state
the prior steps left it in.

Call complete(summary) when done, or fail(reason) if you cannot proceed.
```

### Self-heal cap

If a self-heal attempt itself fails (the orchestrator fails to complete or the validator returns invalid), the run is a hard failure. The system does NOT recursively self-heal. Reason: avoiding infinite loops on a chronically-broken site, and users get a clear error after one recovery attempt rather than waiting through multiple.

---

## Resume from failure (no fresh restart)

Resume is automatic when self-healing kicks in. The browser state is the resume point — we do not re-run any steps that already succeeded. Specifically:

- **No re-navigation.** If step 5 successfully navigated to `/listings/new` and step 8 failed, the recovery starts on `/listings/new` (or wherever we are now), not from the home page.
- **No re-fill of completed forms.** Form values entered by earlier `fill` steps are preserved in the live DOM.
- **No re-login.** Session cookies are intact. If the recovery needs to navigate cross-domain and that domain's session also exists, cookies for it are also already restored.
- **Bindings preserved.** Outputs from `extract` and `tool_call` steps that already ran are passed into the recovery agent's context.

The implementation requirement: **never close the browser context between Tier 2 failure and Tier 3 recovery.**

```ts
// lib/browser-control/replay/self-healing.ts

export async function selfHeal(args: {
  workflow: BrowserWorkflow;
  replayResult: ReplayResult & { ok: false };
  session: BrowserbaseSession;     // STILL ALIVE
  resolvedVariables: ResolvedVariables;
  ctx: ToolContext;
  creds: CredentialInjector;
}) {
  // Note: session is passed in alive. We attach Stagehand to its existing context.
  const stagehand = await attachStagehand(session);

  const completedSteps = args.workflow.steps.slice(0, args.replayResult.failedStepIndex);
  const remainingSteps = args.workflow.steps.slice(args.replayResult.failedStepIndex);

  // Run the orchestrator with the recovery prompt
  const recovered = await runOrchestrator({
    stagehand,
    userGoal: deriveOriginalGoal(args.workflow, args.resolvedVariables),
    recoveryContext: {
      completedSteps,
      remainingSteps,
      partialBindings: args.replayResult.bindings,
      currentUrl: stagehand.page.url(),
    },
    creds: args.creds,
    ctx: args.ctx,
  });

  // If recovered, persist the updated workflow
  if (recovered.ok) {
    await persistRecoveredWorkflow({
      original: args.workflow,
      completedSteps,
      newRecordedActions: recovered.recordedActions,
      ctx: args.ctx,
    });
  }

  return recovered;
}
```

---

## MFA / 2FA handling

MFA challenges interrupt both Tier 2 replay and Tier 3 discovery. Handling is the same in both tiers.

### Tier 2 path

When a `credential_fill` step with `field: "totp"` runs, the injector either:

- Computes the code from a stored TOTP secret (the user previously stored their TOTP secret in the vault), OR
- If no TOTP secret stored: emits `kind: "user-input-required"` with a single field `mfa-code`. The chat shows the prompt; the user types the code.

The injector then writes the code to the page via `page.fill()`. The code is NEVER stored, NEVER logged, NEVER passed through any AI scope.

### Tier 3 path

The orchestrator agent observes an MFA prompt on the page. It calls the `request_user_code` tool, which:

1. Pauses the agent loop.
2. Emits `kind: "user-input-required"` to the chat.
3. Awaits user submission.
4. Calls the injector to fill the code.
5. Returns control to the agent.

The agent never sees the code; only the success/failure signal.

### Recording MFA in workflows

When MFA fills happen during Tier 3 discovery, they are recorded as `credential_fill` steps with `customCredentialKey: "totp"`. On replay (Tier 2), the same path is followed.

If a workflow always requires user-supplied MFA (no stored secret), every replay pauses for MFA input. This is a feature — security over speed.

---

## CAPTCHA handling

Browserbase's anti-bot residential routing solves most CAPTCHAs implicitly. For ones that surface:

### Tier 3

The orchestrator detects the CAPTCHA via `browser_observe`. It calls `request_user_action("solve CAPTCHA")`. The chat surfaces a small notice ("Please solve the CAPTCHA in the browser panel"). The live view's iframe accepts user input, so the user clicks/types directly in the iframe to solve.

After solving, the user clicks a "Continue" button in the chat panel, which signals the agent to resume.

### Tier 2

Tier 2 has no AI to detect a CAPTCHA. Instead, the replay engine uses a simple heuristic: if a step times out and the page contains text matching `/captcha|robot|verify you are/i`, it treats this as a CAPTCHA and emits `kind: "user-action-required"`. The user solves; the run continues.

### Recording CAPTCHAs

CAPTCHAs are NOT recorded as workflow steps. They are transient interruptions. If a CAPTCHA happens during Tier 3 discovery, the recorder skips it.

---

## Network and Browserbase failures

### Transient network errors

- Page failed to load (DNS failure, connection reset).
- Step retries the navigation up to 3 times with exponential backoff (200ms, 800ms, 2000ms).
- After 3 retries, the run is aborted as a hard failure.

### Browserbase session death

- The session might die for reasons outside our control (Browserbase upstream issue, session timeout).
- Detected when any Playwright call throws `Target page closed` or similar.
- **No recovery.** The run is aborted with a user-facing error: "The browser session ended unexpectedly. Please try again."
- The credit is NOT charged against the user's daily quota (the run is recorded as `aborted`, not `failed`).

### Stagehand internal errors

- Stagehand's LLM call could fail (timeout, rate limit).
- The orchestrator agent's tool call wrapper catches these and emits `kind: "log", level: "warn"` with the message.
- The agent retries the tool call once. If it fails again, the agent escalates to `fail()`.

---

## Validation failure (Tier 3 only)

The validator agent runs after the orchestrator declares `complete`. If the validator returns `valid: false` or `confidence < validationThreshold`:

- The run is recorded as `outcome: "validation-failed"`.
- No workflow is saved.
- The user sees: "I tried to complete the task but I'm not sure it succeeded. Please verify."
- The user can re-run; the next run is also Tier 3 (no workflow exists to be Tier 2).

Validation failures are intentionally **not** treated as hard errors — the agent might have done the right thing and the validator was wrong. We err on the side of telling the user the result and letting them decide.

> **Implementer note:** track validation false-positive rates in `WorkflowRun.outcome`. If `validation-failed` rate is high, the validator prompt or threshold needs tuning.

---

## Credential and variable missing — pause and resume

### Credentials missing on first run

- Detected by the credential injector (or upstream by the resolver's pre-flight).
- `kind: "credential-required"` event opens the inline form.
- The run pauses (the orchestrator awaits the credential storage signal).
- After the user submits, the form posts to `/api/credentials/store`, the row is upserted, and a signal is sent to the run.
- The run resumes from where it paused — typically right before the first `credential_fill` step.

### Variables missing

- Detected by the resolver before workflow execution.
- `kind: "user-input-required"` opens the variable form.
- The run pauses.
- Form submits to `/api/browser-control/variables`, the resolver receives the values, the run continues.

In both cases, the Browserbase session is alive but idle while paused. The session timeout is reset when the user submits.

### What if the user closes the chat tab mid-pause?

The Browserbase session continues to consume time against the run's wall-clock timeout. After `tier3MaxDurationMs` elapses with no progress, the watchdog kills the run.

The session is closed, the credential prompt or variable prompt is invalidated, and the run is recorded as `outcome: "aborted"`. The user can re-open the chat and start over.

---

## Workflow update on self-heal — versioning details

When self-heal succeeds and the workflow gets updated:

```ts
// lib/browser-control/persistence/workflows.ts

export async function persistRecoveredWorkflow(args: {
  original: BrowserWorkflow;
  completedSteps: WorkflowStep[];
  newRecordedActions: RecordedAction[];
  ctx: ToolContext;
}) {
  // Sanitize the new actions
  const sanitized = await sanitize({
    userGoal: args.original.intentDescription,
    actions: args.newRecordedActions,
    ctx: args.ctx,
  });

  // Build the new step list: completed steps + recovered steps
  const newSteps = [...args.completedSteps, ...sanitized.steps];

  // Merge variable manifests
  const mergedVariables = mergeVariableManifests(args.original.variables, sanitized.variables);

  // Insert the new version
  const inserted = await db
    .insert(browserWorkflow)
    .values({
      ...pickFields(args.original, [
        "name",
        "intentDescription",
        "targetDomain",
        "additionalDomains",
        "source",
        "scope",
        "scopeData",
      ]),
      steps: newSteps,
      variables: mergedVariables,
      versionNumber: args.original.versionNumber + 1,
      previousVersionId: args.original.id,
      trustLevel: "unverified",      // resets — it must re-prove itself
      runCount: 0,
      successCount: 0,
      failureCount: 0,
      lastUsedAt: new Date(),
    })
    .returning();

  // Archive the previous version
  await db
    .update(browserWorkflow)
    .set({ status: "archived" })
    .where(eq(browserWorkflow.id, args.original.id));

  return inserted[0];
}
```

A self-healed workflow starts at `trustLevel = "unverified"` and earns its way back to `verified` through normal use. This means a single bad self-heal cannot poison a workflow's reputation — the new version is provisional until proven.

---

## Hard-failure error surfaces

Every hard failure produces a user-facing message. Format these clearly and concisely (per design philosophy: "Direct and specific. What failed, what to do next."):

| Failure | User message |
|---|---|
| Time limit | `Stopped: the task ran longer than allowed. Try a more specific request.` |
| Step limit | `Stopped: the task became too complex. Try breaking it into smaller pieces.` |
| Session death | `The browser session ended unexpectedly. Try again.` |
| Daily quota | `Daily limit reached. Try again tomorrow.` |
| Concurrent run | `Another web-automation task is already running.` |
| Self-heal failed | `The website changed and I couldn't recover. The workflow has been flagged for review.` |
| Validation failed | `I completed the task but couldn't confirm it worked. Please verify.` |
| Credential missing (no user input) | `I need credentials for [platform] to continue.` (drives the credential prompt) |

These strings live in `lib/browser-control/errors.ts` for centralized maintenance and i18n later.
