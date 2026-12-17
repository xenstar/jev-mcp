// Shared harness adapter for end-of-turn trajectory evaluation.
// Works from any plugin, extension, wrapper, or CI job that can produce a
// raven-1 trajectory (or a Claude Code/Codex style Stop payload). The hook is
// still opt-in: pass --enable in args or set SECONDJUDGE_TRAJECTORY_HOOK=1.
import { spawn } from "node:child_process";

export function runTrajectoryHook(payload, {
  command = "secondjudge-mcp",
  args = ["trajectory-hook", "--json"],
  timeoutMs = 150_000,
  env = process.env,
  cwd,
  shell = false,
} = {}) {
  return new Promise((resolve) => {
    let child;
    let stdout = "";
    let settled = false;
    let killTimer;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve(value);
    };
    const fail = () => {
      if (settled) return;
      child?.kill("SIGTERM");
      killTimer = setTimeout(() => {
        child?.kill("SIGKILL");
        finish(null);
      }, 3_500);
    };
    const timer = setTimeout(fail, timeoutMs);
    try {
      // Compiled hosts such as OpenCode can pass command: "node" with args
      // pointing at dist/index.js, or another Node runnable. By default this
      // resolves the installed secondjudge-mcp CLI from PATH.
      child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, shell });
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.stdout.on("data", (chunk) => {
        if (settled) return;
        stdout += chunk;
        if (Buffer.byteLength(stdout) > 1_048_576) fail();
      });
      child.on("close", (code) => {
        if (settled) return;
        if (code !== 0) return finish(null);
        try {
          const parsed = JSON.parse(stdout.trim());
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return finish(null);
          finish(parsed);
        } catch {
          finish(null);
        }
      });
      child.stdin.end(JSON.stringify(payload));
    } catch {
      fail();
    }
  });
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseToolInput(value) {
  if (isRecord(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Fall through to the raw string shape.
    }
    return { input: value };
  }
  if (value === undefined || value === null) return {};
  return { input: value };
}

function toolResultText(state) {
  const parts = [];
  if (Array.isArray(state.content)) {
    for (const part of state.content) {
      if (typeof part === "string") parts.push(part);
      else if (isRecord(part) && typeof part.text === "string") parts.push(part.text);
      else if (part !== undefined && part !== null) {
        try {
          parts.push(JSON.stringify(part));
        } catch {
          // Skip unserializable attachments.
        }
      }
    }
  }
  if (state.status === "error" && state.error !== undefined) {
    const errorText =
      typeof state.error === "string" ? state.error : isRecord(state.error) && typeof state.error.message === "string"
        ? state.error.message
        : (() => {
            try {
              return JSON.stringify(state.error);
            } catch {
              return "";
            }
          })();
    if (errorText) parts.push(errorText);
  }
  if (parts.length === 0 && state.structured !== undefined) {
    try {
      parts.push(JSON.stringify(state.structured));
    } catch {
      // Ignore circular/structured values.
    }
  }
  return parts.join("\n");
}

/**
 * Convert OpenCode V2 session.context() messages into Anthropic Messages shape
 * accepted by raven-1. Text, reasoning, and tool calls become assistant blocks;
 * completed/error tool results become user tool_result blocks.
 */
export function openCodeTrajectory(sessionMessages) {
  if (!Array.isArray(sessionMessages)) return null;
  const messages = [];
  const append = (role, blocks) => {
    if (blocks.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
    } else {
      messages.push({ role, content: [...blocks] });
    }
  };

  for (const message of sessionMessages) {
    if (!isRecord(message)) continue;
    if (message.type === "user") {
      if (typeof message.text === "string" && message.text) {
        append("user", [{ type: "text", text: message.text }]);
      }
      continue;
    }
    if (message.type === "shell") {
      const id = typeof message.callID === "string" && message.callID ? message.callID : `opencode-shell-${messages.length}`;
      append("assistant", [
        { type: "tool_use", id, name: "shell", input: { command: String(message.command ?? "") } },
      ]);
      append("user", [{ type: "tool_result", tool_use_id: id, content: String(message.output ?? "") }]);
      continue;
    }
    if (message.type !== "assistant" || !Array.isArray(message.content)) continue;
    const assistantBlocks = [];
    const toolResults = [];
    message.content.forEach((part, index) => {
      if (!isRecord(part)) return;
      if (part.type === "text" && typeof part.text === "string" && part.text) {
        assistantBlocks.push({ type: "text", text: part.text });
      } else if (part.type === "reasoning" && typeof part.text === "string" && part.text) {
        assistantBlocks.push({ type: "thinking", thinking: part.text });
      } else if (part.type === "tool" && isRecord(part.state)) {
        const id = typeof part.id === "string" && part.id ? part.id : `opencode-tool-${index}`;
        assistantBlocks.push({
          type: "tool_use",
          id,
          name: typeof part.name === "string" && part.name ? part.name : "tool",
          input: parseToolInput(part.state.input),
        });
        if (part.state.status === "completed" || part.state.status === "error") {
          toolResults.push({
            type: "tool_result",
            tool_use_id: id,
            content: toolResultText(part.state),
            ...(part.state.status === "error" ? { is_error: true } : {}),
          });
        }
      }
    });
    append("assistant", assistantBlocks);
    append("user", toolResults);
  }
  return messages.length > 0 ? { messages } : null;
}
