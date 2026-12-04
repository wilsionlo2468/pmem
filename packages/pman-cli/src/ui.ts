import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { openDb, getProjectByName, listNotes, NOTE_KINDS, type NoteKind, type NoteWithProject } from "./db.js";
import { listAll, buildLsReport } from "./ls.js";
import { runBrief } from "./brief.js";

export class UiError extends Error {}

const DEFAULT_PORT = 7800;

export interface UiOptions {
  port?: number;
  open?: boolean;
  root?: string;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body, null, 2));
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}

function toNoteJson(note: NoteWithProject): Record<string, unknown> {
  return {
    id: note.id,
    kind: note.kind,
    text: note.text,
    tags: note.tags.split(",").filter((tag) => tag.length > 0),
    source: note.source,
    createdAt: note.created_at,
    project: note.project_name,
  };
}

/** GET-only API: mirrors CLI reports, schemaVersion 1. */
function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, db: DatabaseSync): boolean {
  if (req.method !== "GET") {
    sendJson(res, 405, { error: "pman ui is read-only" });
    return true;
  }
  const project = url.searchParams.get("project");
  if (url.pathname === "/api/projects") {
    const { reposByProject } = listAll(db);
    const repoCounts = new Map<number, number>();
    for (const [id, repos] of reposByProject) repoCounts.set(id, repos.length);
    sendJson(res, 200, buildLsReport(db, repoCounts, undefined));
    return true;
  }
  if (url.pathname === "/api/brief") {
    if (!project) {
      sendJson(res, 400, { error: "Missing ?project=<name>" });
      return true;
    }
    if (!getProjectByName(db, project)) {
      sendJson(res, 404, { error: `Unknown project: ${project}` });
      return true;
    }
    sendJson(res, 200, runBrief({ project }));
    return true;
  }
  if (url.pathname === "/api/notes") {
    if (!project) {
      sendJson(res, 400, { error: "Missing ?project=<name>" });
      return true;
    }
    const row = getProjectByName(db, project);
    if (!row) {
      sendJson(res, 404, { error: `Unknown project: ${project}` });
      return true;
    }
    const kindParam = url.searchParams.get("kind");
    const tagParam = url.searchParams.get("tag") ?? undefined;
    let kind: NoteKind | undefined;
    if (kindParam) {
      if (!(NOTE_KINDS as readonly string[]).includes(kindParam)) {
        sendJson(res, 400, { error: `Unknown kind: ${kindParam} (expected: ${NOTE_KINDS.join(", ")})` });
        return true;
      }
      kind = kindParam as NoteKind;
    }
    const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "100", 10);
    const limit = Number.isNaN(limitRaw) ? 100 : Math.min(Math.max(limitRaw, 1), 200);
    const notes = listNotes(db, { projectId: row.id, kind, tag: tagParam, limit });
    sendJson(res, 200, { schemaVersion: 1, command: "ui-notes", summary: { count: notes.length }, notes: notes.map(toNoteJson) });
    return true;
  }
  return false;
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>pman - project dashboard</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; background: #f6f7f9; color: #1c2430; }
  header { display: flex; align-items: center; gap: 12px; padding: 10px 18px; background: #10151d; color: #e8edf4; }
  header h1 { font-size: 16px; margin: 0; letter-spacing: 0.04em; }
  header .meta { color: #9db0c7; font-size: 12px; }
  header button { margin-left: auto; background: #2a3646; color: #e8edf4; border: 0; border-radius: 6px; padding: 5px 12px; cursor: pointer; }
  #app { display: grid; grid-template-columns: 260px 1fr; min-height: calc(100vh - 45px); }
  aside { background: #eaeef3; border-right: 1px solid #d4dbe4; padding: 12px; }
  .proj { padding: 8px 10px; border-radius: 8px; cursor: pointer; margin-bottom: 4px; }
  .proj:hover { background: #dde4ec; }
  .proj.active { background: #10151d; color: #e8edf4; }
  .proj .name { font-weight: 600; }
  .proj .sub { font-size: 11px; color: #6b7c93; }
  .proj.active .sub { color: #9db0c7; }
  main { padding: 18px 22px; max-width: 980px; }
  h2 { font-size: 15px; margin: 22px 0 8px; text-transform: uppercase; letter-spacing: 0.06em; color: #55647a; }
  h2:first-child { margin-top: 0; }
  .badge { display: inline-block; font-size: 11px; font-weight: 600; border-radius: 10px; padding: 1px 8px; margin-right: 6px; }
  .ok { background: #dcf5e3; color: #1a6b35; }
  .changed { background: #ffe9c2; color: #8a5a00; }
  .missing { background: #fde0e0; color: #9c2020; }
  .decision { background: #dfe7ff; color: #29489c; }
  .fact { background: #e6f3ff; color: #146087; }
  .event { background: #eee8ff; color: #5b3ea8; }
  .say { background: #f1f1f4; color: #57606c; }
  .card { background: #fff; border: 1px solid #dde3eb; border-radius: 10px; padding: 10px 14px; margin-bottom: 8px; }
  .card .title { font-weight: 600; }
  .card .sub { color: #6b7c93; font-size: 12px; }
  .note { border-left: 3px solid #d4dbe4; padding: 6px 12px; margin-bottom: 8px; background: #fff; border-radius: 0 8px 8px 0; }
  .note .head { display: flex; gap: 8px; align-items: center; font-size: 12px; color: #6b7c93; }
  .filters { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; }
  .filters button { background: #fff; border: 1px solid #cfd8e2; border-radius: 14px; padding: 3px 12px; cursor: pointer; font-size: 12px; }
  .filters button.on { background: #10151d; color: #e8edf4; border-color: #10151d; }
  .chips span { display: inline-block; background: #eef2f7; border-radius: 10px; padding: 0 8px; font-size: 11px; color: #4a5a70; margin-right: 4px; }
  .empty { color: #6b7c93; font-style: italic; }
  @media (prefers-color-scheme: dark) {
    body { background: #12161d; color: #dde4ee; }
    aside { background: #171d26; border-color: #232c38; }
    .proj:hover { background: #1f2835; }
    .card, .note { background: #171d26; border-color: #232c38; }
    .ok { background: #173322; color: #7fd8a0; }
    .changed { background: #3a2c10; color: #ffc861; }
    .missing { background: #3c1515; color: #ff9d9d; }
    .decision { background: #1a2547; color: #a3baff; }
    .fact { background: #10293a; color: #8fd0f5; }
    .event { background: #241a3d; color: #c3a6ff; }
    .say { background: #21262e; color: #aab4c2; }
    .chips span { background: #212a36; color: #9db0c7; }
    .filters button { background: #171d26; border-color: #2c3744; color: #dde4ee; }
  }
</style>
</head>
<body>
<header><h1>pman</h1><span class="meta" id="meta">project dashboard</span><button onclick="boot()">Refresh</button></header>
<div id="app">
  <aside id="sidebar"><div class="empty">loading...</div></aside>
  <main id="main"></main>
</div>
<script>
'use strict';
var current = null;
var kindFilter = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function api(path) { return fetch(path).then(function (r) { return r.json(); }); }

function boot() { loadProjects(); }

function loadProjects() {
  api('/api/projects').then(function (report) {
    var el = document.getElementById('sidebar');
    el.innerHTML = report.projects.map(function (p) {
      return '<div class="proj" data-name="' + esc(p.name) + '" onclick="pick(\\'' + esc(p.name) + '\\')">' +
        '<div class="name">' + esc(p.name) + '</div>' +
        '<div class="sub">' + esc(p.status) + ' - ' + p.repos.length + ' repo(s)</div></div>';
    }).join('');
    document.getElementById('meta').textContent = report.summary.projectCount + ' project(s), ' + report.summary.repoCount + ' repo(s)';
    var keep = current && report.projects.some(function (p) { return p.name === current; });
    pick(keep ? current : (report.projects[0] ? report.projects[0].name : null));
  });
}

function pick(name) {
  current = name;
  var items = document.querySelectorAll('.proj');
  items.forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('data-name') === name);
  });
  if (!name) { document.getElementById('main').innerHTML = '<div class="empty">No projects yet. Run pman init in a repo.</div>'; return; }
  loadBrief(name);
}

function loadBrief(name) {
  api('/api/brief?project=' + encodeURIComponent(name)).then(function (b) { renderBrief(b); loadNotes(); });
}

function renderBrief(b) {
  var main = document.getElementById('main');
  var h = '<h2>' + esc(b.project.name) + '</h2>';
  h += '<div class="sub">' + esc(b.project.status) + ' | started ' + esc(b.project.startDate) +
    (b.project.description ? ' | ' + esc(b.project.description) : '') + '</div>';

  h += '<h2>Repos (' + b.repos.length + ')</h2>';
  h += b.repos.map(function (r) {
    if (r.missing) return '<div class="card"><span class="badge missing">missing</span> ' + esc(r.name) + '</div>';
    return '<div class="card"><div class="title">' + esc(r.name) + ' <span class="sub">' + esc(r.branch || '') + '</span></div>' +
      '<div class="sub">' + esc(r.url || '(no remote)') + '</div></div>';
  }).join('') || '<div class="empty">none</div>';

  h += '<h2>Specs (' + b.specs.total + ' - ' + b.specs.changed + ' changed, ' + b.specs.missing + ' missing)</h2>';
  h += b.specs.entries.map(function (s) {
    return '<div class="card"><span class="badge ' + esc(s.status) + '">' + esc(s.status) + '</span> ' + esc(s.path) +
      (s.title ? ' <span class="sub">- ' + esc(s.title) + '</span>' : '') + '</div>';
  }).join('') || '<div class="empty">none registered</div>';

  h += '<h2>Stack</h2>';
  h += '<div class="card">languages: ' + esc(b.stack.languages.join(', ') || '(none)') +
    '<br>frameworks: ' + esc(b.stack.frameworks.join(', ') || '(none)') +
    '<br>package managers: ' + esc(b.stack.packageManagers.join(', ') || '(none)') + '</div>';

  h += '<h2>Recent notes (decisions first)</h2>';
  h += '<div id="notes"></div>';
  h += '<h2>Write-back contract</h2>';
  h += b.writeBack.map(function (w) { return '<div class="card"><code>' + esc(w) + '</code></div>'; }).join('');
  main.innerHTML = h;
}

function loadNotes() {
  var url = '/api/notes?project=' + encodeURIComponent(current) + '&limit=200' +
    (kindFilter ? '&kind=' + kindFilter : '');
  api(url).then(function (report) {
    var kinds = ['decision', 'fact', 'event', 'say'];
    var filters = '<div class="filters"><button class="' + (kindFilter ? '' : 'on') + '" onclick="setKind(null)">all</button>' +
      kinds.map(function (k) {
        return '<button class="' + (kindFilter === k ? 'on' : '') + '" onclick="setKind(\\'' + k + '\\')">' + k + '</button>';
      }).join('') + '</div>';
    var notes = report.notes.map(function (n) {
      return '<div class="note"><div class="head"><span class="badge ' + esc(n.kind) + '">' + esc(n.kind) + '</span>' +
        '#' + n.id + ' - ' + esc(n.createdAt.slice(0, 10)) + ' - ' + esc(n.source) + '</div>' +
        '<div>' + esc(n.text) + '</div>' +
        (n.tags.length ? '<div class="chips">' + n.tags.map(function (t) { return '<span>#' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
        '</div>';
    }).join('');
    document.getElementById('notes').innerHTML = filters +
      (notes || '<div class="empty">no notes' + (kindFilter ? ' of this kind' : '') + '</div>');
  });
}

function setKind(k) { kindFilter = k; loadNotes(); }

boot();
</script>
</body>
</html>
`;

function openBrowser(url: string): void {
  const platform = process.platform;
  try {
    if (platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
      child.unref();
    } else if (platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    }
  } catch {
    // best effort only; the URL is printed either way
  }
}

/**
 * Start the read-only dashboard server. Resolves once listening; the open
 * server keeps the process alive until interrupted (Ctrl+C -> exit 0).
 */
export function startUi(opts: UiOptions): Promise<string> {
  const db = openDb();
  const port = opts.port ?? DEFAULT_PORT;
  const server: Server = createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: "Bad request" });
      return;
    }
    try {
      if (handleApi(req, res, url, db)) return;
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        sendHtml(res, DASHBOARD_HTML);
        return;
      }
      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        reject(new UiError(`Port ${port} is already in use (pass --port <n>).`));
      } else {
        reject(new UiError(error.message));
      }
    });
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const actual = typeof address === "object" && address ? address.port : port;
      const url = `http://127.0.0.1:${actual}`;
      if (opts.open) openBrowser(url);
      process.on("SIGINT", () => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 500).unref();
      });
      resolve(url);
    });
  });
}
