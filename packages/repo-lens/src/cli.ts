#!/usr/bin/env node
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { scanContracts } from "./scan.js";
import {
  loadBaseline,
  writeBaseline,
  baselineFromItems,
  computeDelta,
  BaselineError,
  DEFAULT_BASELINE_FILENAME,
} from "./baseline.js";
import {
  formatReportText,
  formatCheckText,
  formatUpdateBaselineText,
  buildReportReport,
  buildCheckReport,
  buildUpdateBaselineReport,
} from "./report.js";
import { EXIT_CODES, type ExitCode } from "./exit-codes.js";
import { CONTRACT_KINDS, type ContractKind } from "./extract/types.js";

class CliError extends Error {}

const COMMANDS = ["check", "report", "update-baseline"] as const;
type Command = (typeof COMMANDS)[number];

interface Options {
  command: Command;
  root: string;
  baseline?: string;
  kinds?: ContractKind[];
  json: boolean;
  ci: boolean;
  dryRun: boolean;
  help: boolean;
  version: boolean;
}

const USAGE = `repo-lens - spec-code drift gate: fail only on new broken references between docs and code.

Usage:
  repo-lens <command> [options]

Commands:
  check            Compare current drift against the baseline; fail on new items. (default)
  report           List every unresolved claim found in the tree.
  update-baseline  Write current drift to the baseline file (accept current state).

Contracts (v1):
  env     Docs claim UPPER_SNAKE_CASE env vars; truth is code reads
          (process.env, import.meta.env, Deno.env.get), .env.example keys,
          and workflow secrets/vars.
  script  Docs claim "npm|pnpm|yarn|bun run <name>" or lifecycle
          test/start/restart/stop; truth is package.json scripts.

Options:
  --baseline <path>  Baseline file path (default: .repo-lens-baseline.json, relative to --root)
  --root <dir>       Directory to scan (default: current working directory)
  --kinds <list>     Comma-separated contract kinds (default: env,script)
  --json             Machine-readable JSON on stdout (includes schemaVersion)
  --ci               Deterministic output: sorted, no color, no timestamps
  --dry-run          update-baseline only: preview without writing
  -h, --help         Show this help
  -v, --version      Show version

Exit codes:
  0  success - gate passed / command completed
  1  gate failed - new drift beyond the baseline
  2  error - bad usage, or baseline missing/malformed
  3  internal - unexpected failure

stdout carries results only; diagnostics go to stderr.
`;

function getVersion(): string {
  const require = createRequire(import.meta.url);
  const pkg = require("../package.json") as { version?: string };
  return pkg.version ?? "0.0.0";
}

