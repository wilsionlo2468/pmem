import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** Convention location of spec files inside a repo: one level of Markdown. */
export const SPEC_DIR = "docs/specs";

export const SOURCE_KINDS = ["user", "incident", "compliance", "nfr"] as const;
export const PRIORITIES = ["P0", "P1", "P2"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const STATUSES = ["accepted", "implemented", "verified", "dropped"] as const;
export type RequirementStatus = (typeof STATUSES)[number];

const FIELD_KEYS = ["source", "priority", "status", "acceptance", "owner", "test", "ci", "report", "manual"] as const;
type FieldKey = (typeof FIELD_KEYS)[number];
const CANONICAL_KEY: Record<FieldKey, string> = {
  source: "Source",
  priority: "Priority",
  status: "Status",
  acceptance: "Acceptance",
  owner: "Owner",
  test: "Test",
  ci: "CI",
  report: "Report",
  manual: "Manual",
};
const SINGLE_KEYS: ReadonlySet<string> = new Set(["source", "priority", "status", "owner", "manual"]);
const VERIFIABLE_KEYS: readonly EvidenceKey[] = ["test", "ci", "report"];
const REQUIRED_KEYS: readonly FieldKey[] = ["source", "priority", "status", "acceptance"];

export type EvidenceKey = "test" | "ci" | "report" | "manual";

export interface Evidence {
  key: EvidenceKey;
  /** Value as written; `CI` may carry a `#job-id` suffix. */
  path: string;
  line: number;
}

export interface Requirement {
  id: string;
  title: string;
  /** Repo the spec file belongs to; "" when unscoped. */
  repo: string;
  /** Spec file path as given: repo-relative, forward slashes. */
  file: string;
  /** Heading line, 1-based. */
  line: number;
  /** Lines from after the heading to the next heading. */
  body: string;
  source?: string;
  sourceKind?: string;
  priority?: Priority;
  status?: RequirementStatus;
  owner?: string;
  acceptance: string[];
  evidence: Evidence[];
}

export interface ContractError {
  repo: string;
  file: string;
  line: number;
  /** Requirement ID when the error belongs to one. */
  requirement?: string;
  message: string;
}

export interface SpecFileInput {
  repo?: string;
  file: string;
  text: string;
}

export interface ParsedSpecs {
  requirements: Requirement[];
  errors: ContractError[];
}

/** Copy-paste template for one requirement. */
export const REQUIREMENT_TEMPLATE = [
  "### R-001 <title>",
  "- Source: <user | incident | compliance | nfr> [<detail>]",
  "- Priority: <P0 | P1 | P2>",
  "- Status: <accepted | implemented | verified | dropped>",
  "- Owner: <name or handle>",
  "",
  "- Acceptance:",
  "  - <observable condition>",
].join("\n");

const HEADING = /^(#{1,6})\s+(.*)$/;
const ID_HEADING = /^([A-Z][A-Z0-9]{0,9})-(\d{1,6})(?:\s+(.*))?$/;
const FIELD_ITEM = /^[-*]\s+([A-Za-z]+):\s*(.*)$/;
const NESTED_ITEM = /^(?:\s{2,}|\t+)[-*]\s+(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

interface ValueEntry {
  value: string;
  line: number;
}

interface Draft {
  id: string;
  title: string;
  line: number;
  body: string;
  values: Map<string, ValueEntry[]>;
  acceptance: string[];
  acceptanceLine?: number;
  inlineAcceptance?: ValueEntry;
  keyLike: { line: number; text: string }[];
}

function isOutsideRepo(path: string): boolean {
  return path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path) || path.split(/[\\/]/).includes("..");
}

/** One pass over a file: every requirement heading with its raw body, unvalidated. */
function scanFile(input: SpecFileInput): Draft[] {
  const drafts: Draft[] = [];
  const lines = input.text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let current: Draft | undefined;
  let bodyLines: string[] = [];
  let fence: string | null = null;
  let accepting = false;
  const close = () => {
    if (current) {
      current.body = bodyLines.join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
      // an ID-like heading counts as a requirement only when its body holds a spec field
      if (current.values.size > 0 || current.acceptanceLine !== undefined || current.inlineAcceptance !== undefined) {
        drafts.push(current);
      }
    }
    current = undefined;
    bodyLines = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]!;
    const lineNumber = index + 1;
    const marker = raw.match(FENCE)?.[1];
    if (fence !== null) {
      bodyLines.push(raw);
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      accepting = false;
      bodyLines.push(raw);
      continue;
    }
    const heading = raw.match(HEADING);
    if (heading) {
      close();
      const id = heading[2]!.trim().match(ID_HEADING);
      if (id) {
        current = {
          id: `${id[1]}-${id[2]}`,
          title: (id[3] ?? "").trim(),
          line: lineNumber,
          body: "",
          values: new Map(),
          acceptance: [],
          keyLike: [],
        };
      }
      accepting = false;
      continue;
    }
    if (!current) continue;
    bodyLines.push(raw);
    if (raw.trim().length === 0) {
      accepting = false;
      continue;
    }
    const nested = raw.match(NESTED_ITEM);
    if (nested) {
      if (accepting) current.acceptance.push(nested[1]!.trim());
      continue;
    }
    accepting = false;
    const field = raw.match(FIELD_ITEM);
    if (!field) continue;
    const key = field[1]!.toLowerCase();
    const value = field[2]!.trim();
    if (!(FIELD_KEYS as readonly string[]).includes(key)) {
      current.keyLike.push({ line: lineNumber, text: raw.trim() });
      continue;
    }
    if (key === "acceptance") {
      current.acceptanceLine = lineNumber;
      if (value.length > 0) current.inlineAcceptance = { value, line: lineNumber };
      accepting = true;
      continue;
    }
    const entries = current.values.get(key) ?? [];
    entries.push({ value, line: lineNumber });
    current.values.set(key, entries);
  }
  close();
  return drafts;
}

function validateDraft(repo: string, file: string, draft: Draft, errors: ContractError[]): Requirement {
  const requirement: Requirement = {
    id: draft.id,
    title: draft.title,
    repo,
    file,
    line: draft.line,
    body: draft.body,
    acceptance: [...draft.acceptance],
    evidence: [],
  };
  const fail = (line: number, message: string) => {
    errors.push({ repo, file, line, requirement: draft.id, message: `${draft.id}: ${message}` });
  };

  const missing = REQUIRED_KEYS.filter((key) => !draft.values.has(key) && !(key === "acceptance" && draft.acceptanceLine !== undefined));
  if (missing.length > 0) {
    let message = `missing required field ${missing.map((key) => CANONICAL_KEY[key]).join(", ")}`;
    if (draft.keyLike.length > 0) {
      const hints = draft.keyLike.slice(0, 3).map((item) => `line ${item.line}: "${item.text}"`);
      message += ` (unrecognized key-like bullet${draft.keyLike.length > 1 ? "s" : ""} ${hints.join("; ")})`;
    }
    fail(draft.line, message);
  }
  for (const [key, entries] of draft.values) {
    if (SINGLE_KEYS.has(key) && entries.length > 1) fail(entries[1]!.line, `${CANONICAL_KEY[key as FieldKey]} appears more than once`);
  }

  const source = draft.values.get("source")?.[0];
  if (source) {
    requirement.source = source.value;
    requirement.sourceKind = source.value.split(/\s+/)[0] ?? "";
    if (!(SOURCE_KINDS as readonly string[]).includes(requirement.sourceKind)) {
      fail(source.line, `bad Source "${source.value}" (expected one of: ${SOURCE_KINDS.join(", ")})`);
    }
  }
  const priority = draft.values.get("priority")?.[0];
  if (priority) {
    if ((PRIORITIES as readonly string[]).includes(priority.value)) requirement.priority = priority.value as Priority;
    else fail(priority.line, `bad Priority "${priority.value}" (expected one of: ${PRIORITIES.join(", ")})`);
  }
  const status = draft.values.get("status")?.[0];
  if (status) {
    if ((STATUSES as readonly string[]).includes(status.value)) requirement.status = status.value as RequirementStatus;
    else fail(status.line, `bad Status "${status.value}" (expected one of: ${STATUSES.join(", ")})`);
  }
  const owner = draft.values.get("owner")?.[0];
  if (owner) requirement.owner = owner.value;

  if (draft.inlineAcceptance) {
    fail(draft.inlineAcceptance.line, `Acceptance takes nested list items, not "${draft.inlineAcceptance.value}"`);
  } else if (draft.acceptanceLine !== undefined && draft.acceptance.length === 0) {
    fail(draft.acceptanceLine, "empty Acceptance (needs at least one nested list item)");
  }

  for (const key of VERIFIABLE_KEYS) {
    for (const entry of draft.values.get(key) ?? []) {
      const path = key === "ci" ? (entry.value.split("#")[0] ?? "") : entry.value;
      if (path.length === 0) {
        fail(entry.line, `empty ${CANONICAL_KEY[key]} path`);
        continue;
      }
      if (isOutsideRepo(path)) {
        fail(entry.line, `evidence path outside the repo: ${entry.value}`);
        continue;
      }
      requirement.evidence.push({ key, path: entry.value, line: entry.line });
    }
  }
  for (const entry of draft.values.get("manual") ?? []) {
    requirement.evidence.push({ key: "manual", path: entry.value, line: entry.line });
  }
  return requirement;
}

function splitId(id: string): [string, number] {
  const cut = id.lastIndexOf("-");
  return [id.slice(0, cut), Number.parseInt(id.slice(cut + 1), 10)];
}

/** IDs order by prefix, then numerically: R-2 before R-10. */
export function compareIds(a: string, b: string): number {
  const [prefixA, numberA] = splitId(a);
  const [prefixB, numberB] = splitId(b);
  return prefixA.localeCompare(prefixB) || numberA - numberB;
}

const PRIORITY_RANK: Record<Priority, number> = { P0: 0, P1: 1, P2: 2 };

/** P0 first, then by ID; unparsed priorities sort last. */
export function compareRequirements(a: Requirement, b: Requirement): number {
  const rankA = a.priority ? PRIORITY_RANK[a.priority] : 3;
  const rankB = b.priority ? PRIORITY_RANK[b.priority] : 3;
  return rankA - rankB || compareIds(a.id, b.id) || a.repo.localeCompare(b.repo) || a.file.localeCompare(b.file) || a.line - b.line;
}

/** Parse and validate spec files; IDs must be unique across the whole set. */
export function parseSpecs(inputs: SpecFileInput[]): ParsedSpecs {
  const requirements: Requirement[] = [];
  const errors: ContractError[] = [];
  const byId = new Map<string, Requirement>();
  for (const input of inputs) {
    const repo = input.repo ?? "";
    for (const draft of scanFile(input)) {
      const requirement = validateDraft(repo, input.file, draft, errors);
      const first = byId.get(requirement.id);
      if (first) {
        errors.push({
          repo,
          file: input.file,
          line: requirement.line,
          requirement: requirement.id,
          message: `${requirement.id}: duplicate ID (first defined at ${first.file}:${first.line})`,
        });
        continue;
      }
      byId.set(requirement.id, requirement);
      requirements.push(requirement);
    }
  }
  requirements.sort(compareRequirements);
  return { requirements, errors };
}

/**
 * Spec files of a repo: the explicit paths when given, else every Markdown
 * file directly under the spec directory. An unreadable explicit path
 * becomes a contract error instead of failing the whole read.
 */
export function collectSpecFiles(root: string, explicit?: string[]): { inputs: SpecFileInput[]; errors: ContractError[] } {
  const inputs: SpecFileInput[] = [];
  const errors: ContractError[] = [];
  const add = (file: string) => {
    const abs = resolve(root, file);
    try {
      if (!statSync(abs).isFile()) throw new Error("not a file");
      inputs.push({ file, text: readFileSync(abs, "utf8") });
    } catch {
      errors.push({ repo: "", file, line: 0, message: "cannot read spec file" });
    }
  };
  if (explicit !== undefined && explicit.length > 0) {
    const seen = new Set<string>();
    for (const raw of explicit) {
      const file = raw.split("\\").join("/");
      if (seen.has(file)) continue;
      seen.add(file);
      add(file);
    }
    return { inputs, errors };
  }
  const dir = join(root, SPEC_DIR);
  if (!existsSync(dir)) return { inputs, errors };
  for (const name of readdirSync(dir).filter((entry) => entry.toLowerCase().endsWith(".md")).sort()) {
    const abs = join(dir, name);
    try {
      if (statSync(abs).isFile()) add(`${SPEC_DIR}/${name}`);
    } catch {
      // a broken entry in the spec directory is not a spec file
    }
  }
  return { inputs, errors };
}

export function formatContractError(error: ContractError): string {
  return `${error.file}:${error.line}: ${error.message}`;
}
