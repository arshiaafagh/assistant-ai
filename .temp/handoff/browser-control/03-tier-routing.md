# 03 — Tier Routing

The router is the entry point that decides which tier executes a given request. It is implemented in `lib/browser-control/router.ts`.

---

## Routing algorithm

```
Input: { goal: string, userId: string, ctx: ToolContext }

1. Extract (targetDomain, intentSentence) from goal using a small LLM call.
2. Tier 1 lookup (synchronous, in-memory).
3. If miss → Tier 2 lookup (DB query + LLM scoring).
4. If miss → Tier 3 (Stagehand discovery).

Output: { tier: 1|2|3, workflow?: BrowserWorkflow | HandAuthoredWorkflow }
```

Each step is detailed below.

---

## Step 1 — Goal extraction

Before the router can match, it must convert the free-form user goal into structured signals. This is a single LLM call routed via `ctx.generateTextWithModelRouter()`.

```ts
// lib/browser-control/router.ts (extract step)

const extractTask = {
  taskType: "browser-goal-extraction",
  goal,
  preferredQualities: ["routing", "classification", "general reasoning"],
  constraints: [
    "return strict JSON",
    "no preamble",
    "domain must be a registrable domain (e.g., 'trapmls.com'), not a full URL",
  ],
};

const result = await ctx.generateTextWithModelRouter({
  task: extractTask,
  prompt: `User goal: "${goal}"

Return JSON: { "targetDomain": string, "intentSentence": string }

- targetDomain: the website the user wants to operate on, as a registrable domain.
  If the user named a brand without a clear domain, use your best inference.
- intentSentence: one sentence describing what action the user wants performed,
  in present tense ("uploads a property listing with documents").

JSON only. No markdown.`,
  temperature: 0,
});

const { targetDomain, intentSentence } = JSON.parse(result.text);
```

**Edge case: domain ambiguity.** If the LLM cannot identify a domain, the router emits a clarification step asking the user to provide the URL or platform name. Do not fall through to Tier 3 with an unknown domain — that wastes a session and produces an unmatchable workflow.

---

## Step 2 — Tier 1 lookup

The hand-authored registry is loaded into memory at boot from `lib/browser-control/hand-authored/registry.ts`. Each registered workflow declares its `targetDomain` and an `intentMatcher` (a function or set of regexes).

```ts
import { handAuthoredRegistry } from "@/lib/browser-control/hand-authored/registry";

const tier1Match = handAuthoredRegistry.match({ targetDomain, intentSentence });
if (tier1Match) {
  return { tier: 1, workflow: tier1Match };
}
```

**Tier 1 always wins.** If a hand-authored workflow matches, it runs — Tier 2/3 are never consulted for this request. This is the entire point of hand-authored: it's the trusted, deterministic path.

The match function is exact-domain + intent regex/keyword. No fuzzy similarity at this layer — hand-authored is for known patterns. See [04-tier-1-hand-authored.md](./04-tier-1-hand-authored.md).

---

## Step 3 — Tier 2 lookup

Tier 2 lookup is a two-stage query against `BrowserWorkflow`:

### Stage 3a — domain shortlist (cheap)

```ts
const candidates = await db.query.browserWorkflow.findMany({
  where: and(
    eq(browserWorkflow.targetDomain, targetDomain),
    eq(browserWorkflow.status, "active"),
    inArray(browserWorkflow.scope, ["global"]) // v1: only global
  ),
  orderBy: [desc(browserWorkflow.runCount), desc(browserWorkflow.lastUsedAt)],
  limit: 10,
});
```

If `candidates.length === 0`, skip to Tier 3.

### Stage 3b — intent scoring (LLM)

For each candidate, score how well the user's intent matches the candidate's `intentDescription`. This is one batched LLM call — not N separate calls.

```ts
const scoringTask = {
  taskType: "browser-workflow-matching",
  goal: intentSentence,
  preferredQualities: ["routing", "classification"],
  constraints: ["return JSON array of {id, score}", "no preamble"],
};

const scoringResult = await ctx.generateTextWithModelRouter({
  task: scoringTask,
  prompt: `User intent: "${intentSentence}"

Candidate workflows for domain "${targetDomain}":
${candidates
  .map((c) => `- id: ${c.id}\n  description: ${c.intentDescription}`)
  .join("\n")}

