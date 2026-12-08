import { openDb, getRepoByPath, getProjectByName, insertTask, getTaskById, listTasksByProject, listAllTasks, updateTaskStatus, deleteTask, TASK_STATUSES, TASK_PRIORITIES, type TaskStatus, type TaskPriority, type TaskWithProject } from "./db.js";
import { resolve } from "node:path";

export type { TaskWithProject };

export class TodoError extends Error {}

const PRIORITY_RANK: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 };

export interface TodoAddOptions {
  title: string;
  status?: string;
  priority?: string;
  assignee?: string;
  links?: string;
  project?: string;
  root?: string;
}

export function normalizeStatus(value: string | undefined): TaskStatus {
  const status = value ?? "todo";
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new TodoError(`Unknown task status: ${status} (expected: ${TASK_STATUSES.join(", ")})`);
  }
  return status as TaskStatus;
}

export function normalizePriority(value: string | undefined): TaskPriority {
  const priority = value ?? "normal";
  if (!(TASK_PRIORITIES as readonly string[]).includes(priority)) {
    throw new TodoError(`Unknown priority: ${priority} (expected: ${TASK_PRIORITIES.join(", ")})`);
  }
  return priority as TaskPriority;
}

/** Create a task for the context project (repo-anchored when inside a repo). */
export function runTodoAdd(opts: TodoAddOptions): TaskWithProject {
  const db = openDb();
  const title = opts.title.trim();
  if (title.length === 0) throw new TodoError("Task title must not be empty");
  const status = normalizeStatus(opts.status);
  const priority = normalizePriority(opts.priority);

  let project = opts.project === undefined ? undefined : getProjectByName(db, opts.project);
  if (project === undefined && opts.project !== undefined) {
    throw new TodoError(`Unknown project: ${opts.project}`);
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
    throw new TodoError(
      "Cannot determine project: run inside a registered repo, or pass --project <name> (create the project first with `pman init`).",
    );
  }
  const task = insertTask(db, {
    projectId: project.id,
    repoId,
    title,
    status,
    priority,
    assignee: (opts.assignee ?? "").trim(),
    links: (opts.links ?? "").trim(),
  });
  const full = getTaskById(db, task.id);
  if (!full) throw new TodoError("Task vanished after insert");
  return full;
}

export interface TodoListOptions {
  project?: string;
  all?: boolean;
  root?: string;
  status?: string;
  query?: string;
  limit?: number;
}

export interface TodoListResult {
  projectName: string | null;
  tasks: TaskWithProject[];
  status: string;
}

const STATUS_RANK: Record<TaskStatus, number> = { backlog: 0, todo: 1, doing: 2, done: 3 };

/** List tasks in scope (default: every status), priority first then oldest id. */
export function runTodoList(opts: TodoListOptions): TodoListResult {
  const db = openDb();
  let tasks: TaskWithProject[];
  let projectName: string | null;
  if (opts.all) {
    tasks = listAllTasks(db);
    projectName = null;
  } else {
    let projectId: number | undefined;
    if (opts.project !== undefined) {
      const project = getProjectByName(db, opts.project);
      if (!project) throw new TodoError(`Unknown project: ${opts.project}`);
      projectId = project.id;
      projectName = project.name;
    } else {
      const ctx = getRepoByPath(db, resolve(opts.root ?? process.cwd()));
      if (!ctx) {
        throw new TodoError("Cannot determine scope: run inside a registered repo, or pass --project <name> or --all.");
      }
      projectId = ctx.project_id;
      projectName = ctx.project_name;
    }
    tasks = listTasksByProject(db, projectId);
  }
  if (opts.query !== undefined && opts.query.length > 0) {
    const q = opts.query.toLowerCase();
    tasks = tasks.filter((task) => task.title.toLowerCase().includes(q) || task.assignee.toLowerCase().includes(q));
  }
  const statusFilter = opts.status !== undefined && opts.status !== "all" ? normalizeStatus(opts.status) : undefined;
  if (statusFilter !== undefined) {
    tasks = tasks.filter((task) => task.status === statusFilter);
    tasks = tasks.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.id - b.id);
  } else {
    tasks = tasks.sort(
      (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.id - b.id,
    );
  }
  return { projectName, tasks, status: statusFilter ?? "all" };
}

