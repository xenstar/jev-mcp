// Trajectory tool contracts: request schemas, trajectory validation, and
// fail-closed answer/evidence validation for LangChain raven-1 served through
// OpenRouter's Decisions API (POST /api/v1/decisions).
//
// raven-1 returns typed answers (noul, choice, score, or refusal) with optional
// evidence spans whose sources map back into the submitted trajectory. A
// malformed answer or evidence span is never a semantic outcome: the affected
// question is reported as invalid_response and the call is marked invalid.

import { z } from "zod";
import { isRecord, PROBABILITY_SUM_TOLERANCE } from "./lib.js";

export const MAX_TRAJECTORY_QUESTIONS = 10;
/** raven-1 request size limit (40 MB); enforced before any network call. */
export const MAX_TRAJECTORY_BYTES = 40_000_000;
export const MAX_QUESTION_ID_CHARS = 64;
export const MAX_QUESTION_INSTRUCTIONS_CHARS = 4000;
export const MAX_CRITERIA_TEXT_CHARS = 2000;
export const MAX_OPTION_NAME_CHARS = 128;
export const MIN_CHOICE_OPTIONS = 2;
export const MAX_CHOICE_OPTIONS = 16;
export const MIN_SCORE_LEVELS = 2;
export const MAX_SCORE_LEVELS = 16;
/** Coarse client-side guard; the API enforces 500 tokens per question. */
export const MAX_QUESTION_TEXT_CHARS = 4000;

const QUESTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const nonBlank = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0, { message: "must not be blank" });

const instructionsSchema = nonBlank(MAX_QUESTION_INSTRUCTIONS_CHARS);
const criteriaTextSchema = nonBlank(MAX_CRITERIA_TEXT_CHARS);
const optionNameSchema = nonBlank(MAX_OPTION_NAME_CHARS);

const noulQuestionSchema = z
  .object({
    type: z.literal("noul"),
    instructions: instructionsSchema.describe("The yes/no question about the trajectory."),
    criteria: z
      .object({
        true: criteriaTextSchema.describe("What makes the answer true.").optional(),
        false: criteriaTextSchema.describe("What makes the answer false.").optional(),
      })
      .strict()
      .optional()
      .describe("Optional true/false descriptions."),
  })
  .strict();

const choiceQuestionSchema = z
  .object({
    type: z.literal("choice"),
    instructions: instructionsSchema.describe("The classification question about the trajectory."),
    criteria: z
      .record(optionNameSchema, criteriaTextSchema)
      .describe("Map of 2-16 option names to descriptions; the answer returns one option name."),
  })
  .strict();

const scoreQuestionSchema = z
  .object({
    type: z.literal("score"),
    instructions: instructionsSchema.describe("The graded question about the trajectory."),
    criteria: z
      .array(criteriaTextSchema)
      .min(MIN_SCORE_LEVELS)
      .max(MAX_SCORE_LEVELS)
      .describe("2-16 level descriptions, lowest first; each level's score is its zero-based index."),
  })
  .strict();

function questionTextLength(question: z.infer<typeof trajectoryQuestionSchema>): number {
  let total = question.instructions.length;
  if (question.type === "noul") {
    if (question.criteria) total += (question.criteria.true?.length ?? 0) + (question.criteria.false?.length ?? 0);
  } else if (question.type === "choice") {
    for (const [name, description] of Object.entries(question.criteria)) {
      total += name.length + description.length;
    }
  } else {
    for (const level of question.criteria) total += level.length;
  }
  return total;
}

