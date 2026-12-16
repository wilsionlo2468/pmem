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
export { runBrief, BriefError, formatBriefText, type BriefReport, type BriefNoteLine, type BriefSpecLine, type BriefRepoLine, type BriefSpecCheck } from "./brief.js";
export {
  parseSpecs,
  collectSpecFiles,
  compareIds,
  compareRequirements,
  formatContractError,
  SPEC_DIR,
  SOURCE_KINDS,
  PRIORITIES,
  STATUSES,
  REQUIREMENT_TEMPLATE,
  type Requirement,
  type ContractError,
  type ParsedSpecs,
  type SpecFileInput,
  type Evidence,
  type EvidenceKey,
  type Priority,
  type RequirementStatus,
} from "./specfiles.js";
export {
  collectGateScope,
  evaluateGate,
  runSpecGate,
  toGateReport,
  compareFindings,
  formatSpecGateText,
  formatGateFindingLines,
  suggestFix,
  SpecGateError,
  CI_CONFIG_FILES,
  GATE_SCHEMA_VERSION,
  type GateFinding,
  type GateKind,
  type GateLevel,
  type GateReport,
  type GateScope,
  type GateScopeRepo,
  type GateEvaluation,
  type GateSummary,
} from "./specgate.js";
export { runSkillInstall, SkillError, SKILL_TARGETS, MARKED_TARGETS, upsertMarkedSection, type SkillTarget, type SkillInstallResult } from "./skill.js";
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
export { buildLsReportWithStatus, formatLsTextWithStatus, collectProjectStatus, runAttention, formatAttentionText, STALE_DAYS, STUCK_DAYS, type LsLiveReport, type ProjectStatus, type AttentionReport, type AttentionFinding, type FindingKind, type FindingLevel } from "./ls.js";
export { TASK_STATUSES, TASK_PRIORITIES, type TaskStatus, type TaskPriority, type TaskRow, type TaskWithProject, type RuleRow, type RuleWithProject } from "./db.js";
export { EXIT_CODES } from "./exit-codes.js";
export type { ExitCode } from "./exit-codes.js";
