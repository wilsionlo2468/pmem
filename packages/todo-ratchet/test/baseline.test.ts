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
import { scanDirectory } from "../src/scan.js";
import type { ScanItem } from "../src/scan.js";

let root: string;
let baselinePath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "todo-ratchet-base-"));
  baselinePath = join(root, ".todo-baseline.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function scanItem(overrides: Partial<ScanItem> = {}): ScanItem {
  return {
    id: overrides.id ?? "id-1",
    file: overrides.file ?? "a.ts",
    line: overrides.line ?? 1,
    column: overrides.column ?? 1,
    tag: overrides.tag ?? "TODO",
    text: overrides.text ?? "example",
  };
}

describe("baseline", () => {
  test("write then load round-trips and canonicalizes order", async () => {
    const items = [scanItem({ id: "b" }), scanItem({ id: "a" })];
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
    await writeFile(baselinePath, JSON.stringify({ schemaVersion: 1, items: [{ id: 1, file: "a", tag: "T", text: "x" }] }));
    const error = await loadBaseline(baselinePath).catch((e: unknown) => e);
    expect((error as BaselineError).kind).toBe("malformed");
    expect((error as BaselineError).message).toContain('"id"');
  });
});

describe("computeDelta", () => {
  test("added: current items missing from baseline, keeps line/column", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: fresh\n");
    const scan = await scanDirectory({ root });
    const baselineDoc = { schemaVersion: 1, items: [] };
    const delta = computeDelta(baselineDoc, scan.items);
    expect(delta.added).toHaveLength(1);
    expect(delta.added[0]).toMatchObject({ file: "a.ts", line: 1, tag: "TODO", text: "fresh" });
    expect(delta.removed).toHaveLength(0);
  });

  test("removed: baseline items no longer present", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: kept\n");
    const scan = await scanDirectory({ root });
    const baselineDoc = {
      schemaVersion: 1,
      items: [
        { id: "gone-1", file: "old.ts", tag: "TODO", text: "resolved elsewhere" },
        { id: scan.items[0]!.id, file: scan.items[0]!.file, tag: scan.items[0]!.tag, text: scan.items[0]!.text },
      ],
    };
    const delta = computeDelta(baselineDoc, scan.items);
    expect(delta.added).toHaveLength(0);
    expect(delta.removed.map((item) => item.id)).toEqual(["gone-1"]);
  });

  test("moved code is not added and not removed (id ignores line)", async () => {
    await writeFile(join(root, "a.ts"), "\n\n// TODO: same text\n");
    const scan = await scanDirectory({ root });
    const item = scan.items[0]!;
    const baselineDoc = {
      schemaVersion: 1,
      items: [{ id: item.id, file: item.file, tag: item.tag, text: item.text }],
    };
    const delta = computeDelta(baselineDoc, scan.items);
    expect(delta.added).toHaveLength(0);
    expect(delta.removed).toHaveLength(0);
  });
});
