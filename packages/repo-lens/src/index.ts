export { scanContracts } from "./scan.js";
export type { ScanOptions } from "./scan.js";

export {
  claimId,
  CONTRACT_KINDS,
} from "./extract/types.js";
export type {
  ContractKind,
  Claim,
  Evidence,
  DriftItem,
  Truth,
  ScanResult,
} from "./extract/types.js";

export { walkTextFiles, ENV_EXAMPLE_BASENAMES, BINARY_EXTENSIONS, DEFAULT_IGNORED_DIRS } from "./walk.js";
export type { WalkOptions, WalkedFile } from "./walk.js";

export {
  loadBaseline,
  writeBaseline,
  baselineFromItems,
  computeDelta,
  BaselineError,
  BASELINE_SCHEMA_VERSION,
  DEFAULT_BASELINE_FILENAME,
} from "./baseline.js";
export type { BaselineItem, BaselineDocument, Delta } from "./baseline.js";

export { EXIT_CODES } from "./exit-codes.js";
export type { ExitCode } from "./exit-codes.js";

export { OUTPUT_SCHEMA_VERSION, formatReportText, formatCheckText } from "./report.js";
export type { CheckJsonReport, ReportJsonReport, UpdateBaselineJsonReport } from "./report.js";
