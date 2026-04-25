# OI Design System

**Version 2.0 | Internal Design & Development Reference**

---

## Company & Product Context

**OI** is an AI-powered admin automation platform delivered through a chat interface. Users — admins, office managers, coordinators, operators — describe tasks in plain language and OI executes them end-to-end: navigating platforms, logging in, filling forms, uploading files, completing multi-step workflows.

**The interface is a chat. The output is work, completed.**

OI is not a chatbot that answers questions. It is a chatbot that does things. The core feeling it delivers: **powerful, but in control.**

### Product Architecture (Three-Tier Skill System)

| Tier | Name | Description | Design Implication |
|---|---|---|---|
| 1 | Hand-Authored Skill | Pre-written YAML/TS. Deterministic, fastest. | Full execution plan shown before run |
| 2 | Cached Trajectory | Recorded prior run, replayed via Playwright. | Identical to Tier 1 from user's view |
| 3 | Browser-Use Agent | Live LLM-driven automation. Fallback of last resort. | Split-pane with live browser panel opens |

Users never see which tier is running. The tier system is an engineering detail, intentionally abstracted except for the browser panel (Tier 3) and the `◎ Skill saved for next time.` notification.

### Core Products / Surfaces

1. **OI Chat App** — the primary product. A dark chat interface with inline automation artifacts. 

---

## Sources

- Brand guidelines: `uploads/OI-Brand-Guidelines-v2.md` (v2.0, internal handoff)
- No Figma link or codebase provided — design system built from brand guidelines alone.

---

## Content Fundamentals

### Tone & Voice

OI's copy is written for **operators running businesses** — not developers, not marketers. The voice is:

- **Precise over friendly.** Every word earns its place. No filler, no softening language, no exclamation marks.
- **Confident, never arrogant.** States what it does. Doesn't oversell or apologize.
- **Short sentences. Low noise.** Especially in status and confirmation states.
- **The user is always in charge.** OI "completed" tasks, not "handled" them. OI is "ready," not "eager."

### Casing Rules

- **Functional UI labels:** Sentence case. Never title case for navigation or CTAs.
- **Uppercase labels:** Only with `font-size: 11px; letter-spacing: 0.08em`. Never for navigation.
- **Status text:** Minimal — `Running`, `Done`, `Failed`.

### Emoji & Special Characters

- **No emoji in UI.** OI uses Lucide icons exclusively.
- Unicode `◎` used for the skill-saved indicator only.

### Copy Examples (Correct vs. Incorrect)

| Context | ✓ Correct | ✗ Incorrect |
|---|---|---|
| Skill running | `Running` | `Your automation is in progress...` |
| Skill complete | `Done — 4 tasks completed` | `Great work! Everything ran smoothly 🎉` |
| Error state | `Failed. Review required.` | `Oops! Something went wrong.` |
| Empty state | `No skills running.` | `It's quiet here! Add a skill to get started.` |
| Primary CTA | `Run skill` | `Let's go!` |
| Browser use active | `Figuring this out live.` | `AI is working its magic...` |
| Step in progress | `Logging in to platform` | `Attempting to authenticate with the platform` |
| Plan intro | `Here's what I'll do:` | `I'm going to complete the following steps for you:` |

### Tone Modulation by Context

- **Functional UI (labels, status, nav):** Maximum compression. One or two words.
- **Chat responses:** Conversational but compressed. 1–3 sentences. No preamble.
- **Execution plan copy:** Present tense, verb-first. `Log in to MLS portal.`
- **Milestone moments:** A single line of warmth is permitted. Earned, not performed.
- **Error states:** Direct and specific. What failed, what to do next. No softening.

---

## Visual Foundations

### Color Philosophy

OI uses a **three-layer dark color system**. Colors are never decorative — each has an explicit job.

- **Foundation:** Near-black dark canvas. OI is dark-first, always. No light mode on primary surfaces.
- **Layer 1 — Brand Primary:** Lime (`#A3E635`). One color, one job: active/actionable. Maximum one accent element per screen.
- **Layer 2 — Semantic Status:** Fixed color-to-meaning mapping users learn in their first session.
- **Layer 3 — Categorical Labels:** Color-codes skill types and platform integrations. Applied at `1A` opacity as background fill.