function parseArgs(argv: readonly string[]): Options {
  const opts: Options = {
    command: "check",
    root: process.cwd(),
    json: false,
    ci: false,
    dryRun: false,
    help: false,
    version: false,
  };
  let sawCommand = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const valueOf = (flag: string): string => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new CliError(`Missing value for ${flag}`);
      }
      i++;
      return value;
    };
    if (arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "-v") {
      opts.version = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      if (sawCommand) throw new CliError(`Unexpected argument: ${arg}`);
      if (!(COMMANDS as readonly string[]).includes(arg)) {
        throw new CliError(`Unknown command: ${arg} (expected: ${COMMANDS.join(", ")})`);
      }
      opts.command = arg as Command;
      sawCommand = true;
      continue;
    }
    switch (arg) {
      case "--help":
        opts.help = true;
        break;
      case "--version":
        opts.version = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--ci":
        opts.ci = true;
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--root":
        opts.root = valueOf("--root");
        break;
      case "--baseline":
        opts.baseline = valueOf("--baseline");
        break;
      case "--kinds": {
        const raw = valueOf("--kinds")
          .split(",")
          .map((kind) => kind.trim())
          .filter((kind) => kind.length > 0);
        for (const kind of raw) {
          if (!(CONTRACT_KINDS as readonly string[]).includes(kind)) {
            throw new CliError(`Unknown contract kind: ${kind} (expected: ${CONTRACT_KINDS.join(", ")})`);
          }
        }
        opts.kinds = raw as ContractKind[];
        break;
      }
      default:
        throw new CliError(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function writeOut(text: string): void {
  process.stdout.write(`${text}\n`);
}

function writeErr(text: string): void {
  process.stderr.write(`${text}\n`);
}

interface Painter {
  red: (text: string) => string;
  green: (text: string) => string;
}

function painter(opts: Options): Painter {
  const enabled =
    !opts.ci && !opts.json && process.stdout.isTTY === true && !process.env.NO_COLOR && process.env.TERM !== "dumb";
  const wrap =
    (code: string) =>
    (text: string): string =>
      enabled ? `\u001b[${code}m${text}\u001b[39m` : text;
  return { red: wrap("31"), green: wrap("32") };
}

function toDisplayPath(root: string, absolutePath: string): string {
  const rel = relative(root, absolutePath);
  return rel.length > 0 ? rel.split("\\").join("/") : absolutePath.split("\\").join("/");
}

async function main(): Promise<ExitCode> {
  let opts: Options;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliError) {
      writeErr(`${error.message}\n\nRun \`repo-lens --help\` for usage.`);
      return EXIT_CODES.baselineError;
    }
    throw error;
  }
  if (opts.help) {
    writeOut(USAGE);
    return EXIT_CODES.ok;
  }
  if (opts.version) {
    writeOut(getVersion());
    return EXIT_CODES.ok;
  }

  const root = resolve(opts.root);
  const baselinePath = resolve(root, opts.baseline ?? DEFAULT_BASELINE_FILENAME);
  const colors = painter(opts);

  const scan = await scanContracts({ root, kinds: opts.kinds, excludeFiles: [baselinePath] });

  if (opts.command === "report") {
    writeOut(opts.json ? JSON.stringify(buildReportReport(scan), null, 2) : formatReportText(scan));
    return EXIT_CODES.ok;
  }

  if (opts.command === "update-baseline") {
    let addedCount = scan.drift.length;
    let resolvedCount = 0;
    try {
      const previous = await loadBaseline(baselinePath);
      const delta = computeDelta(previous, scan.drift);
      addedCount = delta.added.length;
      resolvedCount = delta.removed.length;
    } catch {
      // no readable previous baseline: everything counts as new
    }
    const written = !opts.dryRun;
    if (written) {
      await writeBaseline(baselinePath, baselineFromItems(scan.drift));
    }
    const displayPath = toDisplayPath(root, baselinePath);
    if (opts.json) {
      writeOut(
        JSON.stringify(
          buildUpdateBaselineReport(written, displayPath, scan.drift.length, addedCount, resolvedCount),
          null,
          2,
        ),
      );
    } else {
      writeOut(formatUpdateBaselineText(written, displayPath, scan.drift.length, addedCount, resolvedCount));
    }
    return EXIT_CODES.ok;
  }

  // command === "check"
  let baselineDoc;
  try {
    baselineDoc = await loadBaseline(baselinePath);
  } catch (error) {
    if (error instanceof BaselineError) {
      if (error.kind === "missing") {
        writeErr(
          `Baseline file not found: ${toDisplayPath(root, baselinePath)}. ` +
            "Run `repo-lens update-baseline` to accept the current state as the starting point.",
        );
      } else {
        writeErr(`Baseline file is malformed: ${error.message}`);
      }
      return EXIT_CODES.baselineError;
    }
    throw error;
  }
  const delta = computeDelta(baselineDoc, scan.drift);
  const passed = delta.added.length === 0;
  if (opts.json) {
    writeOut(JSON.stringify(buildCheckReport(delta, passed, baselineDoc.items.length, scan.drift.length), null, 2));
  } else {
    const text = formatCheckText(delta, baselineDoc.items.length, scan.drift.length);
    writeOut(passed ? colors.green(text) : colors.red(text));
  }
  return passed ? EXIT_CODES.ok : EXIT_CODES.newDrift;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeErr(`repo-lens: internal error: ${detail}`);
    process.exitCode = EXIT_CODES.internal;
  },
);
