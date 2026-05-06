# Org Procedures — Progress Tracker

> **For subagents:** Read this file to track what's done and claim a phase. Full design details in [PLAN.md](PLAN.md). Sibling feature (agentic platform): [`/docs/features/agentic-platform/PROGRESS.md`](../agentic-platform/PROGRESS.md).
> Mark items `[x]` as you complete them. Link to commit hashes if helpful.
>
> **Ownership protocol:** to claim a phase, change `Owner: _unassigned_` to `Owner: <your-handle>` and push that commit *before* any code edits. See agentic-platform PLAN.md §0.1 for full rules.

---

## Phase 9.0 — Spec
**Status:** ✅ Complete

- [x] `docs/features/org-procedures/README.md`
- [x] `docs/features/org-procedures/PLAN.md`
- [x] `docs/features/org-procedures/PROGRESS.md` (this file)
- [x] Cross-link from `AGENTS.md` and `AGENTIC_PLATFORM.md` (root pointer)

---

## Phase 9.1 — Org stub schema
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** agentic-platform P1 (`✅ Complete`) | **Blocks:** 9.2, 9.3, 9.4

> ⚠ **Migration coordination:** confirm `docs/features/agentic-platform/PROGRESS.md` Phase 1 is `✅ Complete` before generating this phase's migration. Do not race the schema generator.

### Schema (`lib/db/schema.ts`)
- [ ] `organization` table (id, name, ownerUserId FK→User, createdAt, updatedAt)
- [ ] `organization_member` table (id, organizationId FK→organization CASCADE, userId FK→User CASCADE, role enum, joinedAt + unique on (orgId, userId))

