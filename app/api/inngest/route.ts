import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { functions } from "@/lib/inngest/functions/index";

// Under Next.js 16 `cacheComponents`, route handlers are not cached by
// default, so an explicit `dynamic = "force-dynamic"` is both unneeded and
// rejected by the build. Inngest webhook calls run uncached as expected.
export const maxDuration = 300;

// `skipSignatureValidation` is on the lower-level InngestCommHandler but not
// exposed on `serve()`'s typed options in v4.3.0. The runtime still honors it,
// so cast to pass through. Lets the dev server (which does not sign requests)
// hit the handler without rejection.
const handler = serve({
  client: inngest,
  functions,
  skipSignatureValidation: process.env.NODE_ENV !== "production",
} as Parameters<typeof serve>[0] & { skipSignatureValidation?: boolean });

export const { GET, POST, PUT } = handler;
