import { openDb, listRulesByProject } from "./db.js";
import { resolveContext } from "./context.js";
import { runInit, type InitOutcome } from "./init.js";
import { runSkillInstall, SKILL_TARGETS, type SkillTarget } from "./skill.js";
import { runRulesExport } from "./rules.js";

export class SetupError extends Error {}

/** Targets installed by default: the three agent surfaces pman dogfoods. */
const DEFAULT_SETUP_TARGETS: readonly SkillTarget[] = ["claude", "agents", "copilot"];

export interface SetupOptions {
  project?: string;
  yes?: boolean;
  root?: string;
  /** Limit to one agent target; default installs claude + agents + copilot. */
  target?: SkillTarget;
  skipSkill?: boolean;
  skipRules?: boolean;
}

export interface SetupFileResult {
  target: SkillTarget;
  path: string;
  updated: boolean;
}

export interface SetupResult {
  project: { name: string; created: boolean; moved: boolean; startDate: string; status: string };
  skills: SetupFileResult[];
  rules: { attempted: boolean; exported: boolean; count: number; files: SetupFileResult[] };
}

function resolveSetupTargets(target?: SkillTarget): readonly SkillTarget[] {
  if (target !== undefined) {
    if (!(SKILL_TARGETS as readonly string[]).includes(target)) {
      throw new SetupError(`Unknown agent target: ${target} (expected: ${SKILL_TARGETS.join(", ")})`);
    }
    return [target];
  }
  return DEFAULT_SETUP_TARGETS;
}

/**
 * One-shot agent-readiness: register the repo (when missing), install skill
 * docs, and export rules. Idempotent - every step updates in place.
 */
export async function runSetup(opts: SetupOptions): Promise<SetupResult> {
  const targets = resolveSetupTargets(opts.target);
  const db = openDb();
  const ctx = resolveContext(db, opts.root);
  let outcome: InitOutcome;
  if (!ctx.repo) {
    outcome = await runInit({
      root: opts.root,
      project: opts.project,
      yes: opts.yes ?? false,
      json: false,
    });
  } else {
    outcome = {
      project: {
        id: ctx.repo.project_id,
        name: ctx.repo.project_name,
        status: ctx.repo.project_status,
        start_date: ctx.repo.project_start_date,
        description: ctx.repo.project_description,
        created_at: "",
        updated_at: "",
      },
      projectCreated: false,
      repo: {
        id: ctx.repo.id,
        project_id: ctx.repo.project_id,
        name: ctx.repo.name,
        url: ctx.repo.url,
        branch: ctx.repo.branch,
        path: ctx.repo.path,
        registered_at: "",
      },
      moved: false,
      updated: false,
    };
  }

  const skills: SetupFileResult[] = [];
  if (!opts.skipSkill) {
    for (const target of targets) {
      const result = await runSkillInstall({ target, root: opts.root });
      skills.push({ target: result.target, path: result.path, updated: result.updated });
    }
  }

  const rules: SetupResult["rules"] = { attempted: !opts.skipRules, exported: false, count: 0, files: [] };
  if (!opts.skipRules) {
    const fresh = resolveContext(db, opts.root);
    if (!fresh.repo) throw new SetupError("Registration finished but the repo is still unresolvable");
    const ruleCount = listRulesByProject(db, fresh.repo.project_id).length;
    if (ruleCount > 0) {
      for (const target of targets) {
        const result = runRulesExport({ target, root: opts.root });
        rules.files.push({ target: result.target, path: result.path, updated: result.updated });
      }
      rules.exported = true;
      rules.count = ruleCount;
    }
  }

  return {
    project: {
      name: outcome.project.name,
      created: outcome.projectCreated,
      moved: outcome.moved,
      startDate: outcome.project.start_date,
      status: outcome.project.status,
    },
    skills,
    rules,
  };
}

export function formatSetupText(result: SetupResult): string {
  const lines: string[] = [];
  const state = result.project.created
    ? result.project.moved
      ? "registered (moved)"
      : "registered (new project)"
    : "already registered";
  lines.push(`Project: ${result.project.name} [${result.project.status}] - ${state}`);
  for (const skill of result.skills) {
    lines.push(`Skill: ${skill.updated ? "updated" : "wrote"} ${skill.path}`);
  }
  if (result.rules.exported) {
    for (const file of result.rules.files) {
      lines.push(`Rules: ${file.updated ? "updated" : "wrote"} ${file.path} (${result.rules.count} rule(s))`);
    }
  } else if (result.rules.attempted) {
    lines.push("Rules: none recorded yet (add with `pman rule add`, then run setup again)");
  }
  lines.push("Next: `pman brief` for the session opener.");
  return lines.join("\n");
}
