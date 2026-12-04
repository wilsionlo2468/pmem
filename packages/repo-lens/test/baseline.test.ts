import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  loadBaseline,
  writeBaseline,
  baselineFromItems,
  computeDelta,
  BaselineError,
  BASELINE_SCHEMA_VERSION,
} from "../src/baseline.js";
import type { DriftItem } from "../src/extract/types.js";

let root: string;
let baselinePath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "repo-lens-base-"));
  baselinePath = join(root, ".repo-lens-baseline.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function driftItem(overrides: Partial<DriftItem> = {}): DriftItem {
  return {
    id: overrides.id ?? "id-1",
    kind: overrides.kind ?? "env",
    claim: overrides.claim ?? "EXAMPLE_VAR",
    evidence: overrides.evidence ?? [
      { file: "README.md", line: 1, column: 1, excerpt: "EXAMPLE_VAR" },
    ],
  };
}

describe("baseline", () => {
  test("write then load round-trips and canonicalizes order", async () => {
    const items = [driftItem({ id: "b" }), driftItem({ id: "a" })];
    await writeBaseline(baselinePath, baselineFromItems(items));
    const raw = await readFile(baselinePath, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    const doc = await loadBaseline(baselinePath);
    expect(doc.schemaVersion).toBe(BASELINE_SCHEMA_VERSION);
    expect(doc.items.map((item) => item.id)).toEqual(["a", "b"]);
  });

  test("missing file throws BaselineError kind=missing", async () => {
    const error = await loadBaseline(baselinePath).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BaselineError);
    expect((error as BaselineError).kind).toBe("missing");
  });

  test("invalid JSON throws BaselineError kind=malformed", async () => {
    await writeFile(baselinePath, "{ not json");
    const error = await loadBaseline(baselinePath).catch((e: unknown) => e);
    expect((error as BaselineError).kind).toBe("malformed");
  });

  test("wrong schemaVersion throws BaselineError kind=malformed", async () => {
    await writeFile(baselinePath, JSON.stringify({ schemaVersion: 999, items: [] }));
    const error = await loadBaseline(baselinePath).catch((e: unknown) => e);
    expect((error as BaselineError).kind).toBe("malformed");
    expect((error as BaselineError).message).toContain("999");
  });

  test("item with non-string field throws BaselineError kind=malformed", async () => {
    await writeFile(baselinePath, JSON.stringify({ schemaVersion: 1, items: [{ id: 1, kind: "env", claim: "X", evidence: [] }] }));
    const error = await loadBaseline(baselinePath).catch((e: unknown) => e);
    expect((error as BaselineError).kind).toBe("malformed");
    expect((error as BaselineError).message).toContain('"id"');
  });
});

describe("computeDelta", () => {
  test("added: current drift missing from baseline", async () => {
    const current = [driftItem({ id: "new" })];
    const baselineDoc = { schemaVersion: 1, items: [] };
    const delta = computeDelta(baselineDoc, current);
    expect(delta.added.map((item) => item.id)).toEqual(["new"]);
    expect(delta.removed).toHaveLength(0);
  });

  test("removed: baseline items no longer drifting", async () => {
    const current = [driftItem({ id: "kept" })];
    const baselineDoc = {
      schemaVersion: 1,
      items: [
        { id: "gone", kind: "env", claim: "OLD", evidence: [] },
        { id: "kept", kind: "env", claim: "EXAMPLE_VAR", evidence: [] },
      ],
    };
    const delta = computeDelta(baselineDoc, current);
    expect(delta.added).toHaveLength(0);
    expect(delta.removed.map((item) => item.id)).toEqual(["gone"]);
  });
});
