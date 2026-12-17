// Opt-in Enhanced Verification and privacy controls. Unset values keep the
// standard MCP behavior unchanged.

export type EvidenceSharing = "local" | "cloud";

/** Configuration errors are safe to show: they name settings, never values. */
export class ConfigError extends Error {}

export function parseBooleanEnv(name: string, value: string | undefined, fallback = false): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new ConfigError(`${name} must be true, false, 1, or 0.`);
}

/** The evidence CLI is disabled unless this flag is explicitly enabled. */
export function enhancedVerificationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseBooleanEnv("SECONDJUDGE_ENHANCED_VERIFICATION", env.SECONDJUDGE_ENHANCED_VERIFICATION);
}

/** Default is local: no evidence leaves the machine without explicit permission. */
export function evidenceSharingMode(env: NodeJS.ProcessEnv = process.env): EvidenceSharing {
  const value = (env.SECONDJUDGE_EVIDENCE_SHARING ?? "local").trim().toLowerCase();
  if (value !== "local" && value !== "cloud") {
    throw new ConfigError("SECONDJUDGE_EVIDENCE_SHARING must be local or cloud.");
  }
  return value;
}

/**
 * Optional opt-in ceiling on the serialized decision request (state + questions).
 * Unset or empty keeps the standard unlimited MCP behavior. Invalid values are
 * configuration errors before any request is sent.
 */
export function maxRequestChars(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = (env.SECONDJUDGE_MCP_MAX_REQUEST_CHARS ?? "").trim();
  if (raw === "") return null;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new ConfigError("SECONDJUDGE_MCP_MAX_REQUEST_CHARS must be a positive integer (serialized request characters).");
  }
  return value;
}

/** Serialized decision request size, counting state and questions including media. */
export function decisionRequestChars(state: unknown, questions: Record<string, unknown>): number {
  return JSON.stringify({ state, questions }).length;
}

/** Thrown before any transport call when the opt-in request size limit is exceeded. */
export class RequestLimitError extends ConfigError {
  readonly requestChars: number;
  readonly limit: number;
  constructor(requestChars: number, limit: number) {
    super(
      `Decision request is ${requestChars.toLocaleString("en-US")} characters, over SECONDJUDGE_MCP_MAX_REQUEST_CHARS=${limit.toLocaleString("en-US")} by ${(requestChars - limit).toLocaleString("en-US")}. ` +
        "No request was sent. Remove repeated evidence or split the review (for secondjudge_gate, split files or claims), then retry; exact duplicate gate evidence is referenced automatically. " +
        "Raise or unset SECONDJUDGE_MCP_MAX_REQUEST_CHARS only if the larger request is intended.",
    );
    this.name = "RequestLimitError";
    this.requestChars = requestChars;
    this.limit = limit;
  }
}

export function assertDecisionRequestWithinLimit(
  state: unknown,
  questions: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const limit = maxRequestChars(env);
  if (limit === null) return;
  const requestChars = decisionRequestChars(state, questions);
  if (requestChars > limit) throw new RequestLimitError(requestChars, limit);
}

export function requireZdr(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseBooleanEnv("SECONDJUDGE_REQUIRE_ZDR", env.SECONDJUDGE_REQUIRE_ZDR);
}

/** The ZDR routing actually requested on the wire for this provider. */
export function zdrEnforced(provider: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (provider === "openrouter") return requireZdr(env);
  if (provider === "vercel") return parseBooleanEnv("SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION", env.SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION);
  return false;
}

/**
 * Return why a route cannot meet the ZDR requirement, or null when it can.
 * OpenRouter receives provider.zdr=true on each request. Vercel requires its
 * existing retention flag. Other cloud providers have no enforceable switch.
 */
export function zdrEnforcementError(provider: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!requireZdr(env)) return null;
  if (provider === "local" || provider === "openrouter") return null;
  if (provider === "vercel") {
    if (parseBooleanEnv("SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION", env.SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION)) return null;
    return "SECONDJUDGE_REQUIRE_ZDR=true with Vercel requires SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=true.";
  }
  return `SECONDJUDGE_REQUIRE_ZDR=true is not supported for provider "${provider}". Use OpenRouter, Vercel with ZDR, or local review.`;
}
