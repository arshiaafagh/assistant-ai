import "server-only";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  browserWorkflow,
  chat,
  document,
  generatedFile,
  message,
  platformCredential,
  platformSession,
  stream,
  suggestion,
  user,
  vote,
  workflowRun,
} from "./schema";

const schema = {
  browserWorkflow,
  chat,
  document,
  generatedFile,
  message,
  platformCredential,
  platformSession,
  stream,
  suggestion,
  user,
  vote,
  workflowRun,
};

const client = postgres(process.env.POSTGRES_URL ?? "");
export const db = drizzle(client, { schema });
