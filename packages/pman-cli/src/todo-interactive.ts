import { selectList } from "./interactive.js";
import { runTodoList, runTodoMove, runTodoRemove, type TaskWithProject } from "./todos.js";
import { TASK_STATUSES } from "./db.js";

const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";
const CLEAR = "\x1b[2J\x1b[H";

export interface BoardOptions {
  project?: string;
  all?: boolean;
  root?: string;
}

function renderTask(task: TaskWithProject): string {
  let row = `[${task.status}] #${task.id} ${task.title}`;
  if (task.priority !== "normal") row += ` [${task.priority}]`;
  if (task.assignee.length > 0) row += ` @${task.assignee}`;
  if (task.links.length > 0) row += ` (links: ${task.links})`;
  return task.priority === "high" ? `${YELLOW}${row}${RESET}` : row;
}

async function pickColumn(current: TaskWithProject): Promise<string | undefined> {
  const columns: string[] = TASK_STATUSES.filter((status) => status !== current.status);
  const picked = await selectList({
    title: `Move #${current.id} "${current.title}" to:`,
    items: columns,
    renderItem: (status: string) => status,
    filterable: false,
    hint: "↑/↓ column - Enter move - Esc cancel",
  });
  return picked;
}

async function confirmDelete(task: TaskWithProject): Promise<boolean> {
  const picked = await selectList({
    title: `Delete #${task.id} "${task.title}"?`,
    items: ["No, keep it", "Yes, delete it"],
    renderItem: (item) => item,
    filterable: false,
  });
  return picked === "Yes, delete it";
}

async function showDetails(task: TaskWithProject): Promise<void> {
  const lines = [
    CLEAR,
    `${CYAN}Task #${task.id}${RESET} - ${task.title}`,
    `status: ${task.status} | priority: ${task.priority}`,
    task.assignee.length > 0 ? `assignee: ${task.assignee}` : "",
    task.links.length > 0 ? `links: ${task.links}` : "",
    `project: ${task.project_name} | created: ${task.created_at.slice(0, 10)} | updated: ${task.updated_at.slice(0, 10)}`,
  ].filter(Boolean);
  process.stdout.write(lines.join("\n"));
  await selectList({ title: "", items: ["Back to board"], renderItem: (item) => item, filterable: false });
}

/**
 * Backlog.md-style interactive board: pick a task with arrows, choose an
 * action, board repaints. Loops until Esc. TTY only.
 */
export async function interactiveBoard(opts: BoardOptions): Promise<void> {
  for (;;) {
    const list = runTodoList({ ...opts, status: "all" });
    if (list.tasks.length === 0) {
      process.stdout.write(`No tasks${list.projectName === null ? "" : ` for project ${list.projectName}`}. Create one: pman todo add <title>\n`);
      return;
    }
    const scopeLabel = list.projectName === null ? "all projects" : `project ${list.projectName}`;
    const selected = await selectList({
      title: `Board - ${scopeLabel} (${list.tasks.length} task(s))`,
      items: list.tasks,
      renderItem: renderTask,
      hint: "↑/↓ move - type to filter - Enter actions - Esc quit",
    });
    if (selected === undefined) return;

    const action = await selectList({
      title: `#${selected.id} ${selected.title}`,
      items: ["Move to another column", "Mark done", "View details", "Delete", "Back to board"],
      renderItem: (item) => item,
      filterable: false,
    });
    if (action === undefined || action === "Back to board") continue;
    if (action === "Move to another column") {
      const column = await pickColumn(selected);
      if (column !== undefined) {
        runTodoMove({ id: selected.id, status: column });
        process.stdout.write(`Moved #${selected.id} to ${column}\n`);
      }
    } else if (action === "Mark done") {
      runTodoMove({ id: selected.id, status: "done" });
      process.stdout.write(`Done: #${selected.id} ${selected.title}\n`);
    } else if (action === "View details") {
      await showDetails(selected);
    } else if (action === "Delete") {
      if (await confirmDelete(selected)) {
        runTodoRemove({ id: selected.id });
        process.stdout.write(`Deleted #${selected.id}\n`);
      }
    }
    process.stdout.write(`${DIM}press Enter for the board...${RESET}`);
    await selectList({ title: "", items: ["Board"], renderItem: (item) => item, filterable: false });
  }
}
