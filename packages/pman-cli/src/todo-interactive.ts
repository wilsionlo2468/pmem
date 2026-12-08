import { selectList, readKey, pressAnyKey } from "./interactive.js";
import { input } from "./prompt.js";
import { runTodoAdd, runTodoList, runTodoMove, runTodoRemove, type TaskWithProject } from "./todos.js";
import { TodoError } from "./todos.js";
import { TASK_STATUSES, type TaskStatus } from "./db.js";

const CLEAR = "\x1b[2J\x1b[H";
const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const INVERSE = "\x1b[7m";
const RESET = "\x1b[0m";

const COLUMN_COLORS: Record<TaskStatus, string> = {
  backlog: DIM,
  todo: CYAN,
  doing: YELLOW,
  done: GREEN,
};

export interface BoardOptions {
  project?: string;
  all?: boolean;
  root?: string;
}

function truncate(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, Math.max(width - 1, 1))}…` : text;
}

function plainLine(task: TaskWithProject): string {
  let line = `#${task.id} ${task.title}`;
  if (task.priority !== "normal") line += ` [${task.priority}]`;
  if (task.assignee.length > 0) line += ` @${task.assignee}`;
  return line;
}

function styledLine(task: TaskWithProject): string {
  const line = plainLine(task);
  if (task.priority === "high") return `${YELLOW}${line}${RESET}`;
  if (task.priority === "low") return `${DIM}${line}${RESET}`;
  return line;
}

function matches(task: TaskWithProject, query: string): boolean {
  const q = query.toLowerCase();
  return task.title.toLowerCase().includes(q) || task.assignee.toLowerCase().includes(q) || String(task.id).includes(q);
}

/**
 * Backlog.md-style interactive kanban: four live columns, left/right to
 * switch column, up/down to pick a task, / to filter, Enter for actions.
 * Loops until q/Esc. TTY only; repaints after every action.
 */
export async function interactiveBoard(opts: BoardOptions): Promise<void> {
  let query = "";
  let filterMode = false;
  let col = 1;
  let row = 0;
  let statusLine = "";
  let projectName: string | null = null;
  let total = 0;

  const first = runTodoList({ ...opts, status: "all" });
  if (first.tasks.length === 0) {
    process.stdout.write(
      `No tasks${first.projectName === null ? "" : ` for project ${first.projectName}`}. Create one: pman todo add <title>\n`,
    );
    return;
  }

  for (;;) {
    const list = runTodoList({ ...opts, status: "all" });
    projectName = list.projectName;
    total = list.tasks.length;
    const columns: TaskWithProject[][] = TASK_STATUSES.map((status) =>
      list.tasks.filter((task) => task.status === status && (query.length === 0 || matches(task, query))),
    );

    const termRows = process.stdout.rows ?? 30;
    const termCols = process.stdout.columns ?? 100;
    const colWidth = Math.max(14, Math.min(Math.floor((termCols - 9) / 4), 42));
    const visibleRows = Math.max(termRows - 9, 3);

    col = Math.min(Math.max(col, 0), TASK_STATUSES.length - 1);
    row = Math.min(Math.max(row, 0), Math.max(columns[col]!.length - 1, 0));

    const offsets = columns.map((tasks, columnIndex) => {
      if (columnIndex !== col) return 0;
      return Math.min(Math.max(row - visibleRows + 1, 0), Math.max(tasks.length - visibleRows, 0));
    });

    const lines: string[] = [CLEAR];
    lines.push(
      `${CYAN}Board - ${projectName === null ? "all projects" : `project ${projectName}`}${RESET}  ${DIM}${total} task(s)${query.length > 0 ? ` | filter: "${query}"` : ""}${RESET}`,
    );
    lines.push("");
    lines.push(
      TASK_STATUSES.map((status, index) => {
        const label = `${status} (${columns[index]!.length})`;
        const focused = index === col ? INVERSE : "";
        return `${focused}${COLUMN_COLORS[status]}${truncate(label, colWidth - 1).padEnd(colWidth - 1)} ${RESET}`;
      }).join(" | "),
    );
    lines.push(TASK_STATUSES.map(() => "-".repeat(colWidth)).join(" | "));

    const maxRows = Math.max(...columns.map((tasks) => tasks.length), 1);
    const shownRows = Math.min(maxRows, visibleRows);
    for (let rowIndex = 0; rowIndex < shownRows; rowIndex++) {
      const cells = TASK_STATUSES.map((status, columnIndex) => {
        const tasks = columns[columnIndex]!;
        const task = tasks[rowIndex + offsets[columnIndex]!];
        if (!task) return " ".repeat(colWidth);
        const isSelected = columnIndex === col && rowIndex + offsets[columnIndex]! === row;
        const body = truncate(plainLine(task), colWidth - 2);
        const text = styledLine(task);
        if (isSelected) return `${INVERSE}> ${truncate(plainLine(task), colWidth - 2)}${RESET}` + " ".repeat(Math.max(colWidth - 2 - body.length, 0));
        return `  ${text}` + " ".repeat(Math.max(colWidth - 2 - body.length, 0));
      });
      lines.push(cells.join(" | "));
    }

    lines.push("");
    if (filterMode) {
      lines.push(`${YELLOW}filter: ${query}${RESET}  ${DIM}(Enter apply - Esc clear)${RESET}`);
    } else {
      lines.push(
        `${DIM}←/→ col  ↑/↓ task  ${RESET}${CYAN}n${RESET}${DIM} new  ${RESET}${CYAN}d${RESET}${DIM} done  ${RESET}${CYAN}m${RESET}${DIM} move  ${RESET}${CYAN}v${RESET}${DIM} view  ${RESET}${CYAN}x${RESET}${DIM} del  ${RESET}${CYAN}/${RESET}${DIM} filter  Enter menu  q quit${RESET}`,
      );
    }
    if (statusLine.length > 0) lines.push(`${GREEN}${statusLine}${RESET}`);
    process.stdout.write(lines.join("\n"));

    const key = await readKey();
    statusLine = "";
    if (key.ctrl && key.name === "c") {
      process.stdout.write(CLEAR);
      return;
    }
    const isEnter = key.name === "enter" || key.name === "return";
    if (filterMode) {
      if (key.name === "escape") {
        query = "";
        filterMode = false;
      } else if (isEnter) {
        filterMode = false;
        row = 0;
      } else if (key.name === "backspace" || key.name === "delete") {
        query = query.slice(0, -1);
      } else if (key.str !== undefined && key.str.length === 1 && key.str >= " " && !key.ctrl) {
        query += key.str;
        row = 0;
      }
      continue;
    }
    if (isEnter) {
      const task = columns[col]![row];
      if (!task) break;
      statusLine = await runTaskAction(task);
    } else if (key.name === "left") {
      col = Math.max(col - 1, 0);
      row = 0;
    } else if (key.name === "right") {
      col = Math.min(col + 1, TASK_STATUSES.length - 1);
      row = 0;
    } else if (key.name === "up") {
      row = Math.max(row - 1, 0);
    } else if (key.name === "down") {
      row = Math.min(row + 1, Math.max(columns[col]!.length - 1, 0));
    } else if (key.name === "escape") {
      process.stdout.write(CLEAR);
      return;
    } else if (key.str === "/") {
      filterMode = true;
    } else if (key.str === "q") {
      process.stdout.write(CLEAR);
      return;
    } else if (key.str === "n") {
      // quick add: inline title prompt (leaves raw mode for line editing)
      process.stdout.write(CLEAR);
      try {
        const title = (await input("Task title: ", "")).trim();
        if (title.length === 0) {
          statusLine = "Cancelled.";
        } else {
          const created = runTodoAdd({ title, status: "todo", project: opts.project, root: opts.root });
          statusLine = `Added #${created.id} [todo] ${created.title}`;
        }
      } catch (error) {
        statusLine = error instanceof TodoError ? error.message : `Failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else if (key.str === "d") {
      const task = columns[col]![row];
      if (!task) break;
      if (task.status === "done") {
        statusLine = `#${task.id} is already done`;
      } else {
        runTodoMove({ id: task.id, status: "done" });
        statusLine = `Done: #${task.id} ${task.title}`;
      }
    } else if (key.str === "m") {
      const task = columns[col]![row];
      if (!task) break;
      statusLine = await moveTask(task);
    } else if (key.str === "v") {
      const task = columns[col]![row];
      if (!task) break;
      await showDetails(task);
    } else if (key.str === "x") {
      const task = columns[col]![row];
      if (!task) break;
      statusLine = await confirmAndDelete(task);
    }
  }
}

