import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";

// Backlog.md updates updated_date on status changes and subsequent edits.
// Later edits can extend retention. Never infer closure from file timestamps.
function timestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace(/(:\d\d)Z$/, "$1.000Z") ? ms : NaN;
}

function taskFile(root: string, id: string) {
  const matches: string[] = [];
  function visit(dir: string) {
    if (!lstatSync(dir).isDirectory()) throw new Error("Invalid task directory");
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Linked task entry");
      if (entry.isDirectory()) visit(path);
      else if (entry.name.toUpperCase().match(/^([A-Z][A-Z0-9]*-\d+(?:\.\d+)*)(?:\s+.*)?\.MD$/)?.[1] === id) matches.push(path);
    }
  }
  for (const name of ["backlog", ".backlog"]) {
    const board = join(root, name);
    const stat = lstatSync(board, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isDirectory()) return;
    const tasks = join(board, "tasks");
    if (lstatSync(tasks, { throwIfNoEntry: false })) visit(tasks);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export function taskMetadata(root: string, task: unknown) {
  try {
    if (typeof task !== "string" || !/^[A-Z][A-Z0-9]*-\d+(?:\.\d+)*$/i.test(task)) return;
    const file = taskFile(root, task.toUpperCase());
    if (!file) return;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512_000) return;
    const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(readFileSync(file, "utf8"));
    if (!header) return;
    const doc = parseDocument(header[1]);
    if (doc.errors.length || doc.warnings.length) return;
    const data = doc.toJS({ maxAliasCount: 0 });
    if (typeof data?.id !== "string" || data.id.toUpperCase() !== task.toUpperCase() || typeof data.status !== "string") return;
    return data as Record<string, unknown>;
  } catch {
    return; // Missing, unreadable or ambiguous board: preserve the evidence.
  }
}

export function closedBy(root: string, task: unknown, cutoff: number): boolean {
  const data = taskMetadata(root, task);
  if (data?.status !== "Done") return false;
  const dates = ["completed_date", "closed_date", "updated_date"].filter(key => Object.hasOwn(data, key));
  return dates.length > 0 && dates.every(key => timestamp(data[key]) <= cutoff);
}
