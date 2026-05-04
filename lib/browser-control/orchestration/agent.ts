import type { V3 } from "@browserbasehq/stagehand";
import { Agent } from "@mastra/core/agent";
import { gateway } from "ai";
import type { CredentialInjector } from "@/lib/browser-control/credentials/inject";
import type { Recorder } from "@/lib/browser-control/discovery/recorder";
import type { Guardrails } from "@/lib/browser-control/orchestration/guardrails";
import { buildOrchestratorTools } from "@/lib/browser-control/orchestration/tools";
import type { ToolContext } from "@/lib/tools/types";

/**
 * Creates a per-run browser orchestrator agent wired to the current Stagehand
 * instance, recorder, and guardrails.
 *
 * A new agent instance is constructed for each run so there is no shared
 * mutable state between concurrent runs.
 *
 * The model is selected via the Vercel AI Gateway — no hardcoded model ids.
 */
export function buildOrchestratorAgent(deps: {
  stagehand: V3;
  recorder: Recorder;
  ctx: ToolContext;
  guardrails: Guardrails;
  credentials?: {
    injector: CredentialInjector;
    platformDomain: string;
    userId: string;
  };
}): Agent {
  const tools = buildOrchestratorTools(deps);

  return new Agent({
    id: "browser-orchestrator",
    name: "browser-orchestrator",
    instructions: `You are an admin operator working on a real cloud browser.
You have a goal. You have a live browser, a set of tools to interact with it.

Your job is to complete the goal. You should:

- Think before each action. Observe the page, plan the next move, then act.
- Be precise. When you fill a field, fill the right field with the right value.
- Use browser_observe BEFORE browser_act when you are unsure what element to target.
- Stop and call complete(summary) when the goal is achieved.
- Stop and call fail(reason) if the goal is impossible or you have exhausted options.

Sub-tools (use them — do not reinvent):
- code_execution — run Python for any math, percentage, conversion, file
  generation, or data transformation the workflow needs. Pass
  { input: { task: "<directive>" }, bindingName?: "<name>" }. Bind the
  result and reference it later via {{bindingName}} in browser_act values.
- research — multi-step research on external information. Pass
  { input: { topic: "<question>" }, bindingName?: "<name>" }. Use only
  when the workflow legitimately needs information that is NOT on the
  current page.
- summarize — compress a long passage. Pass
  { input: { text: "<long text>", style?: "bullets"|"paragraph" }, bindingName?: "<name>" }.

When you call a sub-tool with a bindingName, you can use {{bindingName}}
inside a later browser_act instruction value or browser_navigate URL —
the workflow recorder will preserve the binding for replay.

CRITICAL — credential handling:
- For ANY username, password, MFA code, API key, or sensitive value, you MUST use
  the credential_inject tool. NEVER pass such values to browser_act, browser_extract,
  or any other tool. NEVER include them in your reasoning text.
- credential_inject takes only the field type and the selector to fill. The actual
  value comes from a secure vault and is injected directly into the DOM. You will
  not see the value — you do not need to see it.
- If a one-time MFA code is required, call request_user_code(reason) to ask the user.

You will be rewarded for completing the task accurately. You will be penalized
for making up actions, leaking credentials, or claiming completion when the
page does not show success.`,
    model: gateway.languageModel("anthropic/claude-sonnet-4-5"),
    tools,
  });
}
