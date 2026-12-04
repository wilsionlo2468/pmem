export { openDb, homeDir, normalizePathKey, DB_FILENAME, SCHEMA_VERSION } from "./db.js";
export type { ProjectRow, RepoRow, RepoWithProject } from "./db.js";

export { inspectGit, defaultStartDate, type GitInfo } from "./git.js";
export { templateFor, DEFAULT_TEMPLATE, isValidDate, type ProjectTemplate } from "./template.js";
export { resolveContext, NOT_REGISTERED_HINT, type Context } from "./context.js";
export { runInit, InitError, type InitOptions, type InitOutcome } from "./init.js";
export { listAll, buildLsReport, formatLsText, OUTPUT_SCHEMA_VERSION } from "./ls.js";
export type { LsJsonReport } from "./ls.js";
export { buildStatusReport, formatStatusText, type StatusJsonReport } from "./status.js";
export { canPrompt, confirm, input, chooseProject, PromptError } from "./prompt.js";
export type { ProjectChoice } from "./prompt.js";
export { EXIT_CODES } from "./exit-codes.js";
export type { ExitCode } from "./exit-codes.js";