export const trajectoryQuestionSchema = z
  .discriminatedUnion("type", [noulQuestionSchema, choiceQuestionSchema, scoreQuestionSchema])
  .superRefine((question, ctx) => {
    if (question.type === "choice") {
      const count = Object.keys(question.criteria).length;
      if (count < MIN_CHOICE_OPTIONS || count > MAX_CHOICE_OPTIONS) {
        ctx.addIssue({
          code: "custom",
          path: ["criteria"],
          message: `choice criteria must contain between ${MIN_CHOICE_OPTIONS} and ${MAX_CHOICE_OPTIONS} options`,
        });
      }
    }
    const chars = questionTextLength(question);
    if (chars > MAX_QUESTION_TEXT_CHARS) {
      ctx.addIssue({
        code: "custom",
        message: `question text is ${chars} characters; keep each question within ${MAX_QUESTION_TEXT_CHARS} characters (the API enforces 500 tokens per question)`,
      });
    }
  });

export type TrajectoryQuestion = z.infer<typeof trajectoryQuestionSchema>;
export type TrajectoryQuestions = Record<string, TrajectoryQuestion>;

export const trajectoryQuestionsSchema = z
  .record(z.string(), trajectoryQuestionSchema)
  .superRefine((questions, ctx) => {
    const ids = Object.keys(questions);
    if (ids.length < 1 || ids.length > MAX_TRAJECTORY_QUESTIONS) {
      ctx.addIssue({
        code: "custom",
        message: `questions must contain between 1 and ${MAX_TRAJECTORY_QUESTIONS} entries`,
      });
    }
    for (const id of ids) {
      if (!QUESTION_ID.test(id)) {
        ctx.addIssue({
          code: "custom",
          path: [id],
          message: "question IDs must be 1-64 characters of A-Z, a-z, 0-9, _ or -",
        });
      }
    }
  })
  .describe(
    `Map of 1-${MAX_TRAJECTORY_QUESTIONS} question IDs to typed raven-1 questions (noul, choice, score). ` +
      "IDs allow A-Z, a-z, 0-9, _ and - (1-64 chars). The API enforces 500 tokens per question.",
  );

export const trajectoryStateSchema = z
  .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
  .describe(
    "Agent trajectory in any raven-1-supported format: LangSmith trajectory messages, OpenAI Chat Completions, " +
      "OpenAI Responses, Anthropic Messages, or ATIF steps. Send a message array, or an object with messages, input, or steps. " +
      `Up to 5M tokens / ${MAX_TRAJECTORY_BYTES / 1_000_000} MB; bare strings and empty trajectories are rejected.`,
  );

export type TrajectoryFormat =
  | "langsmith"
  | "openai-chat-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "atif";

const ANTHROPIC_ONLY_BLOCK_TYPES = new Set([
  "tool_use",
  "tool_result",
  "thinking",
  "redacted_thinking",
  "document",
  "search_result",
  "container_upload",
  "compaction",
]);

const RESPONSES_ONLY_ITEM_TYPES = new Set([
  "message",
  "reasoning",
  "function_call",
  "function_call_output",
  "function_call_result",
  "custom_tool_call",
  "custom_tool_call_output",
]);

const RESPONSES_ONLY_CONTENT_TYPES = new Set(["input_text", "output_text", "input_image", "input_file"]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validateMessageItem(item: unknown, index: number, requireRole: boolean): void {
  if (!isRecord(item)) {
    throw new Error(`Trajectory item ${index} must be an object.`);
  }
  const hasRole = isNonEmptyString(item.role);
  const hasType = isNonEmptyString(item.type);
  if (requireRole && !hasRole) {
    throw new Error(`Trajectory message ${index} must have a non-empty role.`);
  }
  if (!requireRole && !hasRole && !hasType) {
    throw new Error(`Trajectory item ${index} must have a non-empty role or type.`);
  }
}

function validateMessageList(messages: unknown[], requireRole: boolean): void {
  if (messages.length === 0) throw new Error("Trajectory must contain at least one message or item.");
  messages.forEach((message, index) => validateMessageItem(message, index, requireRole));
}

function validateSteps(steps: unknown): void {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("Trajectory object must contain a non-empty `steps` array.");
  }
  steps.forEach((step, index) => {
    if (!isRecord(step)) throw new Error(`Trajectory step ${index} must be an object.`);
  });
}

