import { readFile, writeFile } from "node:fs/promises";
import type { DriftItem } from "./extract/types.js";

export const BASELINE_SCHEMA_VERSION = 1;
export const DEFAULT_BASELINE_FILENAME = ".repo-lens-baseline.json";

export interface BaselineItem {
  id: string;
  kind: string;
  claim: string;
  evidence: DriftItem["evidence"];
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
    for (const field of ["id", "kind", "claim"] as const) {
      if (typeof entry[field] !== "string") {
        throw new BaselineError("malformed", `Baseline item field "${field}" must be a string`);
      }
    }
    if (!Array.isArray(entry.evidence)) {
      throw new BaselineError("malformed", 'Baseline item field "evidence" must be an array');
    }
  }
  return { schemaVersion: candidate.schemaVersion, items: candidate.items as BaselineItem[] };
}

/** Build a canonical (id-sorted) baseline document from current drift items. */
export function baselineFromItems(items: readonly DriftItem[]): BaselineDocument {
  const copied: BaselineItem[] = items.map(({ id, kind, claim, evidence }) => ({
    id,
    kind,
    claim,
    evidence,
  }));
  copied.sort(compareById);
  return { schemaVersion: BASELINE_SCHEMA_VERSION, items: copied };
}

export async function writeBaseline(path: string, doc: BaselineDocument): Promise<void> {
  const items = [...doc.items].sort(compareById);
  await writeFile(path, `${JSON.stringify({ schemaVersion: doc.schemaVersion, items }, null, 2)}\n`, "utf8");
}

export interface Delta {
  /** Drift present now but absent from the baseline (the gate's decision input). */
  added: DriftItem[];
  /** Baseline items no longer drifting (context only). */
  removed: BaselineItem[];
}

/**
 * Delta between baseline and current drift. The gate decision is
 * `added.length === 0` — absolute counts are context, never the verdict.
 */
export function computeDelta(baseline: BaselineDocument, current: readonly DriftItem[]): Delta {
  const baselineIds = new Set(baseline.items.map((item) => item.id));
  const currentIds = new Set(current.map((item) => item.id));
  const added = current.filter((item) => !baselineIds.has(item.id));
  const removed = baseline.items.filter((item) => !currentIds.has(item.id));
  return { added, removed };
}