For each candidate, return a score 0.0–1.0 indicating how well it matches
the user's intent. 1.0 = identical task, 0.0 = unrelated.

Return JSON: [{"id": "...", "score": 0.0}]`,
  temperature: 0,
});

const scores = JSON.parse(scoringResult.text) as { id: string; score: number }[];
```

### Stage 3c — pick the winner

```ts
const TIER2_MATCH_THRESHOLD = config.tier2MatchThreshold; // default 0.85
const best = scores.sort((a, b) => b.score - a.score)[0];

if (best && best.score >= TIER2_MATCH_THRESHOLD) {
  const matched = candidates.find((c) => c.id === best.id)!;
  return { tier: 2, workflow: matched };
}
```

Tiebreaker: when two candidates score within `0.02` of each other, prefer the one with higher `runCount` (more battle-tested).

---

## Step 4 — Tier 3 fallback

If neither Tier 1 nor Tier 2 produced a match, the router returns `{ tier: 3 }` and the discovery flow takes over (see [06-tier-3-discovery.md](./06-tier-3-discovery.md)).

The router does **not** kick off the Tier 3 session itself — that is the discovery module's responsibility. The router's job ends at the decision.

---

## Self-healing routing (Tier 2 → Tier 3 mid-run)

When a Tier 2 replay fails, the replay engine calls back into a different router entry: `routeSelfHeal()`. This is conceptually a sub-route, not a new top-level decision — see [13-failure-recovery.md](./13-failure-recovery.md).

```ts
// lib/browser-control/router.ts (self-heal entry)

export async function routeSelfHeal(args: {
  workflow: BrowserWorkflow;
  failedStepIndex: number;
  browserSession: BrowserbaseSession;
}): Promise<{ tier: 3; recoveryContext: RecoveryContext }> {
  // Returns Tier 3 with a special recovery context that carries
  // the in-progress browser session and the partial step history.
  return { tier: 3, recoveryContext: {...} };
}
```

The discovery module checks for `recoveryContext` and behaves differently when present (see [13-failure-recovery.md](./13-failure-recovery.md)).

---

## Forward compatibility: scoped matching

The query in Stage 3a currently uses `inArray(scope, ["global"])`. Future phases will expand this:

```ts
// FUTURE — DO NOT IMPLEMENT IN V1
inArray(browserWorkflow.scope, ["global", "industry", "region", "user"]),
// then post-filter by user's industry / region / id
```

Implementers in v1 should leave a clearly-marked `// SCOPE_EXTENSION_POINT` comment at this query so future scoping work is easy to locate. Example:

```ts
// SCOPE_EXTENSION_POINT: when scoping is enabled, expand this array and
// post-filter candidates by ctx.session.user metadata. See 02-database-schema.md.
inArray(browserWorkflow.scope, ["global"]),
```

---

## Caching the routing decision

The router's outputs are deterministic enough to cache, but **do not cache them** in v1. Reasons:

- Goal extraction depends on the live LLM — caching could mask bugs.
- A workflow can be archived between cache write and read.
- v1 traffic does not warrant the complexity.

A future optimization is a 60-second routing cache keyed on `hash(goal + userId)`. Skip in v1.

---

## Observability for the router

The router emits a single `routing-decision` progress event before handoff:

```ts
ctx.emit({
  kind: "log",
  level: "info",
  message: `Tier ${tier} selected for ${targetDomain} — ${
    tier === 2 ? `matched workflow ${matched.id}` : "no match"
  }`,
});
```

This is also the right place to record routing metrics (workflow id, score, latency). Feed those to the existing telemetry layer if one is added.

---

## Failure modes the router must handle

| Failure | Behavior |
|---|---|
| Goal extraction returns invalid JSON | Retry once. If still invalid, fall through to Tier 3 (the AI agent can handle ambiguous goals). |
| Goal extraction returns no domain | Surface a clarification message to the user, do not start any session. |
| DB query times out | Treat as "no Tier 2 match" and proceed to Tier 3. Log the timeout. |
| Intent scoring returns malformed JSON | Treat as "no Tier 2 match" and proceed to Tier 3. |
| Hand-authored registry empty | Skip Tier 1 silently — this is normal, especially in early phases. |

The router never throws to the caller. It either returns a tier or surfaces a user-facing clarification. Internal errors are logged and recovered into Tier 3.
