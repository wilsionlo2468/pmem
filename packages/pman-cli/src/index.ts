export { openDb, homeDir, normalizePathKey, DB_FILENAME, SCHEMA_VERSION, DbVersionError } from "./db.js";
export type { ProjectRow, RepoRow, RepoWithProject } from "./db.js";

export { inspectGit, defaultStartDate, inspectGitState, EMPTY_GIT_STATE, type GitInfo, type GitState } from "./git.js";
export { templateFor, DEFAULT_TEMPLATE, isValidDate, type ProjectTemplate } from "./template.js";
export { resolveContext, NOT_REGISTERED_HINT, type Context } from "./context.js";
export { runInit, InitError, type InitOptions, type InitOutcome } from "./init.js";
export { listAll, buildLsReport, formatLsText, OUTPUT_SCHEMA_VERSION } from "./ls.js";
export type { LsJsonReport } from "./ls.js";
export { buildStatusReport, formatStatusText, type StatusJsonReport } from "./status.js";
export { runRm, RmError, type RmOptions, type RmOutcome } from "./rm.js";
export { buildShowReport, formatShowText, type ShowJsonReport } from "./show.js";
export { runUpdate, formatUpdateText, type UpdateOptions, type UpdateEntry, type UpdateResult } from "./update.js";
export { canPrompt, confirm, input, chooseProject, PromptError } from "./prompt.js";
export type { ProjectChoice } from "./prompt.js";
export { resolveScope, ScopeError, type Scope } from "./scope.js";
export {
  runSpecAdd,
  runSpecList,
  runSpecCheck,
  runSpecRemove,
  runSpecUpdate,
  SpecError,
  formatSpecListText,
  formatSpecCheckText,
  type SpecEntry,
  type SpecStatus,
  type SpecAddEntry,
  type SpecListResult,
  type SpecCheckResult,
} from "./specs.js";
export type { SpecWithRepo } from "./db.js";
export { runStack, StackError, formatStackText, type StackReport, type RepoStack, type ManifestInfo } from "./stack.js";
export { runBrief, BriefError, formatBriefText, type BriefReport, type BriefNoteLine, type BriefSpecLine, type BriefRepoLine } from "./brief.js";
export { runSkillInstall, SkillError, SKILL_TARGETS, MARKED_TARGETS, upsertMarkedSection, type SkillTarget, type SkillInstallResult } from "./skill.js";
export { startUi, UiError, type UiOptions } from "./ui.js";
export {
  runTodoAdd,
  runTodoList,
  runTodoMove,
  runTodoRemove,
  TodoError,
  formatTodoListText,
  formatBoardText,
  type TodoListResult,
  type TodoAddOptions,
} from "./todos.js";
export { runRuleAdd, runRuleList, runRuleRemove, runRulesExport, RuleError, formatRuleListText, formatRuleLine, type RuleListResult, type RulesExportResult } from "./rules.js";
export { runSetup, SetupError, formatSetupText, type SetupResult, type SetupOptions, type SetupFileResult } from "./setup.js";
export { runInsight, InsightError, formatInsightText, STALE_DAYS, STUCK_DAYS, type InsightReport, type InsightFinding, type FindingKind } from "./insight.js";
export { buildLsReportWithStatus, formatLsTextWithStatus, collectProjectStatus, type LsLiveReport, type ProjectStatus } from "./ls.js";
export { TASK_STATUSES, TASK_PRIORITIES, type TaskStatus, type TaskPriority, type TaskRow, type TaskWithProject, type RuleRow, type RuleWithProject } from "./db.js";
export { EXIT_CODES } from "./exit-codes.js";
export type { ExitCode } from "./exit-codes.js";
