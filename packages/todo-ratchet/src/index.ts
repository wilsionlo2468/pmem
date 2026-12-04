export {
  scanDirectory,
  itemId,
  DEFAULT_TAGS,
  DEFAULT_IGNORED_DIRS,
} from "./scan.js";
export type { ScanItem, ScanResult, ScanOptions } from "./scan.js";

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

export {
  OUTPUT_SCHEMA_VERSION,
  formatScanText,
  formatCheckText,
} from "./report.js";
export type {
  ScanJsonReport,
  CheckJsonReport,
  UpdateBaselineJsonReport,
} from "./report.js";
