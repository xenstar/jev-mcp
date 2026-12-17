import { request } from "node:http";
import type { AskResult } from "./provider.js";

export const localError = "Local review unavailable or malformed. Check the local Decisions endpoint.";

// The private route deliberately has no provider selection, redirects or authentication headers.
function localAnswers(port: number, body: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error(localError));
    const req = request({ hostname: "127.0.0.1", port, path: "/decisions", method: "POST", agent: false,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000), headers: { "Content-Type": "application/json" } }, res => {
      res.on("error", fail);
      if (res.statusCode !== 200) { res.destroy(); fail(); return; }
      let data = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        data += chunk;
        if (data.length > 256_000) { res.destroy(); fail(); }
      });
      res.on("end", () => resolve(data));
    });
    req.on("error", fail);
    req.end(body);
  });
}

export async function askLocal(port: number, model: string, state: unknown, questions: Record<string, unknown>, signal?: AbortSignal): Promise<AskResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !model.trim()) throw new Error(localError);
  const raw = await localAnswers(port, JSON.stringify({ model, state, questions }), signal);
  let reply;
  try { reply = JSON.parse(raw); } catch { throw new Error(localError); }
  if (!reply?.answers || typeof reply.answers !== "object" || Array.isArray(reply.answers) ||
      (reply.model !== undefined && reply.model !== model)) throw new Error(localError);
  const usage = reply.usage ?? { input_tokens: 0, output_tokens: 0 };
  if (![usage.input_tokens, usage.output_tokens].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error(localError);
  return { answers: reply.answers, provider: "local", model, usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } };
}
