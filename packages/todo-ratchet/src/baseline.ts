import { readFile, writeFile } from "node:fs/promises";
import type { ScanItem } from "./scan.js";

export const BASELINE_SCHEMA_VERSION = 1;
export const DEFAULT_BASELINE_FILENAME = ".todo-baseline.json";

export interface BaselineItem {
  id: string;
  file: string;
  tag: string;
  text: string;
}

export interface BaselineDocument {
  schemaVersion: number;
  items: BaselineItem[];
}

export class BaselineError extends Error {
  constructor(
    public readonly kind: "missing" | "malformed",
    message: string,
  ) {
    super(message);
    this.name = "BaselineError";
  }
}

function compareById(a: BaselineItem, b: BaselineItem): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Load and validate a baseline document. Throws BaselineError on missing/malformed. */
export async function loadBaseline(path: string): Promise<BaselineDocument> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new BaselineError("missing", `Baseline file not found: ${path}`);
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new BaselineError("malformed", "Baseline file is not valid JSON");
  }
  if (typeof doc !== "object" || doc === null) {
    throw new BaselineError("malformed", "Baseline must be a JSON object");
  }
  const candidate = doc as { schemaVersion?: unknown; items?: unknown };
  if (candidate.schemaVersion !== BASELINE_SCHEMA_VERSION) {
    throw new BaselineError(
      "malformed",
      `Unsupported baseline schemaVersion: ${String(candidate.schemaVersion)} (expected ${BASELINE_SCHEMA_VERSION})`,
    );
  }
  if (!Array.isArray(candidate.items)) {
    throw new BaselineError("malformed", "Baseline items must be an array");
  }
  for (const item of candidate.items) {
    if (typeof item !== "object" || item === null) {
      throw new BaselineError("malformed", "Baseline items must be objects");
    }
    const entry = item as Record<string, unknown>;
    for (const field of ["id", "file", "tag", "text"] as const) {
      if (typeof entry[field] !== "string") {
        throw new BaselineError("malformed", `Baseline item field "${field}" must be a string`);
      }
    }
  }
  return { schemaVersion: candidate.schemaVersion, items: candidate.items as BaselineItem[] };
}

/** Build a canonical (id-sorted) baseline document from current items. */
export function baselineFromItems(items: readonly ScanItem[]): BaselineDocument {
  const copied: BaselineItem[] = items.map(({ id, file, tag, text }) => ({ id, file, tag, text }));
  copied.sort(compareById);
  return { schemaVersion: BASELINE_SCHEMA_VERSION, items: copied };
}

export async function writeBaseline(path: string, doc: BaselineDocument): Promise<void> {
  const items = [...doc.items].sort(compareById);
  await writeFile(path, `${JSON.stringify({ schemaVersion: doc.schemaVersion, items }, null, 2)}\n`, "utf8");
}

export interface Delta {
  /** Items present now but absent from the baseline, with full scan locations. */
  added: ScanItem[];
  /** Items present in the baseline but resolved now (context only). */
  removed: BaselineItem[];
}

/**
 * Delta between baseline and current state. The gate decision is
 * `added.length === 0` — absolute counts are context, never the verdict.
 */
export function computeDelta(baseline: BaselineDocument, current: readonly ScanItem[]): Delta {
  const baselineIds = new Set(baseline.items.map((item) => item.id));
  const currentIds = new Set(current.map((item) => item.id));
  const added = current.filter((item) => !baselineIds.has(item.id));
  const removed = baseline.items.filter((item) => !currentIds.has(item.id));
  return { added, removed };
}
