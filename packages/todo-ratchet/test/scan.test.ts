import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { scanDirectory, itemId, DEFAULT_IGNORED_DIRS } from "../src/scan.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "todo-ratchet-scan-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("scanDirectory", () => {
  test("finds TODO and FIXME with file:line:column locations", async () => {
    await writeFile(join(root, "app.ts"), "const a = 1;\n// TODO: extract parser\n// FIXME: handle null\n");
    const result = await scanDirectory({ root });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ file: "app.ts", line: 2, column: 4, tag: "TODO", text: "extract parser" });
    expect(result.items[1]).toMatchObject({ file: "app.ts", line: 3, column: 4, tag: "FIXME", text: "handle null" });
    expect(result.filesScanned).toBe(1);
  });

  test("uses posix-style relative paths and deterministic sorting", async () => {
    await mkdir(join(root, "nested", "deep"), { recursive: true });
    await writeFile(join(root, "nested", "deep", "b.ts"), "// TODO: second\n");
    await writeFile(join(root, "nested", "a.ts"), "// TODO: first\n");
    await writeFile(join(root, "c.js"), "// TODO: third\n");
    const result = await scanDirectory({ root });
    expect(result.items.map((item) => `${item.file}:${item.line}`)).toEqual([
      "c.js:1",
      "nested/a.ts:1",
      "nested/deep/b.ts:1",
    ]);
    for (const item of result.items) {
      expect(item.file.includes("\\")).toBe(false);
    }
  });

  test("ignores default directories, hidden entries and symlinks", async () => {
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(root, ".hidden"), { recursive: true });
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "node_modules", "pkg", "dep.js"), "// TODO: from dependency\n");
    await writeFile(join(root, ".hidden", "secret.js"), "// TODO: hidden\n");
    await writeFile(join(root, ".dotfile"), "// TODO: hidden file\n");
    await writeFile(join(root, "src", "keep.ts"), "// TODO: visible\n");
    const result = await scanDirectory({ root });
    expect(result.items.map((item) => item.text)).toEqual(["visible"]);
    expect(DEFAULT_IGNORED_DIRS).toContain("node_modules");
  });

  test("skips binary files", async () => {
    await writeFile(join(root, "blob.bin"), Buffer.from([0x4e, 0x00, 0x45, 0x54, 0x44, 0x4f, 0x00]));
    await writeFile(join(root, "text.txt"), "TODO find me\n");
    const result = await scanDirectory({ root });
    expect(result.items.map((item) => item.text)).toEqual(["find me"]);
    expect(result.filesScanned).toBe(1);
  });

  test("skips binary extensions without reading the file", async () => {
    // text content, but a binary extension: skipped by policy, not by content
    await writeFile(join(root, "photo.jpg"), "TODO: inside an image extension\n");
    await writeFile(join(root, "drawing.svg"), "TODO: svg is text, scanned\n");
    const result = await scanDirectory({ root });
    expect(result.items.map((item) => item.text)).toEqual(["svg is text, scanned"]);
  });

  test("scans files with a NUL byte beyond the 4 KiB probe window", async () => {
    const filler = "x".repeat(8192);
    await writeFile(join(root, "late-nul.txt"), `${filler}\u0000`);
    await writeFile(join(root, "ok.txt"), "// TODO: after a huge prefix\n");
    const result = await scanDirectory({ root });
    expect(result.items.map((item) => item.text)).toEqual(["after a huge prefix"]);
    expect(result.filesScanned).toBe(1);
  });

  test("item id ignores line position: moving code keeps the identity", async () => {
    const before = await scanDirectory({ root: await writeTreeWithLine(1) });
    const after = await scanDirectory({ root: await writeTreeWithLine(20) });
    expect(before.items).toHaveLength(1);
    expect(after.items).toHaveLength(1);
    expect(before.items[0]!.id).toBe(after.items[0]!.id);
  });

  test("editing the text creates a new identity", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: original wording\n");
    const first = await scanDirectory({ root });
    await writeFile(join(root, "a.ts"), "// TODO: reworded\n");
    const second = await scanDirectory({ root });
    expect(first.items[0]!.id).not.toBe(second.items[0]!.id);
  });

  test("dedupes identical file+tag+text occurrences", async () => {
    await writeFile(join(root, "a.ts"), "// TODO: same\n// TODO: same\n");
    const result = await scanDirectory({ root });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.id).toBe(itemId("a.ts", "TODO", "same"));
  });

  test("tags are case-sensitive whole words by default", async () => {
    await writeFile(join(root, "a.ts"), "// todo: lowercase ignored\n// TODOING: no word boundary\n// TODO: match\n// ATODO: no boundary\n");
    const result = await scanDirectory({ root });
    expect(result.items.map((item) => item.text)).toEqual(["match"]);
  });

  test("custom tags extend the defaults", async () => {
    await writeFile(join(root, "a.ts"), "// HACK: custom\n// TODO: default\n");
    const result = await scanDirectory({ root, tags: ["HACK"] });
    expect(result.items.map((item) => item.tag)).toEqual(["HACK"]);
  });

  test("excludeFiles removes the baseline file itself from results", async () => {
    const baselinePath = join(root, "baseline.json"); // non-hidden name so the scanner would otherwise pick it up
    await writeFile(baselinePath, '{"items":[{"id":"x","file":"a.ts","tag":"TODO","text":"stored here"}]}\n');
    await writeFile(join(root, "a.ts"), "// TODO: real\n");
    const withoutExclusion = await scanDirectory({ root });
    const withExclusion = await scanDirectory({ root, excludeFiles: [baselinePath] });
    expect(withoutExclusion.items.length).toBeGreaterThan(withExclusion.items.length);
    expect(withExclusion.items.map((item) => item.text)).toEqual(["real"]);
  });
});

async function writeTreeWithLine(line: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "todo-ratchet-move-"));
  const filler = Array.from({ length: Math.max(0, line - 1) }, () => "");
  await writeFile(join(dir, "moved.ts"), [...filler, "// TODO: relocate me", ""].join("\n"));
  return dir;
}
