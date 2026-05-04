# 10 — UI Transparency

The user must always see what's happening: the live browser, the AI's current intent, the step plan, and any sub-tool calls. This document specifies the chat-side rendering, the events emitted from the server, and the AI Elements components used.

This document does NOT describe how to build new UI components from scratch. It describes the events the backend emits and references AI Elements (`ai-elements@latest`) for the visual primitives. Read the AI Elements docs at `https://ai-sdk.dev/elements` and `https://elements.ai-sdk.dev` before implementing UI components.

---

## Design system constraints

All UI for this feature follows `DESIGN_PHILOSOPHY.md`. Key rules:

- Dark surfaces only: `--surface-1` (`#141416`), `--surface-2` (`#1E1E22`).
- Single accent color (lime `#A3E635`) for active/in-progress indicators.
- No emoji except `◎` for the workflow-saved notification.
- Sentence case throughout. No exclamation marks.
- Status text is minimal: `Running`, `Done`, `Failed`.
- No drop shadows. Borders for elevation (`0.5px solid #2C2C32`).
- Animation under 300ms, ease-out, no bounce.
- Browser panel is the Tier-3-only treatment per the design doc — but for this feature, the live view ALSO opens during Tier 2 (otherwise the user can't see what's happening). This is an intentional product deviation from the original tier framework: transparency wins.

> **Implementer note:** if the design doc and this handoff conflict, follow this handoff for browser-control specifics. Browser-control's transparency promise overrides the "Tier 3 only" framing.

---

## Surfaces

The chat displays the browser-control feature across three surfaces:

1. **Inline progress** in the chat message (existing `data-tool-progress` system).
2. **Live browser panel** in a split view to the right of the chat (a new artifact-like surface).
3. **Inline forms** for credential collection and missing-variable input (AI Element forms).

### Surface 1: Inline progress

Already exists. The catalog tool emits `data-tool-progress` events (see `lib/tools/types.ts` — `ToolProgressEvent`). The chat UI already renders these as a step list with running/done/failed indicators.

For browser-control, every step in the workflow gets a `kind: "step"` event. Sub-tool calls also flow through this same channel, nested under the parent.

### Surface 2: Live browser panel

The visual primary. Opens in a split view immediately when a browser-control run starts. Contains:

- **Live view iframe** (top, 70% height) — the Browserbase live view URL embedded.
- **Thinking line** (overlay, top-left of iframe) — current AI intent in italic Instrument Serif.
- **Action log** (bottom, 30% height) — scrolling list of actions taken.
- **Step list** (left rail, fixed) — the planned steps with running/done/failed state.

Layout:

```
┌─────────────────────────┬────────────────────────────────────────────┐
│                         │  ┌──────────────────────────────────────┐  │
│  Chat conversation      │  │  Live browser (iframe)              │  │
│                         │  │  ┌────────────────────────────┐     │  │
│  > you said             │  │  │ Thinking: clicking upload  │ ◀───┼──── thinking overlay
│                         │  │  └────────────────────────────┘     │  │
│  ◯ Running web auto..   │  │                                      │  │
│    ◐ Login              │  │       (live cloud browser)           │  │
│    ● Click upload  ←    │  │                                      │  │
│    ◯ Fill address       │  │                                      │  │
│                         │  └──────────────────────────────────────┘  │
│                         │  ┌──────────────────────────────────────┐  │
│                         │  │  Action log (scrolls)                │  │
│                         │  │  10:42:01  Navigated to /listings    │  │
│                         │  │  10:42:03  Clicked "New Listing"     │  │
│                         │  │  10:42:05  Filled address            │  │
│                         │  └──────────────────────────────────────┘  │
└─────────────────────────┴────────────────────────────────────────────┘
```

### Surface 3: Inline forms

For credential collection and missing-variable input. Rendered inline in the chat as a card. AI Elements provides the form primitives.

---

## New `data-tool-progress` event kinds

We extend `ToolProgressEvent` (in `lib/tools/types.ts`) with browser-control-specific kinds. **Add these to the existing union type** — do not create a parallel event system.