function validateInput(input: unknown): void {
  if (typeof input === "string") {
    if (!isNonEmptyString(input)) throw new Error("Trajectory `input` string must not be empty.");
    return;
  }
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("Trajectory `input` must be a non-empty string or a non-empty array of items.");
  }
  input.forEach((item, index) => validateMessageItem(item, index, false));
}

function messageListOf(state: unknown): unknown[] {
  if (Array.isArray(state)) return state;
  if (isRecord(state) && Array.isArray(state.messages)) return state.messages;
  return [];
}

function contentBlocksOf(item: unknown): Record<string, unknown>[] {
  if (!isRecord(item) || !Array.isArray(item.content)) return [];
  return item.content.filter(isRecord);
}

function hasAnthropicOnlyShapes(state: unknown, messages: unknown[]): boolean {
  if (isRecord(state) && state.system !== undefined && Array.isArray(state.messages) && state.messages.length > 0) {
    if (messages.every((message) => isRecord(message) && (message.role === "user" || message.role === "assistant"))) {
      return true;
    }
  }
  for (const item of messages) {
    for (const block of contentBlocksOf(item)) {
      if (typeof block.type === "string") {
        if (
          ANTHROPIC_ONLY_BLOCK_TYPES.has(block.type) ||
          block.type.endsWith("_tool_use") ||
          block.type.endsWith("_tool_result")
        ) {
          return true;
        }
        if (block.type === "image" && isRecord(block.source)) return true;
      }
    }
    if (isRecord(item) && item.type === "message") {
      if (contentBlocksOf(item).some((block) => block.type === "text")) return true;
    }
  }
  return false;
}

function hasResponsesOnlyShapes(state: unknown, messages: unknown[]): boolean {
  if (isRecord(state) && state.input !== undefined && !Array.isArray(state.messages)) return true;
  for (const item of messages) {
    if (isRecord(item) && typeof item.type === "string" && RESPONSES_ONLY_ITEM_TYPES.has(item.type)) return true;
    for (const block of contentBlocksOf(item)) {
      if (typeof block.type === "string" && RESPONSES_ONLY_CONTENT_TYPES.has(block.type)) return true;
    }
  }
  return false;
}

/** Detect the trajectory format using raven-1's documented order. */
export function detectTrajectoryFormat(state: unknown): TrajectoryFormat {
  if (isRecord(state) && state.steps !== undefined && !Array.isArray(state.messages)) return "atif";
  const messages = messageListOf(state);
  if (
    messages.some(
      (message) =>
        isRecord(message) && (message.role === "human" || message.role === "ai" || message.role === "unknown"),
    )
  ) {
    return "langsmith";
  }
  if (hasAnthropicOnlyShapes(state, messages)) return "anthropic-messages";
  if (hasResponsesOnlyShapes(state, messages)) return "openai-responses";
  return "openai-chat-completions";
}

export interface ValidatedTrajectory {
  format: TrajectoryFormat;
  bytes: number;
}

/**
 * Validate the trajectory envelope before calling the API. Deep format rules
 * stay with raven-1 (it returns a 422 with details), but bare strings, empty
 * shapes, mixed top-level formats, malformed items, and oversized payloads
 * fail locally without spending a request.
 */
