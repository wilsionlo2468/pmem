import type { ScanResult, DriftItem, Evidence } from "./extract/types.js";
import type { Delta } from "./baseline.js";

/** Version of every JSON report produced with --json. Bump on breaking shape changes. */
export const OUTPUT_SCHEMA_VERSION = 1 as const;

export interface CheckJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "check";
  passed: boolean;
  added: DriftItem[];
  resolvedCount: number;
  baselineItemCount: number;
  currentItemCount: number;
}

export interface ReportJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "report";
  drift: DriftItem[];
  claimCount: number;
  summary: { filesScanned: number; claimCount: number; driftCount: number };
}

export interface UpdateBaselineJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "update-baseline";
  written: boolean;
  baseline: string;
  itemCount: number;
  addedCount: number;
  resolvedCount: number;
}

export function formatDriftLine(item: DriftItem): string {
  const primary = item.evidence[0];
  const location = primary ? `${primary.file}:${primary.line}:${primary.column}` : "?";
  return `[${item.kind}] ${item.claim}  <- ${location}  "${primary?.excerpt ?? ""}"`;
}

function formatEvidenceLocation(evidence: Evidence): string {
  return `${evidence.file}:${evidence.line}:${evidence.column}`;
}

export function formatReportText(result: ScanResult): string {
  const lines: string[] = [];
  for (const item of result.drift) {
    lines.push(formatDriftLine(item));
    for (const evidence of item.evidence.slice(1)) {
      lines.push(`    also ${formatEvidenceLocation(evidence)}  "${evidence.excerpt}"`);
    }
  }
  lines.push(
    `${result.drift.length} unresolved claim(s) in ${result.filesScanned} file(s) scanned (${result.claims.length} claim(s) total)`,
  );
  return lines.join("\n");
}

export function formatCheckText(delta: Delta, baselineItemCount: number, currentItemCount: number): string {
  const lines: string[] = [];
  if (delta.added.length > 0) {
    lines.push(`${delta.added.length} new drift item(s) beyond baseline:`);
    for (const item of delta.added) {
      lines.push(`  ${formatDriftLine(item)}`);
    }
  } else {
    lines.push("No new drift beyond baseline.");
  }
  if (delta.removed.length > 0) {
    lines.push(`${delta.removed.length} resolved since baseline.`);
  }
  lines.push(`(baseline: ${baselineItemCount}, current: ${currentItemCount})`);
  return lines.join("\n");
}

export function formatUpdateBaselineText(
  written: boolean,
  baselinePath: string,
  itemCount: number,
  addedCount: number,
  resolvedCount: number,
): string {
  const prefix = written ? "Baseline written" : "Dry run: would write baseline";
  return `${prefix}: ${baselinePath} (${itemCount} item(s), +${addedCount} new, -${resolvedCount} resolved)`;
}

export function buildReportReport(result: ScanResult): ReportJsonReport {
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "report",
    drift: result.drift,
    claimCount: result.claims.length,
    summary: {
      filesScanned: result.filesScanned,
      claimCount: result.claims.length,
      driftCount: result.drift.length,
    },
  };
}

export function buildCheckReport(
  delta: Delta,
  passed: boolean,
  baselineItemCount: number,
  currentItemCount: number,
): CheckJsonReport {
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "check",
    passed,
    added: delta.added,
    resolvedCount: delta.removed.length,
    baselineItemCount,
    currentItemCount,
  };
}

export function buildUpdateBaselineReport(
  written: boolean,
  baselinePath: string,
  itemCount: number,
  addedCount: number,
  resolvedCount: number,
): UpdateBaselineJsonReport {
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "update-baseline",
    written,
    baseline: baselinePath,
    itemCount,
    addedCount,
    resolvedCount,
  };
}
