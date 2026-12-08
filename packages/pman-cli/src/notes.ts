import { openDb, withBusyRetry, getRepoByPath, getProjectByName, insertProject, insertNote, getNoteById, deleteNote, NOTE_KINDS, NOTE_SOURCES, type NoteKind, type NoteSource, type NoteWithProject, type ProjectRow } from "./db.js";
import { resolve } from "node:path";

export type { NoteWithProject };

export class NoteError extends Error {}

/** Fallback project for captures made outside any registered repo. */
const INBOX_PROJECT = "inbox";

function inboxProject(db: ReturnType<typeof openDb>): ProjectRow {
  const existing = getProjectByName(db, INBOX_PROJECT);
  if (existing) return existing;
  return insertProject(db, {
    name: INBOX_PROJECT,
    description: "Quick captures made outside any registered repo",
    start_date: new Date().toISOString().slice(0, 10),
    status: "active",
  });
}

export interface NoteAddOptions {
  text: string;
  kind?: NoteKind;
  tags?: string;
  source?: NoteSource;
  project?: string;
  root?: string;
}

export function normalizeTags(raw?: string): string[] {
  if (raw === undefined) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(",")) {
    const tag = part.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

/** Record a memory note against a project (context-resolved or explicit). */
export async function runNoteAdd(opts: NoteAddOptions): Promise<NoteWithProject> {
  const db = openDb();
  const kind = (opts.kind ?? "decision") as NoteKind;
  // v0.10: event/say are soft-deprecated - existing rows stay readable,
  // but new notes accept only decision|fact
  const NOTE_ADD_KINDS = ["decision", "fact"] as const;
  if (!(NOTE_ADD_KINDS as readonly string[]).includes(kind)) {
    throw new NoteError(
      `Unknown or deprecated note kind: ${kind} (note add accepts: ${NOTE_ADD_KINDS.join(", ")}; event/say are legacy - readable and recallable, no longer accepted for new notes)`,
    );
  }
  const source = (opts.source ?? "human") as NoteSource;
  if (!(NOTE_SOURCES as readonly string[]).includes(source)) {
    throw new NoteError(`Unknown note source: ${source} (expected: ${NOTE_SOURCES.join(", ")})`);
  }
  const text = opts.text.trim();
  if (text.length === 0) {
    throw new NoteError("Note text must not be empty");
  }

  let project = opts.project === undefined ? undefined : getProjectByName(db, opts.project);
  if (project === undefined && opts.project !== undefined) {
    throw new NoteError(`Unknown project: ${opts.project}`);
  }
  let repoId: number | null = null;
  if (project === undefined) {
    const ctx = getRepoByPath(db, resolve(opts.root ?? process.cwd()));
    if (ctx) {
      project = { id: ctx.project_id, name: ctx.project_name, description: ctx.project_description, start_date: ctx.project_start_date, status: ctx.project_status, created_at: "", updated_at: "" };
      repoId = ctx.id;
    }
  }
  if (project === undefined) {
    // quick capture works anywhere: land in the inbox project
    project = inboxProject(db);
  }

  const tags = normalizeTags(opts.tags).join(",");
  const note = await withBusyRetry(() =>
    insertNote(db, {
      projectId: project.id,
      repoId,
      kind,
      text,
      tags,
      source,
    }),
  );
  const full = getNoteById(db, note.id);
  if (!full) throw new NoteError("Note vanished after insert");
  return full;
}

export interface NoteRemoveOptions {
  id: number;
}

/** Delete a note by id. Returns the removed note, or undefined when absent. */
export function runNoteRemove(opts: NoteRemoveOptions): NoteWithProject | undefined {
  const db = openDb();
  const note = getNoteById(db, opts.id);
  if (!note) return undefined;
  deleteNote(db, opts.id);
  return note;
}

/** Fetch a note with project name; undefined when absent. */
export function findNote(id: number): NoteWithProject | undefined {
  return getNoteById(openDb(), id);
}

export function formatNoteLine(note: NoteWithProject): string {
  const date = note.created_at.slice(0, 10);
  const tagPart = note.tags.length > 0
    ? ` ${note.tags.split(",").map((tag) => `#${tag}`).join(" ")}`
    : "";
  return `#${note.id}  [${note.kind}] ${date}  ${note.text}${tagPart}  (${note.project_name}, ${note.source})`;
}

export function formatNoteAdded(note: NoteWithProject): string {
  return `Note #${note.id} recorded [${note.kind}] in project ${note.project_name}`;
}