### Backgrounds & Surfaces

Elevation is communicated through **background color shifts and border presence — not drop shadows**.

| Level | Background | Border |
|---|---|---|
| Base | `#0A0A0B` | None |
| Surface (cards, artifacts) | `#141416` | `0.5px solid #2C2C32` |
| Raised (modals, nested) | `#1E1E22` | `0.5px solid #2C2C32` |
| Overlay | `#1E1E22` | `1px solid #3A3A42` |

### Typography

Two-face system:
- **Satoshi** (fontshare.com): All functional UI, body, labels, artifact content. Workhorse.
- **Instrument Serif** (Google Fonts): Display only — onboarding hero, empty state headers, milestone completions. Always italic in interface contexts.
- **Geist Mono** (Vercel): Code, technical values, timestamps, step identifiers.

No italic in functional UI. No bold body text — use `--text-secondary` for hierarchy. Minimum size: 12px.

### Shape Language

- **No pill shapes** (`border-radius: 9999px`) in any UI component.
- Radii: `4px` badges → `6px` buttons/inputs → `10px` cards/artifacts → `12px` modals.
- Border radius communicates component type, not importance.

### Spacing & Density

Compact but not cramped. Key paddings: Cards `12px 16px`, Buttons `7px 14px`, Inputs `8px 12px`, Chat messages `12px 16px`. Section gap `24px`, page margin `32px`.

### Imagery & Illustrations

- **No decorative illustrations.** Empty states get one line of copy and one action.
- **No background images, textures, or gradients** on primary surfaces.
- **No glassmorphism.**
- **No purple glow or neon AI aesthetic.** OI performs competence, not AI-ness.

### Animation

Motion serves one purpose: **communicating state change.** If it makes the product more *understandable*, it belongs. If it only makes it more *pleasant*, it is cut.

- Micro (hover, toggle): `100–120ms ease-out`
- Transitions (panel, tab): `180–200ms ease-out`
- Artifact step reveal: `150ms ease-out` per step
- Page/screen: `220–250ms ease-in-out`
- Never exceed `300ms` for functional transitions.
- No bounce easing. No entrance animations on load.
- Skeleton loading > spinners for content areas.

### Hover & Press States

- Hover: background shifts to `--surface-2` or `--accent-dim` (for accent elements). Icon color shifts from `--text-secondary` → `--text-primary`.
- Active/selected: `--accent-dim` background + `2px solid --accent` left border on rows.
- No opacity-based hovers. No shrink press states.

### Cards

`background: --surface-1`, `border: 0.5px solid --border`, `border-radius: 10px`, `padding: 12px 16px`. No drop shadow.

### Delight Moments

Fired at **completion only**, never at initiation. Ephemeral, self-dismissing. No confetti, particles, mascots. Reference: Apple Pay's completion feel — quiet, satisfying, earned.

---

## Iconography

- **Library:** Lucide Icons (lucide.dev) — loaded via CDN.
- **Style:** Line icons only, `1.5px` stroke weight. Never filled except active/selected states.
- **Sizes:** `16px` inline, `20px` navigation/feature, `24px` maximum in functional UI.
- **Color:** `--text-secondary` default → `--text-primary` hover/active → `--accent-text` on accent backgrounds.
- **In artifacts:** `16px` Lucide for step type and status indicators only. No decorative icons.
- **No emoji. No custom SVG illustrations.**

No icon font or SVG sprite provided — Lucide CDN is the canonical source.

### Logo

The OI wordmark: **"OI"** set in Satoshi Medium, tracked at `-0.03em`. Rendered in `--accent (#A3E635)` on dark backgrounds, or `--bg (#0A0A0B)` on accent-colored surfaces. A geometric logomark (reduction of O+I into a contained form) also exists but no asset file was provided.

Logo assets: See `assets/` (generated from brand spec).



CRITICAL NOTE:
For AI artifacts and UI elements, you can use "ai-elements@latest" package from Vercel for artifacts and AI element designs.