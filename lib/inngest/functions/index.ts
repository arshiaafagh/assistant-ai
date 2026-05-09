import { dispatchSubagent } from "./dispatchSubagent";
import { runTask } from "./runTask";

// Function registry — passed to `serve` from app/api/inngest/route.ts.
// Add scheduleTicker / scheduleFire here in P5.
export const functions = [runTask, dispatchSubagent];
