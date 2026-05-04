/**
 * In-memory registry of Tier 1 hand-authored workflows.
 *
 * Loaded once at module import. Adding a new workflow is a three-line change:
 * import the module + push it into the workflows array.
 *
 * The registry exposes a domain+intent matcher used by lib/browser-control/router.ts
 * before any DB lookup. Tier 1 always wins when it matches — Tier 2/3 are
 * never consulted for that request.
 *
 * See 04-tier-1-hand-authored.md.
 */

import type { HandAuthoredWorkflow } from "@/lib/browser-control/hand-authored/types";
import { exampleWorkflow } from "@/lib/browser-control/hand-authored/workflows/_example";
import { linkedinSearchPeopleWorkflow } from "@/lib/browser-control/hand-authored/workflows/linkedin-search-people";

const workflows: HandAuthoredWorkflow[] = [
  exampleWorkflow,
  linkedinSearchPeopleWorkflow,
];

const domainMatches = (
  workflow: HandAuthoredWorkflow,
  targetDomain: string
): boolean => {
  if (workflow.targetDomain === targetDomain) {
    return true;
  }
  if (workflow.additionalDomains?.some((d) => d === targetDomain) ?? false) {
    return true;
  }
  // Allow subdomain matches in either direction so "www.linkedin.com" maps
  // to a workflow registered as "linkedin.com" and vice versa. This keeps
  // intentMatcher authors from having to enumerate every host variant.
  if (
    targetDomain.endsWith(`.${workflow.targetDomain}`) ||
    workflow.targetDomain.endsWith(`.${targetDomain}`)
  ) {
    return true;
  }
  return false;
};

export const handAuthoredRegistry = {
  match(input: {
    targetDomain: string;
    intentSentence: string;
  }): HandAuthoredWorkflow | null {
    return (
      workflows.find(
        (w) =>
          domainMatches(w, input.targetDomain) &&
          w.intentMatcher({ intentSentence: input.intentSentence })
      ) ?? null
    );
  },
  byId(id: string): HandAuthoredWorkflow | null {
    return workflows.find((w) => w.id === id) ?? null;
  },
  list(): HandAuthoredWorkflow[] {
    return [...workflows];
  },
};