async function moveTask(task: TaskWithProject): Promise<string> {
  const columns: string[] = TASK_STATUSES.filter((status) => status !== task.status);
  const column = await selectList({
    title: `Move #${task.id} "${task.title}" to:`,
    items: columns,
    renderItem: (status: string) => status,
    filterable: false,
  });
  if (column === undefined) return "";
  runTodoMove({ id: task.id, status: column });
  return `Moved #${task.id} to ${column}`;
}

async function showDetails(task: TaskWithProject): Promise<void> {
  const lines = [
    `${CYAN}Task #${task.id}${RESET} - ${task.title}`,
    `status: ${task.status} | priority: ${task.priority}`,
    task.assignee.length > 0 ? `assignee: ${task.assignee}` : "",
    task.links.length > 0 ? `links: ${task.links}` : "",
    `project: ${task.project_name} | created: ${task.created_at.slice(0, 10)} | updated: ${task.updated_at.slice(0, 10)}`,
  ].filter(Boolean);
  process.stdout.write(`${CLEAR}\n${lines.join("\n")}\n`);
  await pressAnyKey("Press any key to return to the board...");
}

async function confirmAndDelete(task: TaskWithProject): Promise<string> {
  const confirmed = await selectList({
    title: `Delete #${task.id} "${task.title}"?`,
    items: ["No, keep it", "Yes, delete it"],
    renderItem: (item) => item,
    filterable: false,
  });
  if (confirmed === "Yes, delete it") {
    runTodoRemove({ id: task.id });
    return `${RED}Deleted #${task.id}${RESET}`;
  }
  return "";
}

async function runTaskAction(task: TaskWithProject): Promise<string> {
  const header = `${CYAN}#${task.id}${RESET} ${task.title}${task.assignee.length > 0 ? ` ${DIM}@${task.assignee}${RESET}` : ""}`;
  const action = await selectList({
    title: header,
    items: ["Move to another column", "Mark done", "View details", "Delete", "Back"],
    renderItem: (item) => item,
    filterable: false,
    hint: "↑/↓ action - Enter run - Esc back to board",
  });
  if (action === undefined || action === "Back") return "";
  if (action === "Move to another column") return moveTask(task);
  if (action === "Mark done") {
    runTodoMove({ id: task.id, status: "done" });
    return `Done: #${task.id} ${task.title}`;
  }
  if (action === "View details") {
    await showDetails(task);
    return "";
  }
  return confirmAndDelete(task);
}
