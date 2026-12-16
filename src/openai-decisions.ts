// OpenAI Decisions API protocol adapter.
//
// Translates the tool layer's Jev-shaped request ({ state, questions: map })
// into the OpenAI Decisions request shape ({ model, input, questions: [] }),
// and normalizes the ordered OpenAI answers back into the Jev answers map the
// tools already validate. This is what lets a plain "base URL + API key +
// model name" OpenAI-format Decisions endpoint work: OpenAI directly, or an
// OpenAI-compatible marketplace such as Surplus Intelligence pointing at
// <base>/decisions.
//
// This is NOT a Chat Completions adapter. Chat endpoints return prose and
// cannot supply the typed probabilities these tools require.

import { isRecord } from "./lib.js";

const SAFE_NAME = /^[A-Za-z0-9_-]{1,128}$/;

export interface OpenAIDecisionsRequest {
  input: string;
  questions: Array<Record<string, unknown>>;
  /** Original Jev question ids in wire order; answers are mapped back by index. */
  keys: string[];
}

/** Append /decisions unless the configured URL already ends with it. */
export function openaiDecisionsUrl(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, "");
  return /\/decisions$/.test(trimmed) ? trimmed : `${trimmed}/decisions`;
}

function instructionsOf(question: Record<string, unknown>): string {
  return typeof question.instructions === "string" ? question.instructions : "";
}

function criteriaText(criteria: Record<string, unknown>): string {
  return Object.entries(criteria)
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n");
}

/**
 * Translate one Jev { state, questions } request to the OpenAI Decisions
 * dialect. Throws only for a question type outside noul/choice/score.
 */
export function toOpenAIDecisionsRequest(
  state: unknown,
  questions: Record<string, unknown>,
): OpenAIDecisionsRequest {
  const keys = Object.keys(questions);
  const input = typeof state === "string" ? state : JSON.stringify(state ?? null);
  const translated = keys.map((key, index) => {
    const raw = questions[key];
    if (!isRecord(raw)) throw new Error(`Unsupported OpenAI Decisions question: ${key}`);
    const name = SAFE_NAME.test(key) ? key : `q${index}`;
    const instructions = instructionsOf(raw);

    if (raw.type === "noul") {
      // OpenAI predicates have no criteria field; fold the Jev criteria into
      // the instructions so the true/false distinction is preserved.
      let predicateInstructions = instructions;
      if (isRecord(raw.criteria)) {
        const criteria = criteriaText(raw.criteria);
        if (criteria.trim() !== "") predicateInstructions += `\n\nCriteria:\n${criteria}`;
      }
      return { type: "predicate", name, instructions: predicateInstructions };
    }

    if (raw.type === "choice") {
      const criteria = isRecord(raw.criteria) ? raw.criteria : {};
      const choices = Object.entries(criteria).map(([value, description]) => ({
        value,
        ...(typeof description === "string" && description.trim() !== "" ? { description } : {}),
      }));
      if (choices.length < 2) throw new Error(`Unsupported OpenAI Decisions choice question: ${key}`);
      return { type: "choice", name, instructions, choices };
    }

    if (raw.type === "score") {
      const criteria = Array.isArray(raw.criteria) ? raw.criteria : [];
      const levels = criteria.map((label) => ({ label: typeof label === "string" ? label : String(label) }));
      if (levels.length < 2) throw new Error(`Unsupported OpenAI Decisions score question: ${key}`);
      return { type: "score", name, instructions, levels };
    }

    throw new Error(`Unsupported OpenAI Decisions question type: ${String(raw.type)}`);
  });
  return { input, questions: translated, keys };
}

export class OpenAIDecisionsResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenAIDecisionsResponseError";
  }
}

function normalizeChoiceProbabilities(value: unknown): Record<string, number> {
  const probabilities: Record<string, number> = {};
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item)) continue;
      if ((typeof item.value === "string" || typeof item.value === "boolean") &&
          typeof item.probability === "number" && Number.isFinite(item.probability)) {
        probabilities[String(item.value)] = item.probability;
      }
    }
  } else if (isRecord(value)) {
    for (const [key, probability] of Object.entries(value)) {
      if (typeof probability === "number" && Number.isFinite(probability)) probabilities[key] = probability;
    }
  }
  return probabilities;
}

function normalizeScoreProbabilities(value: unknown): Record<string, number> | undefined {
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    const probabilities: Record<string, number> = {};
    value.forEach((item, index) => {
      if (!isRecord(item)) return;
      if (typeof item.probability === "number" && Number.isFinite(item.probability)) {
        const key = typeof item.value === "number" || typeof item.value === "string" ? String(item.value) : String(index);
        probabilities[key] = item.probability;
      }
    });
    return Object.keys(probabilities).length > 0 ? probabilities : undefined;
  }
  if (isRecord(value)) return value as Record<string, number>;
  return undefined;
}

function normalizeAnswer(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (raw.type === "predicate") {
    return { type: "noul", noul: raw.probability };
  }
  if (raw.type === "choice") {
    const answer: Record<string, unknown> = {
      type: "choice",
      choice: raw.choice,
      probabilities: normalizeChoiceProbabilities(raw.probabilities),
    };
    if (typeof raw.confidence === "number") answer.confidence = raw.confidence;
    return answer;
  }
  if (raw.type === "score") {
    const answer: Record<string, unknown> = { type: "score", score: raw.score };
    if (typeof raw.confidence === "number") answer.confidence = raw.confidence;
    const probabilities = normalizeScoreProbabilities(raw.probabilities);
    if (probabilities) answer.probabilities = probabilities;
    return answer;
  }
  if (raw.type === "refusal") {
    // Deliberately left as a refusal: the tool validators reject its type and
    // fail closed as invalid_response instead of inventing a probability.
    return { type: "refusal" };
  }
  return raw;
}

export interface OpenAIDecisionsResponse {
  answers: Record<string, unknown>;
  usage: { input_tokens: number; output_tokens: number };
  model?: string;
}

/**
 * Validate the envelope and map the ordered OpenAI answers onto the original
 * Jev question keys. Per-answer shape errors are left to the tool validators
 * (the same fail-closed contract as the other transports).
 */
export function normalizeOpenAIDecisionsResponse(
  body: unknown,
  keys: string[],
): OpenAIDecisionsResponse {
  if (!isRecord(body)) throw new OpenAIDecisionsResponseError("expected a JSON object");
  const rawAnswers = body.answers;
  if (!Array.isArray(rawAnswers)) throw new OpenAIDecisionsResponseError("expected an answers array");
  if (body.model !== undefined && body.model !== null &&
      (typeof body.model !== "string" || !body.model.trim())) {
    throw new OpenAIDecisionsResponseError("model must be a non-empty string when present");
  }

  let usage = { input_tokens: 0, output_tokens: 0 };
  if (body.usage !== undefined && body.usage !== null) {
    const tokenCount = (value: unknown): value is number =>
      typeof value === "number" && Number.isFinite(value) && value >= 0;
    if (!isRecord(body.usage) || !tokenCount(body.usage.input_tokens) || !tokenCount(body.usage.output_tokens)) {
      throw new OpenAIDecisionsResponseError("usage must report finite non-negative input_tokens and output_tokens");
    }
    usage = { input_tokens: body.usage.input_tokens, output_tokens: body.usage.output_tokens };
  }

  const answers: Record<string, unknown> = {};
  keys.forEach((key, index) => {
    if (index < rawAnswers.length) answers[key] = normalizeAnswer(rawAnswers[index]);
  });

  return {
    answers,
    usage,
    model: typeof body.model === "string" ? body.model : undefined,
  };
}
