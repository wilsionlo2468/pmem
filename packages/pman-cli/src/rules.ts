import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDb, getRepoByPath, getProjectByName, insertRule, getRuleById, listRulesByProject, listAllRules, deleteRule, type RuleWithProject } from "./db.js";
import { resolveContext } from "./context.js";
import { upsertMarkedSection, MARKED_TARGETS, SKILL_TARGETS, type SkillTarget } from "./skill.js";
import { normalizeTags } from "./notes.js";

export type { RuleWithProject };

export class RuleError extends Error {}

export interface RuleAddOptions {
  text: string;
  tags?: string;
  project?: string;
  root?: string;
}

/** Record a project rule (constraint/convention the project always follows). */
export function runRuleAdd(opts: RuleAddOptions): RuleWithProject {
  const db = openDb();
  const text = opts.text.trim();
  if (text.length === 0) throw new RuleError("Rule text must not be empty");
  let project: { id: number; name: string } | undefined;
  if (opts.project !== undefined) {
    const row = getProjectByName(db, opts.project);
    if (!row) throw new RuleError(`Unknown project: ${opts.project}`);
    project = { id: row.id, name: row.name };
  } else {
    const ctx = getRepoByPath(db, resolve(opts.root ?? process.cwd()));
    if (!ctx) {
      throw new RuleError("Cannot determine project: run inside a registered repo, or pass --project <name>.");
    }
    project = { id: ctx.project_id, name: ctx.project_name };
  }
  const rule = insertRule(db, { projectId: project.id, text, tags: normalizeTags(opts.tags).join(",") });
  const full = getRuleById(db, rule.id);
  if (!full) throw new RuleError("Rule vanished after insert");
  return full;
}

export interface RuleListOptions {
  project?: string;
  all?: boolean;
  root?: string;
  query?: string;
}

export interface RuleListResult {
  projectName: string | null;
  rules: RuleWithProject[];
}

export function runRuleList(opts: RuleListOptions): RuleListResult {
  const db = openDb();
  let rules: RuleWithProject[];
  let projectName: string | null;
  if (opts.all) {
    rules = listAllRules(db);
    projectName = null;
  } else {
    let projectId: number | undefined;
    if (opts.project !== undefined) {
      const project = getProjectByName(db, opts.project);
      if (!project) throw new RuleError(`Unknown project: ${opts.project}`);
      projectId = project.id;
      projectName = project.name;
    } else {
      const ctx = getRepoByPath(db, resolve(opts.root ?? process.cwd()));
      if (!ctx) {
        throw new RuleError("Cannot determine scope: run inside a registered repo, or pass --project <name> or --all.");
      }
      projectId = ctx.project_id;
      projectName = ctx.project_name;
    }
    rules = listRulesByProject(db, projectId);
  }
  if (opts.query !== undefined && opts.query.length > 0) {
    const q = opts.query.toLowerCase();
    rules = rules.filter((rule) => rule.text.toLowerCase().includes(q) || rule.tags.includes(q));
  }
  return { projectName, rules };
}

export interface RuleRemoveOptions {
  id: number;
}

/** Delete a rule. Returns the removed rule, or undefined when absent. */
export function runRuleRemove(opts: RuleRemoveOptions): RuleWithProject | undefined {
  const db = openDb();
  const rule = getRuleById(db, opts.id);
  if (!rule) return undefined;
  deleteRule(db, opts.id);
  return rule;
}

export function formatRuleLine(rule: RuleWithProject): string {
  const tags = rule.tags.length > 0 ? ` ${rule.tags.split(",").map((tag) => `#${tag}`).join(" ")}` : "";
  const project = rule.project_name.length > 0 ? `  (${rule.project_name})` : "";
  return `#${rule.id}  ${rule.text}${tags}${project}`;
}

export function formatRuleListText(result: RuleListResult): string {
  const scopeLabel = result.projectName === null ? "all projects" : `project ${result.projectName}`;
  if (result.rules.length === 0) {
    return `No rules for ${scopeLabel}. Add one with: pman rule add "<text>"`;
  }
  const lines = [`Rules for ${scopeLabel}:`];
  for (const rule of result.rules) lines.push(`  ${formatRuleLine(rule)}`);
  lines.push(`Total: ${result.rules.length}`);
  return lines.join("\n");
}

export interface RulesExportOptions {
  target?: SkillTarget;
  root?: string;
  print?: boolean;
}

export interface RulesExportResult {
  target: SkillTarget;
  path: string;
  wrote: boolean;
  updated: boolean;
  count: number;
  doc: string;
}

function renderRulesDoc(rules: RuleWithProject[], projectName: string): string {
  const lines = [`# pman project rules - ${projectName}`, "", "Constraints every session must follow:", ""];
  for (const rule of rules) {
    const tags = rule.tags.length > 0 ? ` (${rule.tags.split(",").filter(Boolean).map((tag) => `#${tag}`).join(" ")})` : "";
    lines.push(`- ${rule.text}${tags}`);
  }
  lines.push("", "Re-generate with: pman rules export");
  return lines.join("\n");
}

function rulesPathFor(repoRoot: string, target: SkillTarget): string {
  if (target === "claude") return join(repoRoot, "CLAUDE.md");
  if (target === "copilot") return join(repoRoot, ".github", "copilot-instructions.md");
  if (target === "generic") return join(repoRoot, ".pman", "rules.md");
  return join(repoRoot, "AGENTS.md");
}

/**
 * Render the project rules into agent instruction files. Deterministic and
 * idempotent: shared files get a pman-rules marked section; generic writes
 * a standalone file.
 */
export function runRulesExport(opts: RulesExportOptions): RulesExportResult {
  const target = opts.target ?? "claude";
  if (!(SKILL_TARGETS as readonly string[]).includes(target)) {
    throw new RuleError(`Unknown rules target: ${target} (expected: ${SKILL_TARGETS.join(", ")})`);
  }
  const db = openDb();
  const ctx = resolveContext(db, opts.root);
  if (!ctx.repo) {
    throw new RuleError("pman rules export must run inside a registered repo (or pass --root).");
  }
  const rules = listRulesByProject(db, ctx.repo.project_id);
  const doc = renderRulesDoc(rules, ctx.repo.project_name);
  const path = rulesPathFor(ctx.repo.path, target);
  if (opts.print) {
    return { target, path, wrote: false, updated: false, count: rules.length, doc };
  }
  let updated: boolean;
  if (target !== "generic") {
    updated = upsertMarkedSection(path, doc, "<!-- pman:rules:begin -->", "<!-- pman:rules:end -->");
  } else {
    updated = existsSync(path);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${doc}\n`);
  }
  return { target, path, wrote: true, updated, count: rules.length, doc };
}