export function validateTrajectoryState(state: unknown): ValidatedTrajectory {
  if (Array.isArray(state)) {
    validateMessageList(state, false);
  } else if (isRecord(state)) {
    const hasMessages = Object.hasOwn(state, "messages");
    const hasSteps = Object.hasOwn(state, "steps");
    const hasInput = Object.hasOwn(state, "input");
    const topLevelFormats = [hasMessages, hasSteps, hasInput].filter(Boolean).length;
    if (topLevelFormats === 0) {
      throw new Error("Trajectory object must contain a non-empty `messages` array, a non-empty `steps` array, or an `input` value.");
    }
    if (topLevelFormats > 1) {
      throw new Error("Trajectory object mixes top-level formats (messages, steps, input); send one trajectory format.");
    }
    if (hasSteps) {
      validateSteps(state.steps);
    } else if (hasInput) {
      validateInput(state.input);
    } else {
      if (!Array.isArray(state.messages)) {
        throw new Error("Trajectory `messages` must be a non-empty array.");
      }
      validateMessageList(state.messages, true);
    }
  } else {
    throw new Error(
      "Trajectory must be a JSON array or object; bare strings and primitives are not accepted by raven-1.",
    );
  }

  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(state);
  } catch {
    throw new Error("Trajectory must be JSON-serializable.");
  }
  const bytes = Buffer.byteLength(serialized ?? "", "utf8");
  if (bytes > MAX_TRAJECTORY_BYTES) {
    throw new Error(
      `Trajectory payload is ${bytes} bytes, exceeding the ${MAX_TRAJECTORY_BYTES} byte raven-1 request limit.`,
    );
  }
  return { format: detectTrajectoryFormat(state), bytes };
}

export interface TrajectoryEvidenceSpan {
  text: string;
  score: number;
  start: number;
  end: number;
  sources: Record<string, unknown>[];
  native_sources?: Record<string, unknown>[];
  [key: string]: unknown;
}

function validateEvidence(raw: unknown): TrajectoryEvidenceSpan[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const spans: TrajectoryEvidenceSpan[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    if (typeof entry.text !== "string" || entry.text.length === 0) return null;
    if (typeof entry.score !== "number" || !Number.isFinite(entry.score)) return null;
    if (!Number.isInteger(entry.start) || (entry.start as number) < 0) return null;
    if (!Number.isInteger(entry.end) || (entry.end as number) < 0) return null;
    if ((entry.end as number) < (entry.start as number)) return null;
    if (!Array.isArray(entry.sources) || !entry.sources.every(isRecord)) return null;
    if (entry.native_sources !== undefined && (!Array.isArray(entry.native_sources) || !entry.native_sources.every(isRecord))) {
      return null;
    }
    spans.push(entry as TrajectoryEvidenceSpan);
  }
  return spans;
}

function validateConfidence(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) return { ok: false };
  return { ok: true, value: raw };
}

// raven-1 rounds probabilities to two decimals, so a 16-option distribution can
// drift further from 1 than the Jev tolerance while still being valid.
function probabilitySumTolerance(optionCount: number): number {
  return Math.max(PROBABILITY_SUM_TOLERANCE, 0.005 * optionCount + 1e-9);
}

