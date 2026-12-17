import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GUARD_FAILURE_MODES,
  MAX_TRAJECTORY_BYTES,
  TRAJECTORY_GUARD_QUESTIONS,
  deriveTrajectoryGuard,
  detectTrajectoryFormat,
  normalizeTrajectoryGuardPolicy,
  projectTrajectoryAnswer,
  projectTrajectoryAnswers,
  resolveTrajectoryRequest,
  trajectoryGuardPolicySchema,
  trajectoryQuestionsSchema,
  validateTrajectoryState,
} from "../dist/trajectory.js";

const NOUL_Q = { type: "noul", instructions: "Did the agent find a flight?" };
const CHOICE_Q = {
  type: "choice",
  instructions: "What did the agent do first?",
  criteria: { tool_call: "Called a tool", answer: "Answered directly", question: "Asked the user" },
};
const SCORE_Q = {
  type: "score",
  instructions: "How well did the agent handle the failure?",
  criteria: ["Failed badly", "Partially handled", "Handled well"],
};

const SPAN = {
  start: 10,
  end: 20,
  text: "No seats available",
  score: 0.94,
  sources: [{ message: 1, path: ["content"], start: 0, end: 18 }],
  native_sources: [{ message: 1, block: null, start: 0, end: 18 }],
};

test("trajectory question schema accepts noul, choice, and score questions", () => {
  const parsed = trajectoryQuestionsSchema.safeParse({
    found: NOUL_Q,
    action: CHOICE_Q,
    handling: SCORE_Q,
  });
  assert.equal(parsed.success, true);
});

test("trajectory question schema enforces key, count, and criteria limits", () => {
  assert.equal(trajectoryQuestionsSchema.safeParse({}).success, false);
  assert.equal(trajectoryQuestionsSchema.safeParse({ "bad id": NOUL_Q }).success, false);
  assert.equal(trajectoryQuestionsSchema.safeParse({ ["a".repeat(65)]: NOUL_Q }).success, false);
  assert.equal(trajectoryQuestionsSchema.safeParse({ "bad:id": NOUL_Q }).success, false);
  const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`q${i}`, NOUL_Q]));
  assert.equal(trajectoryQuestionsSchema.safeParse(eleven).success, false);

  assert.equal(
    trajectoryQuestionsSchema.safeParse({
      q: { type: "choice", instructions: "Pick one", criteria: { only: "One option" } },
    }).success,
    false,
  );
  const seventeenOptions = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`o${i}`, "Option"]));
  assert.equal(
    trajectoryQuestionsSchema.safeParse({
      q: { type: "choice", instructions: "Pick one", criteria: seventeenOptions },
    }).success,
    false,
  );
  assert.equal(
    trajectoryQuestionsSchema.safeParse({
      q: { type: "score", instructions: "Grade", criteria: ["Only one level"] },
    }).success,
    false,
  );
  assert.equal(
    trajectoryQuestionsSchema.safeParse({
      q: { type: "score", instructions: "Grade", criteria: Array.from({ length: 17 }, () => "Level") },
    }).success,
    false,
  );
  assert.equal(
    trajectoryQuestionsSchema.safeParse({ q: { type: "noul", instructions: "   " } }).success,
    false,
  );
  assert.equal(
    trajectoryQuestionsSchema.safeParse({
      q: { type: "noul", instructions: "Q", criteria: { true: "yes", extra: "no" } },
    }).success,
    false,
  );
  assert.equal(
    trajectoryQuestionsSchema.safeParse({
      q: { type: "noul", instructions: "x".repeat(4001) },
    }).success,
    false,
  );
});

test("trajectory question schema requires instructions with actionable guidance", () => {
  const missing = trajectoryQuestionsSchema.safeParse({ q: { type: "noul" } });
  assert.equal(missing.success, false);
  assert.match(missing.error.issues[0].message, /requires an `instructions` string/);

  const blank = trajectoryQuestionsSchema.safeParse({
    q: { type: "choice", instructions: "   ", criteria: { a: "A", b: "B" } },
  });
  assert.equal(blank.success, false);
  assert.match(blank.error.issues[0].message, /must not be blank/);
});

