import { readdir, readFile, open } from "node:fs/promises";
import { join, resolve, isAbsolute, extname, relative } from "node:path";

/** Environment interface files whose keys count as ground truth. */
export const ENV_EXAMPLE_BASENAMES: readonly string[] = [".env.example", ".env.sample", ".env.template"];

const ENV_EXAMPLE_BASENAME_SET = new Set(ENV_EXAMPLE_BASENAMES.map((name) => name.toLowerCase()));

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
 * File extensions skipped without being read: documents and media formats with
 * no meaningful contract surface. Note: .svg is intentionally absent (it is text).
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

export interface WalkOptions {
  root?: string;
  ignoredDirs?: readonly string[];
  binaryExtensions?: readonly string[];
  excludeFiles?: readonly string[];
}

export interface WalkedFile {
  absolutePath: string;
  /** POSIX-style path relative to the scan root. */
  file: string;
  content: string;
}

function toPosix(value: string): string {
  return value.split("\\").join("/");
}

export function normalizeAbsKey(value: string): string {
  const abs = isAbsolute(value) ? value : resolve(value);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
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
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      if (ignored.has(entry.name.toLowerCase())) continue;
      await collectFiles(join(dir, entry.name), ignored, files);
    } else if (entry.isFile()) {
      const name = entry.name.toLowerCase();
      // hidden files are skipped, but environment interface files are contract surface
      if (entry.name.startsWith(".") && !ENV_EXAMPLE_BASENAME_SET.has(name)) continue;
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

export interface FileVisitor {
  (file: WalkedFile): void;
}

/**
 * Walk the tree and invoke the visitor for every readable text file.
 * Deterministic: stable order, stable relative paths, hidden files skipped
 * (except .github which carries contract-relevant workflow files).
 */
export async function walkTextFiles(options: WalkOptions, visit: FileVisitor): Promise<number> {
  const root = resolve(options.root ?? process.cwd());
  const ignored = new Set((options.ignoredDirs ?? DEFAULT_IGNORED_DIRS).map((dir) => dir.toLowerCase()));
  const binaryExt = new Set(
    (options.binaryExtensions ?? BINARY_EXTENSIONS).map((ext) =>
      ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`,
    ),
  );
  const excluded = new Set((options.excludeFiles ?? []).map(normalizeAbsKey));

  const absoluteFiles: string[] = [];
  await collectFiles(root, ignored, absoluteFiles);
  absoluteFiles.sort();

  let filesScanned = 0;
  for (const absolutePath of absoluteFiles) {
    if (excluded.has(normalizeAbsKey(absolutePath))) continue;
    if (binaryExt.has(extname(absolutePath).toLowerCase())) continue;
    if (await looksBinary(absolutePath)) continue;
    let content: string;
    try {
      content = await readFile(absolutePath, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\u0000")) continue; // NUL beyond the 4 KiB probe
    filesScanned++;
    visit({
      absolutePath,
      file: toPosix(relative(root, absolutePath)),
      content,
    });
  }
  return filesScanned;
}