```ts
// additions to lib/tools/types.ts

export type ToolProgressEvent =
  | { kind: "started"; tier: ToolTier; plan?: ToolPlanStep[] }
  | { kind: "plan"; steps: ToolPlanStep[] }
  | { kind: "step"; id: string; title: string; status: ToolStepStatus; detail?: string; error?: string }
  | { kind: "log"; level: "info" | "warn" | "error"; message: string }
  | { kind: "artifact"; mediaType: string; data: unknown }
  | { kind: "completed"; summary?: string }
  | { kind: "failed"; error: string }
  // NEW kinds for browser-control:
  | { kind: "live-view"; sessionId: string; url: string; status: "open" | "closed" }
  | { kind: "thinking"; intent: string }
  | { kind: "browser-action"; action: string; target?: string; result?: "ok" | "failed" }
  | { kind: "credential-required"; platform: string; label: string; fields: ("username" | "password" | "totp")[] }
  | { kind: "user-input-required"; runId: string; fields: UserInputField[] }
  | { kind: "user-action-required"; reason: string }
  | { kind: "workflow-saved"; workflowId: string; trustLevel: "unverified" | "verified" }
  | { kind: "workflow-updated"; workflowId: string; versionNumber: number };

export type UserInputField = {
  name: string;
  type: VariableType;
  label: string;
  required: boolean;
};
```

These are documented for both the server emitter (in `lib/browser-control/ui-events/emitter.ts`) and the client renderer (extending the existing chat tool-progress component).

---

## Event emission, by phase

### Phase: routing decision

Emitted from `router.ts` after a tier is selected:

```ts
ctx.emit({ kind: "log", level: "info", message: "Tier 2 selected — matched workflow xyz" });
```

No special UI treatment — appears in the inline tool log.

### Phase: session setup

```ts
ctx.emit({ kind: "live-view", sessionId, url: liveViewUrl, status: "open" });
```

The chat UI sees this and opens the browser panel.

### Phase: workflow plan announcement (Tier 2 / Tier 1)

Before execution starts, the chat shows the planned steps:

```ts
ctx.emit({
  kind: "plan",
  steps: workflow.steps.map((s) => ({ id: s.id, title: s.description })),
});
```

For Tier 3, no upfront plan — steps are announced as the agent decides on them.

### Phase: per-step execution

Each step wraps in `ctx.step(...)` which automatically emits the lifecycle events. Additionally, after the step takes its action, the engine emits:

```ts
ctx.emit({
  kind: "browser-action",
  action: "Click 'Upload listing' button",
  target: "#upload-btn",
  result: "ok",
});
```

This populates the action log.

### Phase: AI thinking (Tier 3 only)

The orchestrator agent's `browser_act` and `browser_observe` tool calls produce a `reasoning` field. The agent's wrapper emits:

```ts
ctx.emit({ kind: "thinking", intent: "Clicking 'New listing' to start the upload form" });
```

This drives the overlay text on the live view.

### Phase: credential or user input required

```ts
ctx.emit({ kind: "credential-required", platform: "trapmls.com", label: "MLS login", fields: ["username", "password"] });

// or

ctx.emit({
  kind: "user-input-required",
  runId: ctx.runId,
  fields: [{ name: "address", type: "text", label: "Property address", required: true }],
});
```

Both render an inline form in the chat. The form submits to a dedicated endpoint (see [08-credentials-and-sessions.md](./08-credentials-and-sessions.md) and [09-variables-and-resolution.md](./09-variables-and-resolution.md)).

### Phase: completion

```ts
ctx.emit({ kind: "completed", summary: "Listing #12345 uploaded" });
ctx.emit({ kind: "live-view", sessionId, url: liveViewUrl, status: "closed" });
```

If a workflow was saved in this run:

```ts
ctx.emit({ kind: "workflow-saved", workflowId: saved.id, trustLevel: "unverified" });
// chat shows: ◎ Workflow saved for next time.
```

If a workflow was self-healed:

```ts
ctx.emit({ kind: "workflow-updated", workflowId: w.id, versionNumber: 2 });
// chat shows: ◎ Workflow updated.
```

---

## Components to build (chat side)

The chat UI (under `components/chat/`) needs new components for the browser-control surfaces. Reference AI Elements for the primitives — do not reinvent inputs, dialogs, or state pills.

### `<BrowserControlPanel>` — split-view live view

Path: `components/chat/browser-control/browser-control-panel.tsx`.

Props:

```ts
{
  liveViewUrl: string;          // Browserbase iframe URL
  isOpen: boolean;
  thinking: string | null;       // current intent
  steps: BrowserStep[];          // step list state
  actionLog: BrowserAction[];    // scrolling actions
  onClose: () => void;
}
```

