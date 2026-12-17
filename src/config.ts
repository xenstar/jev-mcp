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
