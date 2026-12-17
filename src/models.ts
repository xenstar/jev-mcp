// Central decision-model profiles and provider slug mapping.
//
// This module owns which model identifiers are known, how a configured model
// is translated for a given provider, and whether a model is the evaluated
// Jev baseline ("verified"), a known provider model ("available"), or an
// unknown provider-qualified slug passed through explicitly ("unverified").
// It reads no environment variables and makes no network calls.

export type ModelStatus = "verified" | "available" | "unverified";

export type ModelProvider = "any" | "typesafe" | "openrouter" | "cloudflare" | "vercel" | "openai-decisions" | "compatible";

export interface ModelProfile {
  /** Canonical provider model identifier, or the provider-neutral alias. */
  id: string;
  /** Provider that natively serves this profile, or "any" for provider-neutral aliases. */
  provider: ModelProvider;
  /** Wire protocol used to answer decisions. */
  protocol: "decisions";
  /** "verified" is for the evaluated Jev baseline and models that passed the Phase 3 battery; new models start "available". */
  status: Exclude<ModelStatus, "unverified">;
  /** Extra accepted spellings that resolve to this profile. */
  aliases?: readonly string[];
  notes?: string;
}

export interface ResolvedModelProfile {
  /** The model value exactly as configured. */
  configured: string;
  status: ModelStatus;
  profile?: ModelProfile;
}

export const OPENROUTER_LATEST = "~typesafe/jev-latest";

/** The evaluated baseline. Every Jev family spelling resolves here. */
export const DEFAULT_MODEL_PROFILE: ModelProfile = Object.freeze({
  id: "jev-1.16.0",
  provider: "any",
  protocol: "decisions",
  status: "verified",
  aliases: ["jev", "jev-1.16", "jev-latest", "typesafe/jev", "typesafe/jev-latest", "~typesafe/jev-latest"],
  notes: "Jev 1.16 LTSafe (pinned jev-1.16.0; OpenRouter slug typesafe/jev-1.16). The Jev family is the verified baseline; the Phase 3 report was measured on Jev 1.14.",
});

// Static capability snapshot of decision models offered by providers we support.
// "available" means the provider offers the model, not that it passed this
// project's evaluation. Slug mapping for unknown models is pass-through.
const KNOWN_PROFILES: readonly ModelProfile[] = [
  { id: "google/gemini-decision-1", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "~google/gemini-decision-latest", provider: "openrouter", protocol: "decisions", status: "verified", aliases: ["google/gemini-decision-2", "~google/gemini-decision-2", "google/gemini-decision-2-20261215"], notes: "Passed Phase 3 2026-12-16: 240/240 valid, 100% top-label accuracy, noul/choice/score Brier 0.0019/0.0072/0.0026, 51/51 MCP e2e, zero errors; 2.8x Liquid cost, median 480ms. OpenRouter's latest alias currently resolves to google/gemini-decision-2-20261215." },
  { id: "perplexity/pplx-decider-v1.3", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "perplexity/pplx-decider-v1.3:free", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "perplexity/pplx-decider-flash-v1.3", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "perplexity/pplx-decider-flash-v1.3:free", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "cloudflare/clef-2", provider: "openrouter", protocol: "decisions", status: "available", notes: "Phase 3 2026-12-15: 100% noul/choice accuracy and lowest choice Brier; weaker score calibration than Jev 1.14 and ~5.2x Jev cost." },
  { id: "cloudflare/clef", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "cloudflare/clef-flash", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "gpt-6-luna", provider: "openai-decisions", protocol: "decisions", status: "available", notes: "OpenAI Decisions model; also offered through OpenAI-format marketplaces such as Surplus Intelligence." },
  { id: "openai/gpt-6-luna-decisions", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "liquid/d1.2", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "nace-ai/drex-v2.0", provider: "openrouter", protocol: "decisions", status: "available", notes: "Phase 3 2026-12-15: 80/80 valid but behind Jev 1.14 on accuracy/Brier; dominated by Liquid d1.3 Ultra on quality, cost, and latency. 2026-12-16 re-run returned 404 No endpoints found." },
  { id: "langchain/raven-1", provider: "openrouter", protocol: "decisions", status: "available", notes: "LangChain Trajectory Model (beta; free until 2027-01-01 00:00 UTC). Served only through OpenRouter POST /api/v1/decisions and used only by secondjudge_trajectory; the general judgment tools stay on the configured default model." },
  { id: "liquid/d1.3-ultra", provider: "openrouter", protocol: "decisions", status: "verified", notes: "Passed Phase 3 2026-12-15: 98.8% top-label accuracy, noul/score Brier 0.0005/0.0012, 51/51 MCP e2e, 35% cheaper than Jev 1.14; only miss was one borderline severity item." },
  { id: "baseten/groundhog-1", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "microsoft/microsoft-decision-1.1", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "parallel/decisions-fast", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "respan/span-01-lite:free", provider: "openrouter", protocol: "decisions", status: "available" },
  { id: "antdigital/lingdt-decision-fast-1.0:free", provider: "openrouter", protocol: "decisions", status: "available" },
  // Direct Cloudflare Workers AI model IDs.
  { id: "clef", provider: "cloudflare", protocol: "decisions", status: "available" },
  { id: "clef-flash", provider: "cloudflare", protocol: "decisions", status: "available" },
  { id: "@cf/cloudflare/clef", provider: "cloudflare", protocol: "decisions", status: "available" },
  { id: "@cf/cloudflare/clef-flash", provider: "cloudflare", protocol: "decisions", status: "available" },
];

