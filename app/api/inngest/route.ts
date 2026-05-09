import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { functions } from "@/lib/inngest/functions/index";

// Under Next.js 16 `cacheComponents`, route handlers are not cached by
// default, so an explicit `dynamic = "force-dynamic"` is both unneeded and
// rejected by the build. Inngest webhook calls run uncached as expected.
export const maxDuration = 300;

const handler = serve({
  client: inngest,
  functions,
  skipSignatureValidation: process.env.NODE_ENV !== "production",
});

export const { GET, POST, PUT } = handler;
