import { emitKeypressEvents } from "node:readline";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLEAR = "\x1b[2J\x1b[H";
const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

/** True when both stdin and stdout are a terminal we can drive. */
export function isInteractive(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

export interface SelectOptions<T> {
  title: string;
  items: T[];
  renderItem: (item: T) => string;
  hint?: string;
  /** Type-to-filter; arrows move inside the filtered list. Default: true. */
  filterable?: boolean;
}

/**
 * Zero-dependency arrow-key list picker (raw-mode readline). Type to filter,
 * Enter to pick, Esc/Q or Ctrl+C to cancel (undefined). Resolves after the
 * terminal is restored.
 */
export function selectList<T>(opts: SelectOptions<T>): Promise<T | undefined> {
  const filterable = opts.filterable ?? true;
  return new Promise((resolve) => {
    let query = "";
    let cursor = 0;
    let done = false;

    const filtered = () => {
      const q = query.trim().toLowerCase();
      if (q.length === 0) return opts.items.map((item, index) => ({ item, index }));
      return opts.items
        .map((item, index) => ({ item, index }))
        .filter((entry) => opts.renderItem(entry.item).toLowerCase().includes(q));
    };

    const cleanup = (value: T | undefined) => {
      if (done) return;
      done = true;
      process.stdin.removeListener("keypress", onKey);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdout.write(SHOW_CURSOR);
      resolve(value);
    };

    const render = () => {
      const list = filtered();
      if (cursor >= list.length) cursor = Math.max(list.length - 1, 0);
      if (cursor < 0) cursor = 0;
      const lines: string[] = [CLEAR + HIDE_CURSOR + `${CYAN}${opts.title}${RESET}`];
      if (filterable) lines.push(`${DIM}filter: ${query.length > 0 ? query : "(type to filter)"}${RESET}`);
      lines.push("");
      list.forEach((entry, position) => {
        const row = opts.renderItem(entry.item);
        lines.push(position === cursor ? `${CYAN}> ${row}${RESET}` : `  ${row}`);
      });
      if (list.length === 0) lines.push(`${DIM}no matches${RESET}`);
      lines.push("");
      lines.push(`${DIM}${opts.hint ?? "↑/↓ move - Enter select - Esc cancel"}${RESET}`);
      process.stdout.write(lines.join("\n"));
    };

    const onKey = (str: string, key: { name?: string; ctrl?: boolean; sequence?: string } | undefined) => {
      if (key?.ctrl && key.name === "c") return cleanup(undefined);
      if (key?.name === "escape" || (!filterable && str === "q")) return cleanup(undefined);
      const list = filtered();
      if (key?.name === "up") {
        cursor = Math.max(cursor - 1, 0);
      } else if (key?.name === "down") {
        cursor = Math.min(cursor + 1, Math.max(list.length - 1, 0));
      } else if (key?.name === "return" || key?.name === "enter") {
        return cleanup(list[cursor]?.item);
      } else if (filterable && (key?.name === "backspace" || key?.name === "delete")) {
        query = query.slice(0, -1);
        cursor = 0;
      } else if (filterable && str !== undefined && str.length === 1 && str >= " " && !key?.ctrl) {
        query += str;
        cursor = 0;
      } else {
        return;
      }
      render();
    };

    emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("keypress", onKey);
    render();
  });
}

/**
 * Open startText in $EDITOR (VISUAL/EDITOR, else notepad/vi). Returns the
 * edited text; undefined when the editor failed or the text stayed empty.
 */
export function openInEditor(startText: string, suffix = ".md"): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), "pman-edit-"));
  const file = join(dir, `note${suffix}`);
  writeFileSync(file, startText);
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
  const parts = editor.split(" ");
  const result = spawnSync(parts[0]!, [...parts.slice(1), file], { stdio: "inherit" });
  if (result.error) {
    rmSync(dir, { recursive: true, force: true });
    return undefined;
  }
  const text = readFileSync(file, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return text;
}

/** Strip lines starting with "#" (editor templates) and trim. */
export function stripTemplateComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n")
    .trim();
}
