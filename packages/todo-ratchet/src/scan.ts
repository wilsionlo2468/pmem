import { readdir, readFile, open } from "node:fs/promises";
import { join, relative, sep, resolve, isAbsolute, extname } from "node:path";
import { createHash } from "node:crypto";

export const DEFAULT_TAGS: readonly string[] = ["TODO", "FIXME"];

export const DEFAULT_IGNORED_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "out",
  ".cache",
];

/**
 * File extensions skipped without being read. Documents and media formats with
 * no meaningful TODO surface. Note: .svg is intentionally absent (it is text).
 */
export const BINARY_EXTENSIONS: readonly string[] = [
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tif", ".tiff", ".icns", ".avif",
  ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".mp3", ".wav", ".flac", ".ogg", ".m4a",
  ".zip", ".tar", ".gz", ".bz2", ".7z", ".rar",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".a", ".wasm",
  ".pdf", ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".docx", ".xlsx", ".pptx", ".sqlite", ".db", ".jar", ".class",
  ".psd", ".ai", ".sketch", ".fig",
  ".parquet", ".arrow", ".h5", ".hdf5", ".npy", ".npz", ".pt", ".onnx", ".pkl",
];

export interface ScanItem {
  /** Stable identity: hash of file + tag + text (line position is NOT part of it). */
  id: string;
  /** Path relative to the scan root, always POSIX-style. */
  file: string;
  /** 1-based line number. Informational only, not part of the identity. */
  line: number;
  /** 1-based column of the tag match. */
  column: number;
  /** Matched tag, e.g. "TODO". */
  tag: string;
  /** Remaining text after the tag, trimmed. */
  text: string;
}

export interface ScanResult {
  items: ScanItem[];
  filesScanned: number;
}

export interface ScanOptions {
  /** Directory to scan (default: process.cwd()). */
  root?: string;
  /** Case-sensitive whole-word tags (default: DEFAULT_TAGS). */
  tags?: readonly string[];
  /** Directory names to skip, case-insensitive (default: DEFAULT_IGNORED_DIRS). */
  ignoredDirs?: readonly string[];
  /** File extensions to skip without reading (default: BINARY_EXTENSIONS). */
  binaryExtensions?: readonly string[];
  /** Absolute paths to exclude from scanning (e.g. the baseline file itself). */
  excludeFiles?: readonly string[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toPosix(value: string): string {
  return sep === "\\" ? value.split(sep).join("/") : value;
}

function normalizeAbsKey(value: string): string {
  const abs = isAbsolute(value) ? value : resolve(value);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

/** Stable identity for a TODO occurrence. */
export function itemId(file: string, tag: string, text: string): string {
  return createHash("sha1").update(`${file}\u0000${tag}\u0000${text}`).digest("hex");
}

async function collectFiles(dir: string, ignored: ReadonlySet<string>, files: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // unreadable directory: skip, findings must stay reproducible
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || ignored.has(entry.name.toLowerCase())) continue;
      await collectFiles(join(dir, entry.name), ignored, files);
    } else if (entry.isFile()) {
      if (entry.name.startsWith(".")) continue;
      files.push(join(dir, entry.name));
    }
  }
}

/** Cheap binary probe: NUL byte within the first 4 KiB. */
async function looksBinary(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } catch {
    return true; // unreadable: skip, findings must stay reproducible
  } finally {
    await handle.close();
  }
}

/** Scan a directory tree for tag occurrences. Deterministic: stable order, stable ids. */
export async function scanDirectory(options: ScanOptions = {}): Promise<ScanResult> {
  const root = resolve(options.root ?? process.cwd());
  const tags = (options.tags && options.tags.length > 0 ? options.tags : DEFAULT_TAGS)
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  if (tags.length === 0) {
    throw new Error("At least one tag is required");
  }
  const ignored = new Set(
    (options.ignoredDirs ?? DEFAULT_IGNORED_DIRS).map((dir) => dir.toLowerCase()),
  );
  const excluded = new Set((options.excludeFiles ?? []).map(normalizeAbsKey));
  const binaryExt = new Set(
    (options.binaryExtensions ?? BINARY_EXTENSIONS).map((ext) =>
      ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`,
    ),
  );

  const absoluteFiles: string[] = [];
  await collectFiles(root, ignored, absoluteFiles);
  absoluteFiles.sort();

  const tagPattern = new RegExp(`\\b(${tags.map(escapeRegex).join("|")})\\b`, "g");
  const items: ScanItem[] = [];
  const seenIds = new Set<string>();
  let filesScanned = 0;

  for (const abs of absoluteFiles) {
    if (excluded.has(normalizeAbsKey(abs))) continue;
    if (binaryExt.has(extname(abs).toLowerCase())) continue;
    if (await looksBinary(abs)) continue;
    const content = await readFile(abs, "utf8");
    if (content.includes("\u0000")) continue; // NUL beyond the 4 KiB probe
    filesScanned++;
    const rel = toPosix(relative(root, abs));
    const lines = content.split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      tagPattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = tagPattern.exec(line)) !== null) {
        const tag = match[1]!;
        const text = line.slice(match.index + match[0].length).replace(/^[\s:]+/, "").trim();
        const id = itemId(rel, tag, text);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        items.push({ id, file: rel, line: i + 1, column: match.index + 1, tag, text });
      }
    }
  }

  items.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line || a.column - b.column);
  return { items, filesScanned };
}
