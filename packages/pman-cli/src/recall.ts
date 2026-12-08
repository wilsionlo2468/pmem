import { openDb, searchNotes, listNotes, type NoteFilter, type NoteKind, type NoteWithProject } from "./db.js";
import { formatNoteLine } from "./notes.js";
import { resolveContext } from "./context.js";
import { OUTPUT_SCHEMA_VERSION } from "./ls.js";

export class RecallError extends Error {}

export interface RecallOptions {
  query?: string;
  all: boolean;
  project?: string;
  kind?: NoteKind;
  tag?: string;
  since?: string;
  limit: number;
  root?: string;
}

export interface RecallScope {
  all: boolean;
  projectName: string | undefined;
}

export interface RecallResult {
  scope: RecallScope;
  query: string | undefined;
  notes: NoteWithProject[];
}

/** Turn free text into a safe FTS5 MATCH expression: quoted ANDed prefixes. */
export function buildFtsQuery(raw: string): string {
  const terms = raw
    .trim()
    .split(/\s+/)
    .map((term) => `"${term.replace(/"/g, "")}"*`)
    .filter((term) => term !== '""*');
  return terms.length > 0 ? terms.join(" AND ") : "";
}

/** CJK characters: unicode61 keeps contiguous CJK as one token, so prefix
 * matching misses substrings. Queries containing CJK go through LIKE. */
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

/**
 * Recall notes. With a query: full-text search (LIKE fallback when the FTS
 * expression fails, or when the query contains CJK where FTS prefix matching
 * cannot do substring hits). Without: the most recent notes. Scope defaults
 * to the current project context; --all widens to every project.
 */
export function runRecall(opts: RecallOptions): RecallResult {
  const db = openDb();
  let projectId: number | undefined;
  let projectName: string | undefined;
  if (!opts.all) {
    if (opts.project !== undefined) {
      const row = db.prepare("SELECT id, name FROM projects WHERE name = ?").get(opts.project) as
        | { id: number; name: string }
        | undefined;
      if (!row) throw new RecallError(`Unknown project: ${opts.project}`);
      projectId = row.id;
      projectName = row.name;
    } else {
      const ctx = resolveContext(db, opts.root);
      if (ctx.repo) {
        projectId = ctx.repo.project_id;
        projectName = ctx.repo.project_name;
      }
    }
  }

  const filter: NoteFilter = {
    projectId,
    kind: opts.kind,
    tag: opts.tag,
    since: opts.since,
    limit: opts.limit,
  };

  const query = opts.query?.trim();
  let notes: NoteWithProject[];
  if (query !== undefined && query.length > 0 && !CJK_RE.test(query)) {
    const match = buildFtsQuery(query);
    try {
      notes = searchNotes(db, match, filter);
    } catch {
      // FTS syntax edge cases: fall back to a plain substring listing
      notes = listNotes(db, { ...filter }).filter((note) =>
        query.toLowerCase().split(/\s+/).every((term) => note.text.toLowerCase().includes(term)),
      );
    }
  } else if (query !== undefined && query.length > 0) {
    // CJK (or FTS-unsafe) query: substring matching over all notes in scope
    notes = listNotes(db, { ...filter }).filter((note) =>
      query.toLowerCase().split(/\s+/).every((term) => note.text.toLowerCase().includes(term)),
    );
  } else {
    notes = listNotes(db, filter);
  }

  return {
    scope: { all: opts.all || (opts.project === undefined && projectId === undefined), projectName },
    query: query !== undefined && query.length > 0 ? query : undefined,
    notes,
  };
}

export function formatRecallText(result: RecallResult): string {
  const lines = result.notes.map(formatNoteLine);
  const scopeText = result.scope.all ? "all projects" : `project ${result.scope.projectName ?? "?"}`;
  const what = result.query !== undefined ? `matching "${result.query}"` : "(recent)";
  lines.push(`${result.notes.length} note(s) ${what} — scope: ${scopeText}`);
  return lines.join("\n");
}