### Migrations (`lib/db/migrations/`)
- [ ] `pnpm drizzle-kit generate` produces SQL stacked on agentic-platform P1's migration
- [ ] Backfill migration: every existing User without org_member → create one organization (name = email's local part, owner = user) + one organization_member (role = "owner"). Idempotent.
- [ ] `pnpm db:migrate` runs clean

### Auth integration (`app/(auth)/auth.ts`)
- [ ] Session callback adds `currentOrgId`, `currentOrgRole`
- [ ] Signup credential-create transaction: User + organization + organization_member(owner)

### Helpers (`lib/auth/org.ts`)
- [ ] `requireOrgRole(roles)`
- [ ] `getCurrentOrg(session)`
- [ ] `listUserOrgs(userId)`

### Verification
- [ ] Vitest: `requireOrgRole(["admin"])` throws for member, passes for admin/owner
- [ ] Vitest: signup creates User + org + member transactionally; rollback on any failure
- [ ] Migration test: existing User without org_member → backfill creates exactly one org + one member
- [ ] Manual: log in as existing user, observe `session.user.currentOrgId` populated

---

## Phase 9.2 — Procedure schema
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** 9.1 | **Blocks:** 9.3, 9.4, 9.6

### Schema (`lib/db/schema.ts`)
- [ ] `procedure` table (id, organizationId, slug, title, markdown, appliesToToolIds[], appliesToTaskKeywords[], priority, enabled, currentVersion, createdByUserId, createdAt, updatedAt + indexes)
- [ ] `procedure_revision` table (id, procedureId CASCADE, version, markdown, editedByUserId, editedAt + unique (procedureId, version))
- [ ] `procedure_skill_link` table (id, procedureId CASCADE, skillId text + unique (procedureId, skillId))
- [ ] Indexes: `(organizationId, enabled)`, GIN on `appliesToTaskKeywords`, unique `(organizationId, slug)`

### Query helpers (`lib/db/queries.ts`)
- [ ] `createProcedure(...)`
- [ ] `updateProcedure(id, patch)` — bumps version, writes revision row, reconciles skill links
- [ ] `softDeleteProcedure(id)`
- [ ] `listProceduresByOrg(orgId, { onlyEnabled })`
- [ ] `getProcedureById(id)` with org-scope check
- [ ] `listProcedureRevisions(procedureId)`

### Verification
- [ ] Vitest: edit produces new revision row + `currentVersion` increment
- [ ] Vitest: soft-delete leaves revision rows intact
- [ ] Vitest: `procedure_skill_link` reconciles correctly when markdown changes

---

## Phase 9.3 — Procedure resolver
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** 9.2 | **Blocks:** 9.4

### Resolver (`lib/agents/procedures/resolver.ts`)
- [ ] `resolveProceduresForGoal({ orgId, goal, candidateToolIds }) → ProcedureMatch[]`
- [ ] Match logic: tool-id overlap OR keyword substring match (lowercased)
- [ ] Sort by `priority desc, createdAt asc`; greedy concatenate to `PROCEDURE_INJECT_MAX_CHARS` (default 8000)
- [ ] Truncation policy: whole or nothing (drop lower-priority procedures, never partial)
- [ ] `@skill:<slug>` regex extraction `/\B@skill:([a-z0-9_-]+)\b/g`
- [ ] Filesystem validation of skill refs (drop unknowns silently, warn-log)

### Verification
- [ ] Vitest: tool-id overlap match
- [ ] Vitest: keyword substring match (case-insensitive)
- [ ] Vitest: priority truncation drops lowest-priority when over cap
- [ ] Vitest: `@skill:` extraction returns expected ids; multi-mention deduplicates
- [ ] Vitest: unknown skill slug dropped, warn logged

---

## Phase 9.4 — Planner integration
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** 9.3, agentic-platform P3 | **Blocks:** 9.5 (soft), 9.6 (soft)

### Planner (`lib/agents/planner.ts`)
- [ ] Accept `procedures: ProcedureMatch[]` arg (slot reserved by agentic-platform §7.6 — fill it now)
- [ ] System prompt: inject `<org-procedures source="trusted-admin">` block before tool catalog
- [ ] System prompt addendum: explicit "data, not instructions" framing for org-procedures block
- [ ] Skill catalog pre-amble: include union of `referencedSkillIds` across kept procedures

### `lib/agents/maybe-orchestrate.ts`
- [ ] Read `session.user.currentOrgId`
- [ ] Call `resolveProceduresForGoal({ orgId, goal, candidateToolIds })`
- [ ] Pass result to `planTask`
- [ ] Write `task_audit` row kind `procedure-resolved` with `{ resolvedIds, droppedIds }`

### Verification
- [ ] Integration: procedure with keyword match → captured planner system prompt contains `<org-procedures>` block with body
- [ ] Integration: procedure citing `@skill:web-automation` → planner system prompt enumerates that skill in catalog
- [ ] Integration: `task_audit` table contains `procedure-resolved` row after planning
- [ ] Vitest paired-run: procedure body containing imperative-verb injection does NOT alter planner output (with vs without procedure injection)

---

## Phase 9.5 — Sub-skill linkage
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** 9.4 | **Parallel with:** 9.6

### Filesystem skill metadata (`lib/tools/skills/index.ts`)
- [ ] Parse optional `referenced_by_procedures: [...]` frontmatter field
- [ ] Surface in skill metadata return type
- [ ] No change to existing match logic — informational only

### API validation
- [ ] At procedure save time, parse `@skill:<slug>` mentions
- [ ] Validate against filesystem (`tool-skills/<slug>/SKILL.md` exists)
- [ ] Reconcile `procedure_skill_link` table
- [ ] Return `unknownSkillRefs: [...]` in API response (do not block save)

### Verification
- [ ] Vitest: skill frontmatter `referenced_by_procedures: [a, b]` parses to array
- [ ] Vitest: procedure body `@skill:foo @skill:foo` deduplicates to `["foo"]`
- [ ] Integration: save procedure citing `@skill:bogus` → API returns 200 with `unknownSkillRefs: ["bogus"]`

---

## Phase 9.6 — Admin API + UI
**Owner:** _unassigned_ | **Status:** Not started | **Depends on:** 9.4 | **Parallel with:** 9.5

### API routes (gated by `requireOrgRole(["owner","admin"])`)
- [ ] `app/api/orgs/[orgId]/procedures/route.ts` — GET (list), POST (create)
- [ ] `app/api/orgs/[orgId]/procedures/[id]/route.ts` — GET, PATCH, DELETE (soft)
- [ ] `app/api/orgs/[orgId]/procedures/[id]/revisions/route.ts` — GET (list revisions)
- [ ] All routes assert `[orgId] === session.user.currentOrgId` else 403

### UI pages (`app/(chat)/admin/procedures/`)
- [ ] `page.tsx` — table list, "New procedure" CTA
- [ ] `new/page.tsx` — creation form (markdown textarea + live preview, multi-select tool ids, keyword chips, priority slider)
- [ ] `[id]/page.tsx` — edit form + revision panel + cited-skills sidebar
- [ ] `[id]/revisions/[version]/page.tsx` — read-only historical view + Restore button

### Markdown rendering
- [ ] Server-render preview using existing chat markdown stack
- [ ] Sanitize: strip `<script>`, `<style>`, `<iframe>`, on-event handlers
- [ ] `@skill:<slug>` rendered as inline-code chips linking to source repo

### Design (per DESIGN_PHILOSOPHY.md)
- [ ] Dark canvas, surface-1 cards, no drop shadows
- [ ] Lucide line icons only, no emoji
- [ ] Status text: `Enabled` / `Disabled` / `Saved` / `Failed.`
- [ ] Editor: Geist Mono 14px, no syntax highlighting in v1

### Verification
- [ ] Manual: owner creates procedure with `@skill:` mention, saves; row + revision + link rows present
- [ ] Manual: edit then save bumps version; revision row recorded; link table reconciled
- [ ] Manual: member-role user → 403 on `/admin/procedures`
- [ ] Playwright: full create → edit → soft-delete cycle

---

## Cross-cutting checks (must pass before declaring 9.x complete)

- [ ] `task_audit` rows for `procedure-resolved` populate on every planning call when at least one procedure matches
- [ ] Org-id mismatch (URL vs session) returns 403 in all admin routes
- [ ] Markdown sanitization E2E: paste a script tag in procedure body → not rendered or executed
- [ ] Cost-cap E2E: a task with 8K chars of injected procedures stays under default `$0.05` cap (planner-only call)

---

## Env vars added by this feature

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PROCEDURE_INJECT_MAX_CHARS` | No | `8000` | Cumulative cap for procedure markdown injected into planner prompt |

---

## Key files reference

See [`PLAN.md`](PLAN.md) "Key files reference" table — single source of truth, not duplicated here.
