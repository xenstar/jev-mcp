// Prototype: compare fresh-worker-per-call vs a reused regex worker.
// Uses the same worker body semantics as src/lib.ts runRegex.
import { Worker } from "node:worker_threads";
import { performance } from "node:perf_hooks";

const FRESH_SOURCE = `
import { parentPort, workerData } from "node:worker_threads";
const { document, pattern, flags, maxCandidates, maxCandidateChars } = workerData;
try {
  const re = new RegExp(pattern, flags);
  const seen = new Set();
  const candidates = [];
  let truncated = false;
  let tooLong = 0;
  for (const match of document.matchAll(re)) {
    const value = match[0];
    if (value.length === 0 || seen.has(value)) continue;
    seen.add(value);
    if (value.length > maxCandidateChars) { tooLong += 1; continue; }
    if (candidates.length >= maxCandidates) { truncated = true; break; }
    candidates.push(value);
  }
  parentPort.postMessage({ candidates, truncated, tooLong });
} catch (error) {
  parentPort.postMessage({ candidates: [], truncated: false, tooLong: 0, error: String(error && error.message ? error.message : error) });
}
`;

const REUSED_SOURCE = `
import { parentPort } from "node:worker_threads";
parentPort.on("message", (job) => {
  const { id, document, pattern, flags, maxCandidates, maxCandidateChars } = job;
  const reply = { id };
  try {
    const re = new RegExp(pattern, flags);
    const seen = new Set();
    const candidates = [];
    let truncated = false;
    let tooLong = 0;
    for (const match of document.matchAll(re)) {
      const value = match[0];
      if (value.length === 0 || seen.has(value)) continue;
      seen.add(value);
      if (value.length > maxCandidateChars) { tooLong += 1; continue; }
      if (candidates.length >= maxCandidates) { truncated = true; break; }
      candidates.push(value);
    }
    Object.assign(reply, { candidates, truncated, tooLong });
  } catch (error) {
    Object.assign(reply, { candidates: [], truncated: false, tooLong: 0, error: String(error && error.message ? error.message : error) });
  }
  parentPort.postMessage(reply);
});
`;

const job = {
  document: "Release v1.2.3 shipped on 2026-11-03; version 1.2.3 and 1.2.4.",
  pattern: "[0-9]+\\.[0-9]+\\.[0-9]+",
  flags: "g",
  maxCandidates: 20,
  maxCandidateChars: 2000,
};

function summarize(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
  return { count: s.length, p50_ms: +q(0.5).toFixed(2), p90_ms: +q(0.9).toFixed(2), p99_ms: +q(0.99).toFixed(2), mean_ms: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2) };
}

async function freshRun() {
  return new Promise((resolve, reject) => {
    const t = performance.now();
    const w = new Worker(FRESH_SOURCE, { eval: true, workerData: job });
    w.once("message", () => { const ms = performance.now() - t; w.terminate().then(() => resolve(ms)); });
    w.once("error", reject);
  });
}

const reused = new Worker(REUSED_SOURCE, { eval: true });
let nextId = 0;
const pending = new Map();
reused.on("message", (msg) => { const r = pending.get(msg.id); if (r) { pending.delete(msg.id); r(msg); } });
function reusedRun() {
  return new Promise((resolve) => {
    const id = ++nextId;
    const t = performance.now();
    pending.set(id, () => resolve(performance.now() - t));
    reused.postMessage({ id, ...job });
  });
}

// warm up both paths
await freshRun();
await reusedRun();
const fresh = [];
const warm = [];
for (let i = 0; i < 40; i++) {
  fresh.push(await freshRun());
  warm.push(await reusedRun());
}
await reused.terminate();
console.log(JSON.stringify({ fresh_worker_per_call: summarize(fresh), reused_worker: summarize(warm) }, null, 2));