Implementation notes:
- The iframe must have `sandbox="allow-scripts allow-same-origin allow-forms"` and an explicit `referrerpolicy="no-referrer"`.
- The thinking overlay is positioned absolutely over the iframe top-left, with `pointer-events: none` so it doesn't interfere with the live view.
- The action log uses an AI Elements scroll list. Auto-scrolls to bottom unless the user has scrolled up.
- Closing the panel mid-run does NOT cancel the run — it just hides the view. The run continues server-side.

### `<CredentialPromptCard>` — inline credential entry

Path: `components/chat/browser-control/credential-prompt-card.tsx`.

Built on AI Elements form primitives. Fields are masked appropriately (`type="password"` for password, `type="text"` for username, `autocomplete="current-password"` etc.). On submit:

```
POST /api/(chat)/api/credentials/store
body: { platform, label, username, password, customFields? }
```

The card disappears after a successful 200 response. The browser-control run resumes server-side.

### `<VariableInputCard>` — inline missing-variable form

Path: `components/chat/browser-control/variable-input-card.tsx`.

Same pattern as the credential card but for arbitrary variables. Submits to:

```
POST /api/(chat)/api/browser-control/variables
body: { runId, values }
```

### `<WorkflowSavedToast>` — `◎ Workflow saved for next time.`

Path: `components/chat/browser-control/workflow-saved-toast.tsx`.

Small ephemeral notification shown after a Tier 3 run saves a workflow. Self-dismisses after 4 seconds. Uses the lime accent color and the `◎` Unicode glyph.

---

## AI Elements integration

Install (already in the project? — confirm):

```bash
pnpm add ai-elements
```

Components to use from AI Elements (per their docs):

- `<Branch>` and `<Reasoning>` for the AI thinking display.
- `<Tool>` and related primitives for tool call rendering.
- `<Loader>` for in-flight indicators.
- Form primitives for the credential and variable input cards.

> **Implementer note:** AI Elements is Vercel's official component library for AI apps. It's tailored for streaming/interactive AI UIs. Read `https://ai-sdk.dev/elements/overview` first. Do NOT install other libraries (shadcn-ui beyond what's already in the project, MUI, etc.) for this feature.

---

## Live view iframe — Browserbase specifics

The Browserbase SDK exposes `session.liveViewUrl()` (or the equivalent in the current SDK version — check the package). It returns an embeddable URL.

Constraints:
- The URL is short-lived (typically scoped to the session). Re-fetch if a session is paused/resumed.
- The iframe must be served on `https://`. Localhost dev needs `next.config.ts` content-security-policy to allow `frame-src` from Browserbase domain.
- The user can interact with the live view directly (mouse + keyboard pass through). This is what makes `request_user_action` work for CAPTCHAs.

```ts
// lib/browser-control/browser/live-view.ts

import { Browserbase } from "@browserbasehq/sdk";

export async function getLiveViewUrl(sessionId: string): Promise<string> {
  const bb = new Browserbase({ apiKey: process.env.BROWSERBASE_API_KEY! });
  const liveView = await bb.sessions.debug(sessionId);
  return liveView.debuggerFullscreenUrl;
}
```

> **Note:** the exact API method name in the Browserbase SDK may have shifted between versions. Check `node_modules/@browserbasehq/sdk` after install. The conceptual return value — a public URL embeddable in an iframe — is stable.

---

## Latency targets

The user-facing latency budget for the live view:

- **First paint of the iframe**: < 1500ms after the user submits the goal.
- **Step status updates**: < 500ms from server emit to chat render.
- **Thinking overlay refresh**: every 1–2 seconds during Tier 3.

These are not hard requirements but should drive engineering choices (e.g., emitting events progressively rather than batching).

---

## Accessibility

- The live view iframe is decorative for accessibility purposes — it does not need keyboard navigation. (The Browserbase view itself is keyboard-accessible inside the iframe.)
- Step list and action log must be readable by screen readers. Use semantic markup (`<ol>`, `<time>`).
- Forms (credential, variable) follow standard accessibility practice — labels associated with inputs, error states announced via `aria-live`.

---

## What the user does NOT see

- Raw selectors (CSS, XPath).
- Workflow IDs in normal flow (only in error/debug states).
- Tier numbers (1/2/3).
- Trust levels (unverified/verified).
- Browserbase session IDs.

The `◎ Workflow saved` and `◎ Workflow updated` notifications are the only places the workflow system surfaces directly. Everything else is invisible — the user sees a task running, then completed.