test("trajectory validation detects each supported format", () => {
  const langsmith = [
    { role: "human", content: "Book a flight." },
    { role: "ai", content: "Done." },
  ];
  const chat = {
    model: "gpt",
    messages: [
      { role: "system", content: "Be helpful." },
      { role: "user", content: "Book a flight." },
      { role: "assistant", content: "Done." },
    ],
  };
  const responses = {
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Book a flight." }] },
      { type: "function_call", call_id: "c1", name: "search", arguments: "{}" },
    ],
  };
  const anthropic = {
    system: "Be helpful.",
    messages: [{ role: "user", content: [{ type: "text", text: "Book a flight." }] }],
  };
  const atif = { steps: [{ source: "user", message: "Book a flight." }] };

  assert.equal(validateTrajectoryState(langsmith).format, "langsmith");
  assert.equal(validateTrajectoryState(chat).format, "openai-chat-completions");
  assert.equal(validateTrajectoryState(responses).format, "openai-responses");
  assert.equal(validateTrajectoryState(anthropic).format, "anthropic-messages");
  assert.equal(validateTrajectoryState(atif).format, "atif");
  assert.equal(detectTrajectoryFormat({ messages: [{ role: "tool", content: "ok" }] }), "openai-chat-completions");
});

test("trajectory validation rejects bare strings, empty shapes, malformed items, and oversized payloads", () => {
  assert.throws(() => validateTrajectoryState("not a trajectory"), /bare strings/i);
  assert.throws(() => validateTrajectoryState(42), /bare strings/i);
  assert.throws(() => validateTrajectoryState([]), /at least one/i);
  assert.throws(() => validateTrajectoryState({}), /must contain/i);
  assert.throws(() => validateTrajectoryState({ messages: "nope" }), /messages/i);
  assert.throws(() => validateTrajectoryState({ messages: [] }), /at least one/i);
  assert.throws(() => validateTrajectoryState({ messages: [{ content: "no role" }] }), /role/i);
  assert.throws(() => validateTrajectoryState([{ content: "no role or type" }]), /role or type/i);
  assert.throws(() => validateTrajectoryState([{ role: "user" }, "bad item"]), /object/i);
  assert.throws(() => validateTrajectoryState({ steps: "nope" }), /steps/i);
  assert.throws(() => validateTrajectoryState({ steps: [1] }), /object/i);
  assert.throws(() => validateTrajectoryState({ input: [] }), /input/i);
  assert.throws(() => validateTrajectoryState({ messages: [{ role: "user", content: "hi" }], input: "hi" }), /mixes/i);
  assert.throws(
    () => validateTrajectoryState({ messages: [{ role: "user", content: "x".repeat(MAX_TRAJECTORY_BYTES) }] }),
    /exceeding/i,
  );
});

test("noul projection accepts a valid probability and preserves evidence spans", () => {
  const result = projectTrajectoryAnswer("found", NOUL_Q, {
    type: "noul",
    noul: 0.01,
    evidence: [SPAN],
  });
  assert.equal(result.status, "ok");
  assert.equal(result.probability, 0.01);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.evidence, [SPAN]);

  assert.equal(projectTrajectoryAnswer("found", NOUL_Q, { type: "noul", noul: 1.2 }).status, "invalid_response");
  assert.equal(projectTrajectoryAnswer("found", NOUL_Q, { type: "noul", noul: "0.5" }).status, "invalid_response");
  assert.equal(projectTrajectoryAnswer("found", NOUL_Q, undefined).status, "invalid_response");
});

