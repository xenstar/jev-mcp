import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeOpenAIDecisionsResponse,
  OpenAIDecisionsResponseError,
  openaiDecisionsUrl,
  toOpenAIDecisionsRequest,
} from "../dist/openai-decisions.js";

test("openaiDecisionsUrl appends /decisions only when the configured URL needs it", () => {
  assert.equal(openaiDecisionsUrl("https://api.surplusintelligence.ai/v1"), "https://api.surplusintelligence.ai/v1/decisions");
  assert.equal(openaiDecisionsUrl("https://api.surplusintelligence.ai/v1/"), "https://api.surplusintelligence.ai/v1/decisions");
  assert.equal(openaiDecisionsUrl("https://api.surplusintelligence.ai/v1/decisions"), "https://api.surplusintelligence.ai/v1/decisions");
  assert.equal(openaiDecisionsUrl("https://api.surplusintelligence.ai/v1/decisions/"), "https://api.surplusintelligence.ai/v1/decisions");
});

test("OpenAI Decisions translation maps noul, choice, and score questions", () => {
  const state = { claims: [{ text: "x", id: "claim0" }], evidence: [{ id: "evidence", text: "y" }] };
  const request = toOpenAIDecisionsRequest(state, {
    rel: {
      type: "choice",
      instructions: "Does the evidence support the claim?",
      criteria: { supports: "implies it", contradicts: "opposes it", says_nothing: "neither" },
    },
    sub: {
      type: "noul",
      instructions: "Is the evidence about the same subject?",
      criteria: { true: "same subject", false: "different subject" },
    },
    conf: { type: "score", instructions: "How confident?", criteria: ["low", "medium", "high"] },
    "field with spaces": { type: "noul", instructions: "No criteria here." },
  });

  assert.equal(request.input, JSON.stringify(state));
  assert.deepEqual(request.keys, ["rel", "sub", "conf", "field with spaces"]);
  assert.deepEqual(request.questions[0], {
    type: "choice",
    name: "rel",
    instructions: "Does the evidence support the claim?",
    choices: [
      { value: "supports", description: "implies it" },
      { value: "contradicts", description: "opposes it" },
      { value: "says_nothing", description: "neither" },
    ],
  });
  assert.equal(request.questions[1].type, "predicate");
  assert.equal(
    request.questions[1].instructions,
    "Is the evidence about the same subject?\n\nCriteria:\ntrue: same subject\nfalse: different subject",
  );
  assert.deepEqual(request.questions[2], {
    type: "score",
    name: "conf",
    instructions: "How confident?",
    levels: [{ label: "low" }, { label: "medium" }, { label: "high" }],
  });
  assert.equal(request.questions[3].name, "q3");

  const stringState = toOpenAIDecisionsRequest("plain evidence text", {
    p: { type: "noul", instructions: "Is it true?" },
  });
  assert.equal(stringState.input, "plain evidence text");
  assert.deepEqual(stringState.questions[0], { type: "predicate", name: "p", instructions: "Is it true?" });
});

test("OpenAI Decisions responses normalize into the Jev answer shapes", () => {
  const result = normalizeOpenAIDecisionsResponse({
    model: "gpt-6-luna",
    answers: [
      {
        type: "choice",
        name: "rel",
        choice: "supports",
        confidence: 0.84,
        probabilities: [
          { value: "supports", probability: 0.91 },
          { value: "contradicts", probability: 0.05 },
          { value: "says_nothing", probability: 0.04 },
        ],
      },
      { type: "predicate", name: "sub", probability: 0.82 },
      {
        type: "score",
        name: "conf",
        score: 1.2,
        confidence: 0.7,
        probabilities: [
          { label: "low", value: 0, probability: 0.1 },
          { label: "medium", value: 1, probability: 0.6 },
          { label: "high", value: 2, probability: 0.3 },
        ],
      },
      { type: "refusal", name: "field with spaces" },
      { type: "score", name: "conf2", score: 1, confidence: 0.5, legend: ["low", "medium", "high"], probabilities: [] },
    ],
    usage: { input_tokens: 412, output_tokens: 0 },
  }, ["rel", "sub", "conf", "field with spaces", "conf2"]);

  assert.deepEqual(result.answers.rel, {
    type: "choice",
    choice: "supports",
    probabilities: { supports: 0.91, contradicts: 0.05, says_nothing: 0.04 },
    confidence: 0.84,
  });
  assert.deepEqual(result.answers.sub, { type: "noul", noul: 0.82 });
  assert.deepEqual(result.answers.conf, {
    type: "score",
    score: 1.2,
    confidence: 0.7,
    probabilities: { "0": 0.1, "1": 0.6, "2": 0.3 },
  });
  assert.deepEqual(result.answers["field with spaces"], { type: "refusal" });
  assert.deepEqual(result.answers.conf2, { type: "score", score: 1, confidence: 0.5 });
  assert.equal(result.model, "gpt-6-luna");
  assert.deepEqual(result.usage, { input_tokens: 412, output_tokens: 0 });
});

test("OpenAI Decisions response validation rejects malformed envelopes", () => {
  for (const body of [null, [], "text"]) {
    assert.throws(() => normalizeOpenAIDecisionsResponse(body, ["a"]), OpenAIDecisionsResponseError);
  }
  assert.throws(() => normalizeOpenAIDecisionsResponse({ answers: {} }, ["a"]), OpenAIDecisionsResponseError);
  assert.throws(() => normalizeOpenAIDecisionsResponse({ answers: [], model: "" }, ["a"]), OpenAIDecisionsResponseError);
  assert.throws(() => normalizeOpenAIDecisionsResponse({ answers: [], usage: { input_tokens: 1 } }, ["a"]), OpenAIDecisionsResponseError);
  assert.deepEqual(normalizeOpenAIDecisionsResponse({ answers: [] }, ["a"]).usage, { input_tokens: 0, output_tokens: 0 });
});