export interface TodoMoveOptions {
  id: number;
  status: string;
}

/** Move a task to another status column. */
export function runTodoMove(opts: TodoMoveOptions): TaskWithProject {
  const db = openDb();
  const status = normalizeStatus(opts.status);
  const task = getTaskById(db, opts.id);
  if (!task) throw new TodoError(`No task #${opts.id}`);
  updateTaskStatus(db, opts.id, status);
  const fresh = getTaskById(db, opts.id);
  if (!fresh) throw new TodoError(`Task #${opts.id} vanished after update`);
  return fresh;
}

export interface TodoRemoveOptions {
  id: number;
}

/** Delete a task. Returns the removed task, or undefined when absent. */
export function runTodoRemove(opts: TodoRemoveOptions): TaskWithProject | undefined {
  const db = openDb();
  const task = getTaskById(db, opts.id);
  if (!task) return undefined;
  deleteTask(db, opts.id);
  return task;
}

export function formatTaskLine(task: TaskWithProject): string {
  const parts = [`#${task.id}`, `[${task.priority}]`, task.title];
  if (task.assignee.length > 0) parts.push(`@${task.assignee}`);
  if (task.links.length > 0) parts.push(`(links: ${task.links})`);
  return `${parts.join(" ")}`;
}

export function formatTodoListText(result: TodoListResult): string {
  const scopeLabel = result.projectName === null ? "all projects" : `project ${result.projectName}`;
  if (result.tasks.length === 0) {
    return `No ${result.status} tasks for ${scopeLabel}.`;
  }
  const lines = [`Tasks [${result.status}] for ${scopeLabel}:`];
  for (const task of result.tasks) lines.push(`  [${task.status}] ${formatTaskLine(task)}`);
  lines.push(`Total: ${result.tasks.length}`);
  return lines.join("\n");
}

const BOARD_COLUMNS: readonly TaskStatus[] = ["backlog", "todo", "doing", "done"];
const COLUMN_WIDTH = 34;

/** Side-by-side text kanban; deterministic layout, titles truncated. */
export function formatBoardText(tasks: TaskWithProject[], projectName: string | null): string {
  const scopeLabel = projectName === null ? "all projects" : `project ${projectName}`;
  const byColumn = new Map<TaskStatus, TaskWithProject[]>();
  for (const status of BOARD_COLUMNS) byColumn.set(status, []);
  for (const task of tasks) byColumn.get(task.status)?.push(task);
  for (const column of byColumn.values()) {
    column.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.id - b.id);
  }

  const truncate = (text: string, width: number): string =>
    text.length > width ? `${text.slice(0, width - 1)}…` : text;

  const cell = (task: TaskWithProject): string => {
    let line = `#${task.id} ${task.title}`;
    if (task.priority !== "normal") line += ` [${task.priority}]`;
    if (task.assignee.length > 0) line += ` @${task.assignee}`;
    return truncate(line, COLUMN_WIDTH);
  };

  const headers = BOARD_COLUMNS.map((status) => `${status} (${byColumn.get(status)!.length})`);
  const columns = BOARD_COLUMNS.map((status) => {
    const cells = byColumn.get(status)!.map(cell);
    const header = headers[BOARD_COLUMNS.indexOf(status)]!;
    return { header, cells, width: Math.max(header.length, ...cells.map((c) => c.length), 10) };
  });
  const height = Math.max(...columns.map((column) => column.cells.length), 1);

  const lines: string[] = [`Board for ${scopeLabel}:`];
  lines.push(columns.map((column) => column.header.padEnd(column.width)).join(" | "));
  lines.push(columns.map((column) => "-".repeat(column.header.length)).join(" | "));
  for (let row = 0; row < height; row++) {
    lines.push(columns.map((column) => (column.cells[row] ?? "").padEnd(column.width)).join(" | "));
  }
  const total = tasks.length;
  lines.push(`Total: ${total} task(s)`);
  return lines.join("\n");
}
