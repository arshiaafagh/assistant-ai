import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { functions } from "@/lib/inngest/functions/index";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const handler = serve({ client: inngest, functions });

export const { GET, POST, PUT } = handler;
