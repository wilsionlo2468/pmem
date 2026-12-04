import type { ScanResult, ScanItem } from "./scan.js";
import type { Delta } from "./baseline.js";

/** Version of every JSON report produced with --json. Bump on breaking shape changes. */
export const OUTPUT_SCHEMA_VERSION = 1 as const;

export interface ScanJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "scan";
  items: ScanItem[];
  summary: { filesScanned: number; itemCount: number };
}

export interface CheckJsonReport {
  schemaVersion: typeof OUTPUT_SCHEMA_VERSION;
  command: "check";
  passed: boolean;
  added: ScanItem[];
  resolvedCount: number;
  baselineItemCount: number;
  currentItemCount: number;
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

export function formatScanItemLine(item: ScanItem): string {
  return `${item.file}:${item.line}:${item.column}  ${item.tag}  ${item.text}`;
}

export function formatScanText(result: ScanResult): string {
  const lines = result.items.map(formatScanItemLine);
  lines.push(`${result.items.length} item(s) in ${result.filesScanned} file(s) scanned`);
  return lines.join("\n");
}

export function formatCheckText(delta: Delta, baselineItemCount: number, currentItemCount: number): string {
  const lines: string[] = [];
  if (delta.added.length > 0) {
    lines.push(`${delta.added.length} new item(s) beyond baseline:`);
    for (const item of delta.added) {
      lines.push(`  ${formatScanItemLine(item)}`);
    }
  } else {
    lines.push("No new items beyond baseline.");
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

export function buildScanReport(result: ScanResult): ScanJsonReport {
  return {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    command: "scan",
    items: result.items,
    summary: { filesScanned: result.filesScanned, itemCount: result.items.length },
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