function validateProbabilities(
  raw: unknown,
  expectedKeys: string[],
): { ok: true; value: Record<string, number> | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (!isRecord(raw)) return { ok: false };
  const keys = Object.keys(raw);
  const expected = new Set(expectedKeys);
  if (keys.length !== expected.size || !keys.every((key) => expected.has(key))) return { ok: false };
  const values: number[] = [];
  for (const value of Object.values(raw)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return { ok: false };
    values.push(value);
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  if (Math.abs(total - 1) > probabilitySumTolerance(expectedKeys.length)) return { ok: false };
  return { ok: true, value: raw as Record<string, number> };
}

export interface TrajectoryQuestionResult {
  id: string;
  type: "noul" | "choice" | "score";
  status: "ok" | "invalid_response" | "refusal";
  probability?: number;
  choice?: string;
  score?: number;
  confidence?: number | null;
  probabilities?: Record<string, number> | null;
  legend?: Record<string, string>;
  evidence: TrajectoryEvidenceSpan[];
}

function invalidResult(id: string, type: TrajectoryQuestionResult["type"]): TrajectoryQuestionResult {
  return { id, type, status: "invalid_response", evidence: [] };
}

/** Validate and project one raven-1 answer against the question that was sent. */
export function projectTrajectoryAnswer(
  id: string,
  question: TrajectoryQuestion,
  rawAnswer: unknown,
): TrajectoryQuestionResult {
  const type = question.type;
  if (!isRecord(rawAnswer)) return invalidResult(id, type);
  if (rawAnswer.type === "refusal") {
    return { id, type, status: "refusal", evidence: [] };
  }
  if (rawAnswer.type !== undefined && rawAnswer.type !== type) {
    return invalidResult(id, type);
  }

  const evidence = validateEvidence(rawAnswer.evidence);
  const confidence = validateConfidence(rawAnswer.confidence);
  if (evidence === null || !confidence.ok) return invalidResult(id, type);

  if (question.type === "noul") {
    const probability = rawAnswer.noul;
    if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) {
      return invalidResult(id, type);
    }
    return {
      id,
      type,
      status: "ok",
      probability,
      confidence: confidence.value,
      evidence,
    };
  }

  if (question.type === "choice") {
    const expectedKeys = Object.keys(question.criteria);
    const choice = rawAnswer.choice;
    if (typeof choice !== "string" || !Object.hasOwn(question.criteria, choice)) {
      return invalidResult(id, type);
    }
    const probabilities = validateProbabilities(rawAnswer.probabilities, expectedKeys);
    if (!probabilities.ok) return invalidResult(id, type);
    if (probabilities.value) {
      const values = Object.values(probabilities.value);
      if (probabilities.value[choice] < Math.max(...values) - 1e-9) return invalidResult(id, type);
    }
    return {
      id,
      type,
      status: "ok",
      choice,
      confidence: confidence.value,
      probabilities: probabilities.value,
      evidence,
    };
  }

  const levels = question.criteria;
  const score = rawAnswer.score;
  if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > levels.length - 1) {
    return invalidResult(id, type);
  }
  const expectedKeys = levels.map((_, index) => String(index));
  const probabilities = validateProbabilities(rawAnswer.probabilities, expectedKeys);
  if (!probabilities.ok) return invalidResult(id, type);
  let legend: Record<string, string>;
  if (rawAnswer.legend === undefined || rawAnswer.legend === null) {
    legend = Object.fromEntries(levels.map((level, index) => [String(index), level]));
  } else {
    if (!isRecord(rawAnswer.legend)) return invalidResult(id, type);
    const legendKeys = Object.keys(rawAnswer.legend);
    if (legendKeys.length !== expectedKeys.length || !expectedKeys.every((key) => Object.hasOwn(rawAnswer.legend as object, key))) {
      return invalidResult(id, type);
    }
    if (!Object.values(rawAnswer.legend).every((value) => typeof value === "string")) {
      return invalidResult(id, type);
    }
    legend = rawAnswer.legend as Record<string, string>;
  }
  return {
    id,
    type,
    status: "ok",
    score,
    confidence: confidence.value,
    probabilities: probabilities.value,
    legend,
    evidence,
  };
}

export interface TrajectoryProjection {
  status: "ok" | "invalid_response" | "refusal";
  results: TrajectoryQuestionResult[];
  invalid: string[];
  refusals: string[];
}

/** Project every answer fail-closed: any invalid answer marks the call invalid. */
export function projectTrajectoryAnswers(
  questions: TrajectoryQuestions,
  answers: Record<string, unknown>,
): TrajectoryProjection {
  const results: TrajectoryQuestionResult[] = [];
  const invalid: string[] = [];
  const refusals: string[] = [];
  for (const [id, question] of Object.entries(questions)) {
    const result = projectTrajectoryAnswer(id, question, answers[id]);
    results.push(result);
    if (result.status === "invalid_response") invalid.push(id);
    else if (result.status === "refusal") refusals.push(id);
  }
  const status = invalid.length > 0 ? "invalid_response" : refusals.length > 0 ? "refusal" : "ok";
  return { status, results, invalid, refusals };
}