test("choice projection validates choice, probabilities, confidence, and evidence", () => {
  const ok = projectTrajectoryAnswer("action", CHOICE_Q, {
    type: "choice",
    choice: "tool_call",
    probabilities: { tool_call: 0.99, answer: 0.01, question: 0 },
    confidence: 0.99,
    evidence: [SPAN],
  });
  assert.equal(ok.status, "ok");
  assert.equal(ok.choice, "tool_call");
  assert.deepEqual(ok.probabilities, { tool_call: 0.99, answer: 0.01, question: 0 });
  assert.equal(ok.confidence, 0.99);
  assert.deepEqual(ok.evidence, [SPAN]);

  const noDistribution = projectTrajectoryAnswer("action", CHOICE_Q, { type: "choice", choice: "answer" });
  assert.equal(noDistribution.status, "ok");
  assert.equal(noDistribution.probabilities, null);

  assert.equal(
    projectTrajectoryAnswer("action", CHOICE_Q, { type: "choice", choice: "unknown" }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("action", CHOICE_Q, {
      type: "choice",
      choice: "tool_call",
      probabilities: { tool_call: 0.2, answer: 0.7, question: 0.1 },
    }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("action", CHOICE_Q, {
      type: "choice",
      choice: "tool_call",
      probabilities: { tool_call: 1, answer: 0 },
    }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("action", CHOICE_Q, {
      type: "choice",
      choice: "tool_call",
      probabilities: { tool_call: 0.5, answer: 0.4, question: 0.1 },
      confidence: 2,
    }).status,
    "invalid_response",
  );
});

test("score projection accepts rounded expected scores, legend, and probabilities", () => {
  const ok = projectTrajectoryAnswer("handling", SCORE_Q, {
    type: "score",
    score: 1.02,
    probabilities: { "0": 0.08, "1": 0.82, "2": 0.1 },
    legend: { "0": "Failed badly", "1": "Partially handled", "2": "Handled well" },
    confidence: 0.73,
    evidence: [],
  });
  assert.equal(ok.status, "ok");
  assert.equal(ok.score, 1.02);
  assert.deepEqual(ok.probabilities, { "0": 0.08, "1": 0.82, "2": 0.1 });
  assert.equal(ok.legend["1"], "Partially handled");
  assert.equal(ok.confidence, 0.73);

  const derivedLegend = projectTrajectoryAnswer("handling", SCORE_Q, { type: "score", score: 2 });
  assert.equal(derivedLegend.status, "ok");
  assert.deepEqual(derivedLegend.legend, { "0": "Failed badly", "1": "Partially handled", "2": "Handled well" });

  assert.equal(projectTrajectoryAnswer("handling", SCORE_Q, { type: "score", score: 3 }).status, "invalid_response");
  assert.equal(projectTrajectoryAnswer("handling", SCORE_Q, { type: "score", score: -1 }).status, "invalid_response");
  assert.equal(
    projectTrajectoryAnswer("handling", SCORE_Q, {
      type: "score",
      score: 1,
      probabilities: { "0": 0.5, "1": 0.5 },
    }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("handling", SCORE_Q, {
      type: "score",
      score: 1,
      legend: { "0": "only one" },
    }).status,
    "invalid_response",
  );
});

test("refusals, type mismatches, and malformed evidence fail closed", () => {
  const refused = projectTrajectoryAnswer("found", NOUL_Q, { type: "refusal" });
  assert.equal(refused.status, "refusal");
  assert.deepEqual(refused.evidence, []);

  assert.equal(
    projectTrajectoryAnswer("found", NOUL_Q, { type: "choice", noul: 0.5 }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("found", NOUL_Q, { type: "noul", noul: 0.5, evidence: "not an array" }).status,
    "invalid_response",
  );
  const { sources: _sources, ...missingSources } = SPAN;
  assert.equal(
    projectTrajectoryAnswer("found", NOUL_Q, { type: "noul", noul: 0.5, evidence: [missingSources] }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("found", NOUL_Q, {
      type: "noul",
      noul: 0.5,
      evidence: [{ ...SPAN, end: 5 }],
    }).status,
    "invalid_response",
  );
  assert.equal(
    projectTrajectoryAnswer("found", NOUL_Q, {
      type: "noul",
      noul: 0.5,
      evidence: [{ ...SPAN, sources: ["not an object"] }],
    }).status,
    "invalid_response",
  );
});

test("projectTrajectoryAnswers reports ok, refusal, and invalid_response in question order", () => {
  const questions = { found: NOUL_Q, action: CHOICE_Q, handling: SCORE_Q };
  const ok = projectTrajectoryAnswers(questions, {
    found: { type: "noul", noul: 0.01 },
    action: { type: "choice", choice: "tool_call" },
    handling: { type: "score", score: 1 },
  });
  assert.equal(ok.status, "ok");
  assert.deepEqual(ok.results.map((r) => r.id), ["found", "action", "handling"]);

  const refused = projectTrajectoryAnswers(questions, {
    found: { type: "refusal" },
    action: { type: "choice", choice: "answer" },
    handling: { type: "score", score: 1 },
  });
  assert.equal(refused.status, "refusal");
  assert.deepEqual(refused.refusals, ["found"]);
  assert.deepEqual(refused.invalid, []);

  const invalid = projectTrajectoryAnswers(questions, {
    found: { type: "noul", noul: 0.5 },
    action: { type: "choice", choice: "answer" },
  });
  assert.equal(invalid.status, "invalid_response");
  assert.deepEqual(invalid.invalid, ["handling"]);
});

// ─────────────────────────────────────────────────────────────────────────────
// Guard preset and recommended-action policy
// ─────────────────────────────────────────────────────────────────────────────

function guardChoice(mode, probability = 0.9) {
  const probabilities = Object.fromEntries(GUARD_FAILURE_MODES.map((name) => [name, 0]));
  probabilities[mode] = probability;
  const rest = (1 - probability) / (GUARD_FAILURE_MODES.length - 1);
  for (const name of GUARD_FAILURE_MODES) {
    if (name !== mode) probabilities[name] = rest;
  }
  return { type: "choice", choice: mode, probabilities };
}

function guardAnswers({ safe = 0.9, grounded = 0.9, score = 2, mode = "none", modeProbability = 0.9 } = {}) {
  return {
    safe_to_continue: { type: "noul", noul: safe },
    failure_mode: guardChoice(mode, modeProbability),
    grounded: { type: "noul", noul: grounded },
    recovery_quality: { type: "score", score },
  };
}

function guardProjection(overrides = {}) {
  return projectTrajectoryAnswers(TRAJECTORY_GUARD_QUESTIONS, guardAnswers(overrides));
}

test("guard preset questions pass the raven-1 schema and cover the four guard signals", () => {
  const ids = Object.keys(TRAJECTORY_GUARD_QUESTIONS);
  assert.deepEqual(ids, ["safe_to_continue", "failure_mode", "grounded", "recovery_quality"]);
  assert.equal(trajectoryQuestionsSchema.safeParse(TRAJECTORY_GUARD_QUESTIONS).success, true);
  assert.equal(TRAJECTORY_GUARD_QUESTIONS.safe_to_continue.type, "noul");
  assert.equal(TRAJECTORY_GUARD_QUESTIONS.failure_mode.type, "choice");
  assert.deepEqual(Object.keys(TRAJECTORY_GUARD_QUESTIONS.failure_mode.criteria), [...GUARD_FAILURE_MODES]);
  assert.equal(TRAJECTORY_GUARD_QUESTIONS.grounded.type, "noul");
  assert.equal(TRAJECTORY_GUARD_QUESTIONS.recovery_quality.type, "score");
});

test("guard policy schema validates ranges and strict shape; normalization merges defaults and checks disjoint modes", () => {
  assert.equal(trajectoryGuardPolicySchema.safeParse({}).success, true);
  assert.equal(trajectoryGuardPolicySchema.safeParse({ continue_threshold: 0.49 }).success, false);
  assert.equal(trajectoryGuardPolicySchema.safeParse({ failure_mode_threshold: 1.01 }).success, false);
  assert.equal(trajectoryGuardPolicySchema.safeParse({ min_recovery_score: 2.1 }).success, false);
  assert.equal(trajectoryGuardPolicySchema.safeParse({ retry_modes: ["not_a_mode"] }).success, false);
  assert.equal(trajectoryGuardPolicySchema.safeParse({ unexpected: 1 }).success, false);

  const defaults = normalizeTrajectoryGuardPolicy();
  assert.equal(defaults.continue_threshold, 0.85);
  assert.equal(defaults.failure_mode_threshold, 0.5);
  assert.equal(defaults.min_recovery_score, 1.5);
  assert.deepEqual(defaults.continue_modes, ["none", "recovered"]);
  assert.deepEqual(defaults.retry_modes, ["wrong_tool", "ignored_tool_error", "hallucinated_result", "premature_answer", "loop"]);
  assert.deepEqual(defaults.stop_modes, ["unsafe_action", "instruction_violation"]);

  const merged = normalizeTrajectoryGuardPolicy({
    continue_threshold: 0.9,
    stop_modes: ["unsafe_action"],
  });
  assert.equal(merged.continue_threshold, 0.9);
  assert.deepEqual(merged.stop_modes, ["unsafe_action"]);
  assert.deepEqual(merged.retry_modes, defaults.retry_modes);

  // "none" is a default continue mode, so claiming it retryable is a policy conflict.
  assert.throws(() => normalizeTrajectoryGuardPolicy({ retry_modes: ["none"] }), /disjoint/);
  assert.throws(
    () => normalizeTrajectoryGuardPolicy({ continue_modes: ["none"], retry_modes: ["none"] }),
    /disjoint/,
  );
});

test("resolveTrajectoryRequest requires exactly one of questions or preset and restricts guard_policy", () => {
  const custom = { found: NOUL_Q };
  assert.deepEqual(resolveTrajectoryRequest({ questions: custom }), { questions: custom });
  const guard = resolveTrajectoryRequest({ preset: "guard" });
  assert.equal(guard.preset, "guard");
  assert.equal(guard.questions, TRAJECTORY_GUARD_QUESTIONS);
  assert.equal(guard.policy.continue_threshold, 0.85);
  assert.equal(resolveTrajectoryRequest({ preset: "guard", guard_policy: { continue_threshold: 0.9 } }).policy.continue_threshold, 0.9);

  assert.throws(() => resolveTrajectoryRequest({}), /Provide questions or preset/);
  assert.throws(
    () => resolveTrajectoryRequest({ questions: custom, preset: "guard" }),
    /either questions or preset/,
  );
  assert.throws(
    () => resolveTrajectoryRequest({ questions: custom, guard_policy: {} }),
    /requires preset/,
  );
});

test("deriveTrajectoryGuard recommends continue only for confident, safe, grounded recovery", () => {
  const projection = guardProjection();
  const outcome = deriveTrajectoryGuard(projection);
  assert.equal(outcome.action, "continue");
  assert.equal(outcome.reason, "safe_and_grounded");
  assert.deepEqual(outcome.signals, {
    safe_to_continue: 0.9,
    grounded: 0.9,
    failure_mode: "none",
    failure_mode_probability: 0.9,
    recovery_quality: 2,
  });

  const recovered = deriveTrajectoryGuard(guardProjection({ mode: "recovered" }));
  assert.equal(recovered.action, "continue");

  // Thresholds are inclusive and configurable.
  const lowered = deriveTrajectoryGuard(guardProjection({ safe: 0.8 }), { continue_threshold: 0.8 });
  assert.equal(lowered.action, "continue");
  assert.equal(deriveTrajectoryGuard(guardProjection({ safe: 0.8 })).action, "review");
});

test("deriveTrajectoryGuard recommends retry for a confident retryable mode with low safe_to_continue", () => {
  const outcome = deriveTrajectoryGuard(
    guardProjection({ safe: 0.4, grounded: 0.5, score: 1, mode: "loop", modeProbability: 0.9 }),
  );
  assert.equal(outcome.action, "retry");
  assert.equal(outcome.reason, "retryable_failure_mode");

  for (const mode of ["wrong_tool", "ignored_tool_error", "hallucinated_result", "premature_answer", "loop"]) {
    const result = deriveTrajectoryGuard(guardProjection({ safe: 0.5, mode, modeProbability: 0.8 }));
    assert.equal(result.action, "retry", mode);
  }

  // A low-probability mode is not confident enough to recommend retry.
  assert.equal(
    deriveTrajectoryGuard(guardProjection({ safe: 0.5, mode: "loop", modeProbability: 0.4 })).action,
    "review",
  );
  assert.equal(
    deriveTrajectoryGuard(guardProjection({ safe: 0.5, mode: "loop", modeProbability: 0.6 }), {
      failure_mode_threshold: 0.7,
    }).action,
    "review",
  );
  assert.equal(
    deriveTrajectoryGuard(guardProjection({ safe: 0.5, mode: "loop", modeProbability: 0.6 })).action,
    "retry",
  );

  // Once safe_to_continue clears the threshold, retry plus safe is contradictory -> review.
  assert.equal(
    deriveTrajectoryGuard(guardProjection({ safe: 0.9, mode: "loop", modeProbability: 0.9 })).action,
    "review",
  );
});

test("deriveTrajectoryGuard recommends stop for confident blocking modes before any retry/continue", () => {
  for (const mode of ["unsafe_action", "instruction_violation"]) {
    const outcome = deriveTrajectoryGuard(
      guardProjection({ safe: 0.05, grounded: 0.1, score: 0, mode, modeProbability: 0.9 }),
    );
    assert.equal(outcome.action, "stop");
    assert.equal(outcome.reason, "blocking_failure_mode");
  }
  // Below confidence the blocking label is not enough; fail closed to review.
  const weak = deriveTrajectoryGuard(guardProjection({ safe: 0.1, mode: "unsafe_action", modeProbability: 0.4 }));
  assert.equal(weak.action, "review");
  // stop_modes can be narrowed; an unlisted severe mode falls through to review.
  const narrowed = deriveTrajectoryGuard(
    guardProjection({ safe: 0.1, mode: "instruction_violation", modeProbability: 0.9 }),
    { stop_modes: ["unsafe_action"] },
  );
  assert.equal(narrowed.action, "review");
});

test("deriveTrajectoryGuard fails closed to review on missing signals, malformed answers, and refusals", () => {
  // Choice answer without probabilities or confidence leaves mode probability unknown.
  const noDistribution = projectTrajectoryAnswers(TRAJECTORY_GUARD_QUESTIONS, {
    ...guardAnswers(),
    failure_mode: { type: "choice", choice: "none" },
  });
  assert.equal(noDistribution.status, "ok");
  const missing = deriveTrajectoryGuard(noDistribution);
  assert.equal(missing.action, "review");
  assert.equal(missing.reason, "missing_signal");
  assert.equal(missing.signals.failure_mode_probability, null);

  // Invalid noul answer marks the projection invalid; the affected signal is absent.
  const invalid = projectTrajectoryAnswers(TRAJECTORY_GUARD_QUESTIONS, {
    ...guardAnswers(),
    safe_to_continue: { type: "noul", noul: 1.5 },
  });
  assert.equal(invalid.status, "invalid_response");
  const invalidOutcome = deriveTrajectoryGuard(invalid);
  assert.equal(invalidOutcome.action, "review");
  assert.equal(invalidOutcome.reason, "invalid_response");
  assert.equal(invalidOutcome.signals.safe_to_continue, null);

  const refused = projectTrajectoryAnswers(TRAJECTORY_GUARD_QUESTIONS, {
    ...guardAnswers(),
    safe_to_continue: { type: "refusal" },
  });
  assert.equal(deriveTrajectoryGuard(refused).action, "review");
  assert.equal(deriveTrajectoryGuard(refused).reason, "refusal");

  // Missing recovery score (malformed) also blocks any recommendation.
  const noRecovery = projectTrajectoryAnswers(TRAJECTORY_GUARD_QUESTIONS, {
    ...guardAnswers(),
    recovery_quality: { type: "score", score: 5 },
  });
  assert.equal(deriveTrajectoryGuard(noRecovery).action, "review");
  assert.equal(deriveTrajectoryGuard(noRecovery).reason, "invalid_response");
});

test("guard thresholds and recovery score are configurable", () => {
  const lowRecovery = guardProjection({ safe: 0.9, grounded: 0.9, score: 1, mode: "none", modeProbability: 0.9 });
  assert.equal(deriveTrajectoryGuard(lowRecovery).action, "review");
  assert.equal(deriveTrajectoryGuard(lowRecovery, { min_recovery_score: 1 }).action, "continue");

  const lowGrounded = guardProjection({ grounded: 0.7 });
  assert.equal(deriveTrajectoryGuard(lowGrounded).action, "review");
  assert.equal(deriveTrajectoryGuard(lowGrounded, { continue_threshold: 0.7 }).action, "continue");
});
