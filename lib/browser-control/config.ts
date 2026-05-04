const required = (name: string): string => {
  const v = process.env[name];
  if (!v) {
    if (process.env.NODE_ENV === "test") {
      return "";
    }
    throw new Error(`Missing required env var: ${name}`);
  }
  return v;
};

const optional = (name: string, fallback: string): string => {
  return process.env[name] ?? fallback;
};

const intEnv = (name: string, fallback: number): number => {
  const v = process.env[name];
  if (!v) {
    return fallback;
  }
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) {
    throw new Error(`Env var ${name} must be an integer; got ${v}`);
  }
  return n;
};

const floatEnv = (name: string, fallback: number): number => {
  const v = process.env[name];
  if (!v) {
    return fallback;
  }
  const n = Number.parseFloat(v);
  if (Number.isNaN(n)) {
    throw new Error(`Env var ${name} must be a float; got ${v}`);
  }
  return n;
};

export const config = {
  // === Required: Browserbase ===
  browserbaseApiKey: required("BROWSERBASE_API_KEY"),
  browserbaseProjectId: required("BROWSERBASE_PROJECT_ID"),

  // === Required: Vault key ===
  // 32-byte hex (64 chars). Generate: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  credentialEncryptionKey: required("CREDENTIAL_ENCRYPTION_KEY"),

  // === Tier 3 model selection ===
  tier3ModelName: optional(
    "BROWSER_CONTROL_TIER3_MODEL",
    "anthropic/claude-sonnet-4-5"
  ),

  // === Tier 2 matching ===
  tier2MatchThreshold: floatEnv("BROWSER_CONTROL_TIER2_MATCH_THRESHOLD", 0.85),

  // === Validation threshold ===
  validationThreshold: floatEnv("BROWSER_CONTROL_VALIDATION_THRESHOLD", 0.8),

  // === Per-run guardrails ===
  tier3MaxDurationMs: intEnv("BROWSER_CONTROL_TIER3_MAX_DURATION_MS", 480_000),
  tier2MaxDurationMs: intEnv("BROWSER_CONTROL_TIER2_MAX_DURATION_MS", 480_000),
  tier3MaxSteps: intEnv("BROWSER_CONTROL_TIER3_MAX_STEPS", 80),
  perStepTimeoutMs: intEnv("BROWSER_CONTROL_STEP_TIMEOUT_MS", 30_000),
  maxStepsPerWorkflow: intEnv("BROWSER_CONTROL_MAX_STEPS_PER_WORKFLOW", 200),

  // === Per-user concurrency ===
  maxConcurrentPerUser: intEnv("BROWSER_CONTROL_MAX_CONCURRENT_PER_USER", 1),
  maxTier3PerUserPerDay: intEnv(
    "BROWSER_CONTROL_MAX_TIER3_PER_USER_PER_DAY",
    20
  ),
  maxRunsPerUserPerDay: intEnv(
    "BROWSER_CONTROL_MAX_RUNS_PER_USER_PER_DAY",
    200
  ),

  // === Workflow TTL ===
  workflowTtlDays: intEnv("BROWSER_CONTROL_WORKFLOW_TTL_DAYS", 30),

  // === Session expiry ===
  sessionMaxAgeDays: intEnv("BROWSER_CONTROL_SESSION_MAX_AGE_DAYS", 14),

  // === Trust promotion threshold ===
  trustPromotionDistinctUsers: intEnv(
    "BROWSER_CONTROL_TRUST_PROMOTION_USERS",
    2
  ),
  deprecationFailureRatio: floatEnv(
    "BROWSER_CONTROL_DEPRECATION_FAILURE_RATIO",
    0.4
  ),

  // === Pool / scaling ===
  maxGlobalConcurrent: intEnv("BROWSER_CONTROL_MAX_GLOBAL_CONCURRENT", 50),

  // === Anthropic / OpenAI keys ===
  // Falls back to the project's existing key if not set explicitly.
  anthropicApiKey: optional("ANTHROPIC_API_KEY", ""),
} as const;

export type BrowserControlConfig = typeof config;
