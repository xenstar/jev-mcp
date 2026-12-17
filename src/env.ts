// Central model selection: the one place the configured model environment
// variable is read. Tools import MODEL / MODEL_STATUS from here instead of
// reading process.env themselves.
//
// Provider credentials and endpoints remain the transport layer's concern
// (src/provider.ts); this module only resolves which model is requested and
// its explicit status label.

import { resolveModelProfile, type ResolvedModelProfile, type ModelStatus } from "./models.js";

export const DEFAULT_MODEL = "jev-1.16.0";

/** Resolve the configured model from an environment object. */
export function configuredModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.SECONDJUDGE_MCP_MODEL ?? DEFAULT_MODEL;
}

/** Resolved once at import time; changing the model requires a server restart. */
export const MODEL: string = configuredModel();
export const MODEL_PROFILE: ResolvedModelProfile = resolveModelProfile(MODEL);
export const MODEL_STATUS: ModelStatus = MODEL_PROFILE.status;

/** Default Trajectory Model for secondjudge_trajectory (OpenRouter Decisions). */
export const DEFAULT_TRAJECTORY_MODEL = "langchain/raven-1";

/** Resolve the configured trajectory model; unlike the main model it never changes the general tools. */
export function configuredTrajectoryModel(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SECONDJUDGE_TRAJECTORY_MODEL?.trim();
  return configured ? configured : DEFAULT_TRAJECTORY_MODEL;
}

/** Resolved once at import time; changing the model requires a server restart. */
export const TRAJECTORY_MODEL: string = configuredTrajectoryModel();
export const TRAJECTORY_MODEL_PROFILE: ResolvedModelProfile = resolveModelProfile(TRAJECTORY_MODEL);
export const TRAJECTORY_MODEL_STATUS: ModelStatus = TRAJECTORY_MODEL_PROFILE.status;
