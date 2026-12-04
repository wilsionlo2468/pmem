import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { DatabaseSync } from "node:sqlite";
import { getProjectByName, listProjects, type ProjectRow } from "./db.js";

export class PromptError extends Error {}

/** True when an interactive prompt can be shown. */
export function canPrompt(): boolean {
  return stdin.isTTY === true;
}

async function withRl<T>(fn: (rl: ReturnType<typeof createInterface>) => Promise<T>): Promise<T> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return await fn(rl);
  } finally {
    rl.close();
  }
}

export async function confirm(question: string, fallback: boolean): Promise<boolean> {
  if (!canPrompt()) return fallback;
  const suffix = fallback ? " [Y/n]" : " [y/N]";
  const answer = await withRl((rl) => rl.question(`${question}${suffix}: `));
  const normalized = answer.trim().toLowerCase();
  if (normalized.length === 0) return fallback;
  return normalized === "y" || normalized === "yes";
}

export async function input(question: string, fallback: string): Promise<string> {
  if (!canPrompt()) return fallback;
  const answer = await withRl((rl) => rl.question(`${question} (${fallback}): `));
  const trimmed = answer.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export interface ProjectChoice {
  mode: "existing" | "create";
  project?: ProjectRow;
  name?: string;
}

/**
 * Ask which project the repo belongs to: an existing project or a new one.
 * Non-interactive sessions must pass flags instead (callers enforce this).
 */
export async function chooseProject(db: DatabaseSync, suggestedName: string): Promise<ProjectChoice> {
  const projects = listProjects(db);
  const options: string[] = projects.map((project) => project.name);
  const createLabel = `create new project "${suggestedName}"`;
  const existing = await getProjectByName(db, suggestedName);
  const defaultIndex = existing ? options.indexOf(suggestedName) + 1 : options.length + 1;

  const lines = options.map((name, i) => `  ${i + 1}) ${name}`);
  lines.push(`  ${options.length + 1}) ${createLabel}${defaultIndex === options.length + 1 ? " (default)" : ""}`);
  process.stdout.write(`Which project does this repo belong to?\n${lines.join("\n")}\n`);
  const answer = await withRl((rl) => rl.question(`Choice (${defaultIndex}): `));
  const parsed = Number.parseInt(answer.trim(), 10);
  const index = Number.isNaN(parsed) || parsed < 1 || parsed > options.length + 1 ? defaultIndex : parsed;
  if (index <= options.length) {
    const project = projects[index - 1]!;
    return { mode: "existing", project };
  }
  return { mode: "create", name: suggestedName };
}