const JEV_MODEL = /^(?:~?typesafe\/)?jev(?:-(?:latest|\d[\w.-]*))?$/;

/** True for every Jev family spelling (bare, TypeSafe-namespaced, or ~ alias). */
export function isJevModel(model: string): boolean {
  return JEV_MODEL.test(model.trim());
}

/** Resolve the profile and explicit status label for a configured model. */
export function resolveModelProfile(model: string): ResolvedModelProfile {
  const candidate = model.trim();
  if (isJevModel(candidate)) {
    return { configured: model, status: DEFAULT_MODEL_PROFILE.status, profile: DEFAULT_MODEL_PROFILE };
  }
  const withoutFloatingPrefix = candidate.startsWith("~") ? candidate.slice(1) : candidate;
  const profile = KNOWN_PROFILES.find(
    (entry) => entry.id === candidate || entry.id === withoutFloatingPrefix || entry.aliases?.includes(candidate),
  );
  if (profile) return { configured: model, status: profile.status, profile };
  return { configured: model, status: "unverified" };
}

/**
 * Map a configured model to the OpenRouter Decisions API model ID.
 *
 * Only bare Jev aliases are namespaced for backwards compatibility. Every
 * provider-qualified slug (anything containing "/" or starting with "~") is
 * sent through exactly as configured; unknown bare names are also unchanged
 * and carry the "unverified" status from resolveModelProfile.
 */
export function openrouterModelSlug(model: string): string {
  if (model === "jev-latest" || model === "typesafe/jev-latest" || model === OPENROUTER_LATEST) {
    return OPENROUTER_LATEST;
  }
  if (model.startsWith("typesafe/") || model.startsWith("~")) return model;
  const patchZero = /^jev-(\d+\.\d+)\.0$/.exec(model);
  if (patchZero) return `typesafe/jev-${patchZero[1]}`;
  if (/^jev(?:-|$)/.test(model)) return `typesafe/${model}`;
  return model;
}

/**
 * Map a configured model to a direct Cloudflare Workers AI model ID.
 * Jev keeps its existing TypeSafe namespace mapping; Clef uses Cloudflare's
 * native @cf namespace. Other slugs pass through unchanged.
 */
export function cloudflareModelSlug(model: string): string {
  if (model.startsWith("typesafe/") || model.startsWith("@cf/")) return model;
  if (model === "jev-latest" || model === "jev") return "typesafe/jev";
  const patchZero = /^jev-(\d+\.\d+)\.0$/.exec(model);
  if (patchZero) return `typesafe/jev-${patchZero[1]}`;
  if (/^jev-/.test(model)) return `typesafe/${model}`;
  if (model === "clef" || model === "clef-flash") return `@cf/cloudflare/${model}`;
  if (model.startsWith("cloudflare/")) return `@cf/${model}`;
  return model;
}
