/**
 * Records every action the orchestrator agent takes during a Tier 3 run.
 * The recorded list is later sanitized into WorkflowStep rows (Phase 2).
 *
 * Design: plain synchronous recording — no async coupling, no loss.
 */

export type StagehandAction = {
  action:
    | "click"
    | "fill"
    | "select"
    | "press"
    | "hover"
    | "scroll"
    | "navigate";
  selector: string;
  selectorMethod: "xpath" | "css" | "playwright" | "ai-derived";
  value?: string;
  elementText?: string;
};

export type RecordedAction =
  | {
      kind: "navigate";
      url: string;
      timestamp: number;
    }
  | {
      kind: "act";
      instruction: string;
      action: StagehandAction;
      timestamp: number;
    }
  | {
      kind: "credential_fill";
      field: "username" | "password" | "totp" | "custom";
      customKey?: string;
      selector: string;
      platform: string;
      timestamp: number;
    }
  | {
      kind: "extract";
      instruction: string;
      schema: unknown;
      result: unknown;
      bindingName: string;
      timestamp: number;
    }
  | {
      kind: "tool_call";
      toolId: string;
      input: unknown;
      output: unknown;
      bindingName?: string;
      timestamp: number;
    };

export class Recorder {
  private actions: RecordedAction[] = [];

  record(action: RecordedAction): void {
    this.actions.push(action);
  }

  getActions(): RecordedAction[] {
    return [...this.actions];
  }

  reset(): void {
    this.actions = [];
  }
}
