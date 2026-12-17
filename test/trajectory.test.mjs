import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_TRAJECTORY_BYTES,
  detectTrajectoryFormat,
  projectTrajectoryAnswer,
  projectTrajectoryAnswers,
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
