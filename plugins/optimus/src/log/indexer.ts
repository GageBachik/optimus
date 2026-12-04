import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmdirSync, statSync, utimesSync, type Dirent } from 'node:fs';
import path from 'node:path';
import { canonical, paths } from '../lib/paths.js';
import { log } from '../lib/log.js';
import { redactSensitive } from '../lib/redaction.js';
import { type LogDb, getMeta, mungeCwd, openLogDb, projectsRoot } from './db.js';

export type FileKind = 'main' | 'subagent' | 'workflow';
export type FileRef = { abs: string; rel: string; kind: FileKind; sessionId: string; agentId: string | null; projectDir: string };
export type IndexScope = { all: true } | { here: string } | { file: string };
export type IndexResult = { status: 'ok' | 'busy'; files: number; events: number; badLines: number; rescans: number; pending: number; ms: number };

const LOCK_STALE_MS = 10 * 60_000;
/** One read is at most this much; a file is committed chunk by chunk, so a 139 MB transcript never sits in memory whole and a budget can
 *  stop between chunks with the offset saved. A line longer than the chunk (the longest on disk is 1.75 M chars) grows the buffer. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const GUARD_BYTES = 256;
export const MAX_EVENT_CHARS = 2_000_000;
/** A persisted-output file larger than this is left as its preview (src='dead'): nothing real is near it (the harness saved 66-112 KB
 *  outputs), and one read must not stall the indexer. */
const MAX_PERSISTED_BYTES = 64 * 1024 * 1024;

/** The only three transcript shapes under the projects root. `journal.jsonl` (338 files) and `<session>/work/**` (16 unrelated .jsonl with
 *  no `type` key) are not transcripts and never match. */
export function classify(root: string, abs: string): FileRef | null {
  const rel = path.relative(root, abs); if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const p = rel.split(path.sep), relKey = p.join('/'), agent = /^agent-(.+)\.jsonl$/.exec(p[p.length - 1])?.[1];
  if (p.length === 2 && p[1].endsWith('.jsonl')) return { abs, rel: relKey, kind: 'main', sessionId: p[1].slice(0, -6), agentId: null, projectDir: p[0] };
  if (p.length === 4 && p[2] === 'subagents' && agent) return { abs, rel: relKey, kind: 'subagent', sessionId: p[1], agentId: agent, projectDir: p[0] };
  if (p.length === 6 && p[2] === 'subagents' && p[3] === 'workflows' && p[4].startsWith('wf_') && agent) return { abs, rel: relKey, kind: 'workflow', sessionId: p[1], agentId: agent, projectDir: p[0] };
  return null;
}
const ls = (dir: string): Dirent[] => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
/** Every transcript under the root, or under the project directories `keep` accepts. Session directories outlive their main file (975
 *  nested files older than 30 days were found under live session directories), so agents are listed from the directories, not from the mains. */
export function discover(root = projectsRoot(), keep: (projectDir: string) => boolean = () => true): FileRef[] {
  const out: FileRef[] = []; const add = (abs: string) => { const r = classify(root, abs); if (r) out.push(r); };
  for (const proj of ls(root)) {
    if (!proj.isDirectory() || !keep(proj.name)) continue; const pd = path.join(root, proj.name);
    for (const e of ls(pd)) {
      if (e.isFile()) { if (e.name.endsWith('.jsonl')) add(path.join(pd, e.name)); continue; }
      if (!e.isDirectory()) continue; const sub = path.join(pd, e.name, 'subagents');
      for (const a of ls(sub)) {
        if (a.isFile()) { add(path.join(sub, a.name)); continue; }
        if (a.name !== 'workflows') continue;
        for (const wf of ls(path.join(sub, 'workflows'))) if (wf.isDirectory()) for (const f of ls(path.join(sub, 'workflows', wf.name))) if (f.isFile()) add(path.join(sub, 'workflows', wf.name, f.name));
      }
    }
  }
  return out;
}
/** The folder a `--here` scope means: the nearest ancestor of cwd that holds `.kb.json` (the same walk as paths.projectKey), else cwd
 *  itself. Not the git root: this machine's home directory is itself a repository, which would make every unregistered folder "here". */
export function projectRootOf(cwd: string): string {
  const start = canonical(cwd); let dir = start;
  for (let i = 0; i < 8; i++) { if (existsSync(path.join(dir, '.kb.json'))) return dir; const up = path.dirname(dir); if (up === dir) break; dir = up; }
  return start;
}
/** Project-directory names that can belong to the project at `cwd`: the munged root, cwd as given (a launcher may have used another
 *  spelling: drive-letter case, GAGEBA~1), and anything below the root (`<root>-sub-dir`). The name is lossy, so this over-includes a
 *  sibling called `<root>-x`; indexing too much is harmless, and query scopes also check the recorded cwd (src/log/query.ts). */
export function hereFilter(cwd: string): (projectDir: string) => boolean {
  const root = mungeCwd(projectRootOf(cwd)).toLowerCase(), names = new Set([root, mungeCwd(path.resolve(cwd)).toLowerCase(), mungeCwd(canonical(cwd)).toLowerCase()]);
  return (d) => { const n = d.toLowerCase(); return names.has(n) || n.startsWith(root + '-'); };
}

// ── single writer ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Indexing runs only inside `kb log index` (and the 2-second catch-up of a `kb log` query), under this mkdir lock: hooks never write the
// database. hooks.log already shows 29 `database is locked` errors on kb.sqlite, where every hook of every parallel agent may write.
const lockDir = () => path.join(paths.stateDir(), 'log-index.lock');
function acquire(): boolean {
  const dir = lockDir();
  for (let i = 0; i < 2; i++) {
    try { mkdirSync(dir); return true; } catch (e: any) { if (e?.code !== 'EEXIST') throw e; }
    try { if (Date.now() - statSync(dir).mtimeMs < LOCK_STALE_MS) return false; rmdirSync(dir); log('warn', 'log index: removed stale lock', dir); } catch { return false; }
  }
  return false;
}
/** A full backfill (956 M chars) runs for minutes: the holder restamps the lock so "older than 10 minutes" keeps meaning "its process died". */
const touchLock = () => { try { const t = new Date(); utimesSync(lockDir(), t, t); } catch {} };
const release = () => { try { rmdirSync(lockDir()); } catch {} };

// ── losslessness: what a tool_result stands for ──────────────────────────────────────────────────────────────────────────────────────
// Global, and the line break after the marker is a lookahead: every marker line of a text is a candidate, two adjacent ones included.
const MARKER_RE = /(?:^|\n)…\[\d+ lines offloaded · id ([0-9a-f]{16}) · recall\(id="\1", offset=0\) pages the full ([\d,]+) chars\]…(?=\n)/g;
const SEEN_RE = /^\[same output as earlier · id ([0-9a-f]{16}) · ([\d,]+) chars · recall\(id="\1"\) for the exact text\]$/;
const PERSISTED_RE = /^<persisted-output>\s*\nOutput too large[^\n]*?Full output saved to: ([^\r\n]+?)\r?\n/;
/** A printed transcript can hold hundreds of marker lines; each candidate may read a blob. */
const MAX_MARKERS = 64, MAX_TAIL_LINES = 400;
type Resolved = { text: string; src: 'inline' | 'blob' | 'persisted' | 'dead'; blobId: string | null };
/** The text a head/tail placeholder stands for, or null when it does not provably stand for `blob`: the stated char count is the blob's,
 *  the kept head is the blob's start, and what follows the marker begins with whole last lines of the blob (the tail buildPlaceholder
 *  kept), after the head. Anything after that tail is kept behind the blob text: Claude Code appends its own notes to a result after the
 *  hook has replaced it (`\nShell cwd was reset to …`, `\n[This command modified 1 file you've previously read: …]`,
 *  `\n\n[Showing results with pagination = limit: 200]`; 5 of 1,646 placeholders in seven days of transcripts, 2026-12-03). Requiring the
 *  blob to END with everything after the marker stored those as head and tail only, and their blobs were never counted as indexed. */
function fitBlob(blob: string, chars: number, head: string, rest: string): string | null {
  if (blob.length !== chars || !blob.startsWith(head)) return null;
  if (blob.endsWith(rest)) return blob; // the ordinary case: nothing was appended
  if (head.length === blob.length) return rest[0] === '\n' ? blob + rest : null; // an output no longer than the head: there is no tail
  let tail = 0;
  for (let pos = blob.length, n = 0; n < MAX_TAIL_LINES && pos > 0; n++) {
    pos = blob.lastIndexOf('\n', pos - 1); if (pos < head.length) break; // the tail starts after the head, never inside it
    const len = blob.length - pos - 1; if (len > rest.length) break;
    if (len > 0 && (rest.length === len || rest[len] === '\n') && rest.startsWith(blob.slice(pos + 1))) tail = len; // the longest whole-line match wins
  }
  return tail ? blob + rest.slice(tail) : null;
}
class Sources {
  private blobs = new Map<string, string>(); private listedAt = 0; private listedMtime = -1;
  constructor(private root: string) {}
  private list(): void {
    const dir = paths.blobsDir(); let mtime = -1; try { mtime = statSync(dir).mtimeMs; } catch {}
    this.listedMtime = mtime; this.listedAt = Date.now(); this.blobs = new Map();
    for (const f of ls(dir)) if (f.name.length === 64) this.blobs.set(f.name.slice(0, 16), f.name);
  }
  /** True when blobs/ may hold a file the listing does not: its mtime moved, or it was modified within two seconds before the listing
   *  (a file system with one-second timestamps cannot show a later change in the same second). */
  private stale(): boolean { try { const m = statSync(paths.blobsDir()).mtimeMs; return m !== this.listedMtime || m > this.listedAt - 2000; } catch { return false; } }
  /** One directory listing per run, not per placeholder (resolveBlobId lists blobs/ per call: 7,008 placeholders × 2,282 files), but a
   *  miss is not final: a no-budget `--all` run takes the live transcript last, minutes after its first placeholder, and every output the
   *  session offloaded in between has its blob on disk and not in the listing. Rows are immutable, so indexing those as `dead` lost
   *  their text for good (review 2026-12-03). On a miss the directory is listed again when its mtime says it changed. */
  private blobFile(id16: string): string | undefined {
    if (!this.listedAt) this.list();
    let id = this.blobs.get(id16);
    if (!id && this.stale()) { this.list(); id = this.blobs.get(id16); }
    return id;
  }
  hasBlob(id16: string): boolean { return !!this.blobFile(id16); }
  private blobText(id16: string): string | null {
    const id = this.blobFile(id16); if (!id) return null;
    try { return readFileSync(path.join(paths.blobsDir(), id), 'utf8'); } catch { return null; }
  }
  /** The saved file a `<persisted-output>` result names, when it may be read. The path comes from transcript content, which a tool
   *  output can forge: only a file under the projects root, inside a tool-results directory, is ever read into the index. */
  persistedFile(text: string): string | null {
    const po = text.startsWith('<persisted-output>') ? PERSISTED_RE.exec(text) : null; if (!po) return null;
    try {
      const file = canonical(po[1].trim()), rel = path.relative(canonical(this.root), file);
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep).includes('tool-results') && statSync(file).size <= MAX_PERSISTED_BYTES ? file : null;
    } catch { return null; }
  }
  /** An optimus placeholder is swapped for the blob's text only when it provably stands for that blob (fitBlob). A Read of docs/DESIGN.md
   *  contains the placeholder format as prose, and a session that prints a transcript contains real ones mid-output; neither may be
   *  replaced by some other output's text. A marker on its own line whose blob is gone is `dead`: the id is kept, the text is the
   *  placeholder (about 70% of the ids in transcripts on 2026-12-03).
   *  Review 2026-12-03, two orders that matter:
   *  - `<persisted-output>` first. A Bash output over Claude Code's 30,000-char limit is saved whole by the harness AND offloaded by the
   *    hook, so the transcript holds the harness wrapper around a 2 KB preview of the placeholder (25 of 1,317 marker-bearing results in
   *    four days, every one with its saved file still on disk). The marker inside the preview used to be tried first and never fitted
   *    (the tail is cut), so the row kept the preview and the 43-89 KB file was never read. Without the file the row is dead under the
   *    marker's id: the preview cannot be shown to stand for the blob.
   *  - Every marker line, not the first. A marker-shaped line inside the kept head (a sliced `log read`, a printed fixture) was taken
   *    for the placeholder's own; the real one follows the head, so with no fit the last marker whose blob is missing names the row. */
  resolve(text: string): Resolved {
    const wrapped = text.startsWith('<persisted-output>') && PERSISTED_RE.test(text);
    if (wrapped) {
      const file = this.persistedFile(text);
      if (file) { try { return { text: readFileSync(file, 'utf8'), src: 'persisted', blobId: null }; } catch {} }
    }
    const seen = wrapped ? null : SEEN_RE.exec(text);
    if (seen) {
      const blob = this.blobText(seen[1]); if (blob === null) return { text, src: 'dead', blobId: seen[1] };
      return blob.length === Number(seen[2].replace(/,/g, '')) ? { text: blob, src: 'blob', blobId: seen[1] } : { text, src: 'inline', blobId: null };
    }
    let lastId: string | null = null, missing: string | null = null, n = 0;
    MARKER_RE.lastIndex = 0;
    for (let m = MARKER_RE.exec(text); m && n < MAX_MARKERS; m = MARKER_RE.exec(text), n++) {
      lastId = m[1];
      if (wrapped) continue; // only the id is wanted
      const blob = this.blobText(m[1]); if (blob === null) { missing = m[1]; continue; }
      const fit = fitBlob(blob, Number(m[2].replace(/,/g, '')), text.slice(0, m.index), text.slice(m.index + m[0].length + 1));
      if (fit !== null) return { text: fit, src: 'blob', blobId: m[1] };
    }
    if (wrapped) return { text, src: 'dead', blobId: lastId };
    return missing ? { text, src: 'dead', blobId: missing } : { text, src: 'inline', blobId: null };
  }
}

// ── one transcript entry → rows ──────────────────────────────────────────────────────────────────────────────────────────────────────
type Row = { block: number; role: string; tool: string | null; toolUseId: string | null; model: string | null; text: string; resolve?: boolean };
/** tool_result content: a string, or an array whose text parts are joined; images, base64 documents and tool_reference parts are skipped. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p && typeof p === 'object' && (p as any).type === 'text' && typeof (p as any).text === 'string' ? (p as any).text : '')).filter(Boolean).join('\n');
}
/** One row per content block. Not read at all: `toolUseResult` (a second copy of the result, 133 MB), thinking signatures (415 MB), images. */
function rowsOf(e: any): Row[] {
  if (e.type === 'system') {
    if (e.subtype !== 'compact_boundary') return [];
    const m = e.compactMetadata ?? {};
    return [{ block: 0, role: 'boundary', tool: null, toolUseId: null, model: null, text: JSON.stringify({ trigger: m.trigger ?? null, preTokens: m.preTokens ?? null, postTokens: m.postTokens ?? null }) }];
  }
  if (e.type !== 'user' && e.type !== 'assistant') return [];
  const content = e.message?.content, model = e.type === 'assistant' && typeof e.message?.model === 'string' ? e.message.model : null, rows: Row[] = [];
  if (typeof content === 'string') return content ? [{ block: 0, role: e.isCompactSummary ? 'summary' : e.type, tool: null, toolUseId: null, model, text: content }] : [];
  if (!Array.isArray(content)) return [];
  content.forEach((b: any, i: number) => {
    if (!b || typeof b !== 'object') return;
    if (b.type === 'text' && typeof b.text === 'string' && b.text) rows.push({ block: i, role: e.isCompactSummary ? 'summary' : e.type, tool: null, toolUseId: null, model, text: b.text });
    else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking) rows.push({ block: i, role: 'thinking', tool: null, toolUseId: null, model, text: b.thinking });
    else if (b.type === 'tool_use') rows.push({ block: i, role: 'tool_use', tool: typeof b.name === 'string' ? b.name : null, toolUseId: typeof b.id === 'string' ? b.id : null, model, text: JSON.stringify(b.input ?? {}) });
    else if (b.type === 'tool_result') { const t = resultText(b.content); if (t) rows.push({ block: i, role: 'tool_result', tool: null, toolUseId: typeof b.tool_use_id === 'string' ? b.tool_use_id : null, model: null, text: t, resolve: true }); }
  });
  return rows;
}
const CAP_MARGIN = 65_536;
const capText = (t: string, full: number): string => (t.length > MAX_EVENT_CHARS ? `${t.slice(0, MAX_EVENT_CHARS)}\n…[event text cut at ${MAX_EVENT_CHARS.toLocaleString('en-US')} of ${full.toLocaleString('en-US')} chars by the optimus log]` : t);

// ── one file ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function readAt(fd: number, pos: number, len: number): Buffer {
  const buf = Buffer.allocUnsafe(len); let got = 0;
  while (got < len) { const n = readSync(fd, buf, got, len - got, pos + got); if (n <= 0) break; got += n; }
  return got === len ? buf : buf.subarray(0, got);
}
/** sha256 of the up-to-256 bytes before `offset`: a stored offset is trusted only while the bytes that led to it are unchanged. */
const guardAt = (fd: number, offset: number): string => { const from = Math.max(0, offset - GUARD_BYTES); return createHash('sha256').update(readAt(fd, from, offset - from)).digest('hex'); };
const UUID_KEY = Buffer.from('"uuid"'), TITLE_KEY = Buffer.from('"ai-title"');
type Stmts = ReturnType<typeof prepare>;
function prepare(db: LogDb) {
  return {
    getFile: db.prepare('SELECT id, offset, guard, lines FROM files WHERE path=?'),
    addFile: db.prepare('INSERT INTO files(path, kind, session_id, agent_id, project_dir) VALUES(?,?,?,?,?)'),
    setFile: db.prepare('UPDATE files SET offset=?, guard=?, lines=?, indexed_at=? WHERE id=?'),
    addEvent: db.prepare('INSERT OR IGNORE INTO events(uuid, block, file_id, line_no, session_id, agent_id, ts, role, tool, tool_use_id, model, blob_id, src, chars, text) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'),
    // A row that is already there keeps its text; only its position can move, and only earlier, within its own file. After a head rewrite
    // that shortened the file, the rescan renumbers the old rows as it passes them, so rows indexed before and after the rewrite still
    // sort in file order; a uuid written twice in one file (838 in session 12dfd2a4) stays at its first occurrence.
    moveEvent: db.prepare('UPDATE events SET line_no=? WHERE uuid=? AND block=? AND file_id=? AND line_no>?'),
    // The tool name of a result whose tool_use was indexed by an earlier run: the 2,000 lines before it in the same file, by the position index.
    toolOf: db.prepare("SELECT tool FROM events WHERE session_id=? AND file_id=? AND line_no BETWEEN ? AND ? AND tool_use_id=? AND role='tool_use' LIMIT 1"),
    // `$main` = this is the start of the session's main file: its cwd is where the session was launched and replaces one an agent's file
    // set first (with a budget the newest files go first, and a subagent that ran in plugins/optimus was naming the whole session).
    upSession: db.prepare(`INSERT INTO sessions(session_id, project_dir, cwd, title, first_ts, last_ts) VALUES($id,$dir,$cwd,$title,$first,$last) ON CONFLICT(session_id) DO UPDATE SET
      project_dir=COALESCE(sessions.project_dir, excluded.project_dir), cwd=CASE WHEN $main THEN COALESCE(excluded.cwd, sessions.cwd) ELSE COALESCE(sessions.cwd, excluded.cwd) END, title=COALESCE(excluded.title, sessions.title),
      first_ts=MIN(COALESCE(sessions.first_ts, excluded.first_ts), COALESCE(excluded.first_ts, sessions.first_ts)),
      last_ts=MAX(COALESCE(sessions.last_ts, excluded.last_ts), COALESCE(excluded.last_ts, sessions.last_ts))`),
  };
}
type Ctx = { db: LogDb; st: Stmts; sources: Sources; prunedBefore: string | undefined; deadline: number };
type FileResult = { events: number; badLines: number; rescanned: boolean; done: boolean };
/** Reads from the stored byte offset, splits on byte 0x0A only (Node's readline also splits on raw U+2028/2029 inside JSON strings: 23
 *  broken lines in three workflow files), takes only complete lines (a live file's last line waits for its newline), and commits each
 *  chunk in one transaction together with the new offset. */
function indexFile(ctx: Ctx, ref: FileRef): FileResult {
  const { db, st } = ctx; const res: FileResult = { events: 0, badLines: 0, rescanned: false, done: true };
  let fd: number; try { fd = openSync(ref.abs, 'r'); } catch { return res; } // deleted between the listing and now
  try {
    const size = fstatSync(fd).size;
    let row = st.getFile.get(ref.rel) as { id: number; offset: number; guard: string | null; lines: number } | undefined;
    if (!row) { const r = st.addFile.run(ref.rel, ref.kind, ref.sessionId, ref.agentId, ref.projectDir); row = { id: Number(r.lastInsertRowid), offset: 0, guard: null, lines: 0 }; }
    let offset = row.offset, lines = row.lines;
    if (offset === size) return res;
    // Heads are rewritten in place (a 4-6 line metadata head, in 53 of 89 main files) and the file keeps its birthtime, so only the bytes
    // can say whether the offset still points at the same place. On a mismatch, or a file shorter than the offset, start again from 0:
    // INSERT OR IGNORE on (uuid, block) makes the second pass add only what is new.
    if (offset > size || (offset > 0 && guardAt(fd, offset) !== row.guard)) { offset = 0; lines = 0; res.rescanned = true; }
    let fromStart = offset === 0;
    const tools = new Map<string, string>(); const ses = { cwd: null as string | null, title: null as string | null, first: null as string | null, last: null as string | null };
    while (offset < size) {
      let buf = readAt(fd, offset, Math.min(CHUNK_BYTES, size - offset)), end = buf.lastIndexOf(0x0a);
      while (end < 0 && offset + buf.length < size) { buf = readAt(fd, offset, Math.min(buf.length * 2, size - offset)); end = buf.lastIndexOf(0x0a); }
      if (end < 0) break; // no complete line yet
      db.exec('BEGIN IMMEDIATE');
      try {
        for (let s = 0; s <= end;) {
          const nl = buf.indexOf(0x0a, s); lines++;
          // A crashed write left a 187-byte NUL run mid-file in one transcript: NULs and whitespace around a line are not part of it.
          let a = s, b = nl; while (a < b && (buf[a] === 0 || buf[a] === 0x20 || buf[a] === 0x0d || buf[a] === 0x09)) a++; while (b > a && (buf[b - 1] === 0 || buf[b - 1] === 0x20 || buf[b - 1] === 0x0d || buf[b - 1] === 0x09)) b--;
          s = nl + 1; if (a === b) continue;
          const line = buf.subarray(a, b);
          // Entries without a uuid are not events (api-request, api-request-blob and attachments-by-hash are 1.5 GB of the 5.5 GB on
          // disk): skip them before JSON.parse. The one exception sets the session title.
          if (line.indexOf(UUID_KEY) < 0 && line.indexOf(TITLE_KEY) < 0) continue;
          let e: any; try { e = JSON.parse(line.toString('utf8')); } catch { res.badLines++; continue; }
          if (!e || typeof e !== 'object') continue;
          if (e.type === 'ai-title') { if (ref.kind === 'main' && typeof e.aiTitle === 'string' && e.aiTitle) ses.title = redactSensitive(e.aiTitle.slice(0, 300)).text; continue; }
          if (typeof e.uuid !== 'string' || !e.uuid) continue;
          const ts = typeof e.timestamp === 'string' ? e.timestamp : null;
          if (ctx.prunedBefore && ts && ts < ctx.prunedBefore) continue; // `log prune` removed these; a rescan must not bring them back
          if (ts) { if (!ses.first || ts < ses.first) ses.first = ts; if (!ses.last || ts > ses.last) ses.last = ts; }
          if (!ses.cwd && typeof e.cwd === 'string' && e.cwd) ses.cwd = e.cwd;
          for (const r of rowsOf(e)) {
            if (r.role === 'tool_use' && r.toolUseId && r.tool) tools.set(r.toolUseId, r.tool);
            let tool = r.tool, src: Resolved['src'] = 'inline', blobId: string | null = null, text = r.text;
            if (r.role === 'tool_result') {
              if (r.toolUseId) tool = tools.get(r.toolUseId) ?? ((st.toolOf.get(ref.sessionId, row.id, lines - 2000, lines, r.toolUseId) as { tool: string } | undefined)?.tool ?? null);
              const got = ctx.sources.resolve(text); text = got.text; src = got.src; blobId = got.blobId;
            }
            // Redacted before insert, always: a blob is already redacted, a persisted-output file and the transcript itself are not.
            // Cut to the cap plus a margin first (a persisted-output file may be tens of MB), so a secret that straddles the cap is
            // still whole when the patterns run; then cap.
            // A NUL inside the text (`git ls-files -z`, `find -print0`, UTF-16 printed by a Windows tool; Claude Code 2.1.336 keeps it in
            // the transcript) is stored as U+2400: SQLite keeps the bytes and FTS indexes them, but node:sqlite returns the column cut at
            // the first NUL, so `log read`, `log sql` and recall-from-log showed 17 of 30,805 chars with no error. After resolve(), so
            // the fit check above still compares against the raw blob; `chars` is the stored string's length.
            if (text.includes('\u0000')) text = text.replace(/\u0000/g, '\u2400');
            const full = text.length;
            text = capText(redactSensitive(full > MAX_EVENT_CHARS + CAP_MARGIN ? text.slice(0, MAX_EVENT_CHARS + CAP_MARGIN) : text, { oversize: 'scan' }).text, full);
            const ins = st.addEvent.run(e.uuid, r.block, row.id, lines, ref.sessionId, ref.agentId, ts, r.role, tool, r.toolUseId, r.model, blobId, src, text.length, text);
            if (ins.changes) res.events++; else st.moveEvent.run(lines, e.uuid, r.block, row.id, lines);
          }
        }
        offset += end + 1;
        st.setFile.run(offset, guardAt(fd, offset), lines, new Date().toISOString(), row.id);
        if (ses.first || ses.title || ses.cwd) st.upSession.run({ $id: ref.sessionId, $dir: ref.projectDir, $cwd: ses.cwd, $title: ses.title, $first: ses.first, $last: ses.last, $main: ref.kind === 'main' && fromStart ? 1 : 0 });
        fromStart = false;
        db.exec('COMMIT');
      } catch (err) { try { db.exec('ROLLBACK'); } catch {} throw err; }
      if (Date.now() > ctx.deadline && offset < size) { res.done = false; break; }
    }
    return res;
  } finally { closeSync(fd); }
}

// ── one-off repair ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Bump when a fix changes what an already-indexed row should hold. */
const REPAIR_VERSION = '1';
/** Rows are immutable (INSERT OR IGNORE on uuid+block, and the events_au trigger), so a row an earlier version stored wrongly stays wrong
 *  until it is deleted and its transcript read again. Review 2026-12-03 found four such shapes: a `<persisted-output>` preview stored
 *  although the saved file exists, an `inline` row that carries a placeholder marker (a harness suffix, or a marker line in the head), a
 *  `dead` row whose blob is on disk after all (listed too early), and any text with a NUL, which node:sqlite returns cut at that NUL.
 *  Runs once per REPAIR_VERSION, inside a full no-budget run only, so every file it resets is read again by the same run. A row is
 *  deleted only while its transcript is still on disk: with the transcript gone, the stored preview is all there is. */
function repair(db: LogDb, root: string, sources: Sources): number {
  if (getMeta(db, 'repair') === REPAIR_VERSION) return 0;
  const rows = db.prepare(`SELECT id, file_id, src, blob_id, substr(text, 1, 2000) AS head, instr(CAST(text AS BLOB), x'00') > 0 AS nul FROM events WHERE
    instr(CAST(text AS BLOB), x'00') > 0 OR (role='tool_result' AND ((src='dead' AND blob_id IS NOT NULL) OR (src IN ('inline','dead') AND substr(text, 1, 18)='<persisted-output>')
    OR (src='inline' AND instr(CAST(text AS BLOB), CAST('lines offloaded · id ' AS BLOB)) > 0)))`).all() as { id: number; file_id: number; src: string; blob_id: string | null; head: string; nul: number }[];
  const byFile = new Map<number, number[]>();
  for (const r of rows) {
    const wrapped = r.head.startsWith('<persisted-output>');
    const again = r.nul || (wrapped ? !!sources.persistedFile(r.head) : r.src === 'inline' || (r.blob_id !== null && sources.hasBlob(r.blob_id)));
    if (again) { const l = byFile.get(r.file_id); if (l) l.push(r.id); else byFile.set(r.file_id, [r.id]); }
  }
  let n = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const del = db.prepare('DELETE FROM events WHERE id=?'), reset = db.prepare('UPDATE files SET offset=0, guard=NULL, lines=0 WHERE id=?'), pathOf = db.prepare('SELECT path FROM files WHERE id=?');
    for (const [fileId, ids] of byFile) {
      const rel = (pathOf.get(fileId) as { path: string } | undefined)?.path; if (!rel || !existsSync(path.join(root, rel))) continue;
      for (const id of ids) { del.run(id); n++; }
      reset.run(fileId);
    }
    db.prepare("INSERT INTO meta(key, value) VALUES('repair', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(REPAIR_VERSION);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
  if (n) log('info', 'log index: repair deleted rows to index again', { rows: n, files: byFile.size });
  return n;
}

/** Any other write (`log prune`) goes through the same lock, on the read-write connection. */
export function withWriter<T>(fn: (db: LogDb) => T): T | 'busy' {
  if (!acquire()) return 'busy';
  let db: LogDb | undefined;
  try { db = openLogDb(); return fn(db); } finally { try { db?.close(); } catch {} release(); }
}
/** DESIGN §3.12: the one writer. `busy` = another process holds the lock (it is doing this same work). With a budget, files are taken
 *  newest first so the live transcripts of the current session are caught up before old ones; `pending` counts files not reached. */
export function runIndex(scope: IndexScope, opts: { budgetMs?: number } = {}): IndexResult {
  const started = Date.now(), out: IndexResult = { status: 'ok', files: 0, events: 0, badLines: 0, rescans: 0, pending: 0, ms: 0 };
  if (!acquire()) return { ...out, status: 'busy' };
  let db: LogDb | undefined;
  try {
    db = openLogDb(); const root = projectsRoot(), sources = new Sources(root);
    if ('all' in scope && opts.budgetMs === undefined) { try { repair(db, root, sources); } catch (e) { log('error', 'log index: repair failed', String(e)); } }
    let refs: FileRef[];
    if ('file' in scope) { const r = classify(root, path.resolve(scope.file)); if (!r) throw new Error(`not a transcript under ${paths.display(root)}: ${scope.file}`); refs = [r]; }
    else refs = discover(root, 'here' in scope ? hereFilter(scope.here) : undefined);
    const known = new Map((db.prepare('SELECT path, offset FROM files').all() as { path: string; offset: number }[]).map((r) => [r.path, r.offset]));
    // A file whose size equals its stored offset has nothing new: one stat, no open. (A same-size in-place rewrite is not seen until the
    // file grows; the guard catches it then.)
    const todo: { ref: FileRef; mtime: number }[] = [];
    for (const ref of refs) { try { const s = statSync(ref.abs); if (known.get(ref.rel) !== s.size) todo.push({ ref, mtime: s.mtimeMs }); } catch {} }
    todo.sort((a, b) => (opts.budgetMs !== undefined ? b.mtime - a.mtime : a.mtime - b.mtime));
    const ctx: Ctx = { db, st: prepare(db), sources, prunedBefore: getMeta(db, 'pruned_before'), deadline: opts.budgetMs !== undefined ? started + opts.budgetMs : Infinity };
    let i = 0;
    for (; i < todo.length; i++) {
      if (Date.now() > ctx.deadline) break;
      let r: FileResult; try { r = indexFile(ctx, todo[i].ref); } catch (e) { log('error', 'log index: file failed', { file: todo[i].ref.rel, error: String(e) }); continue; }
      out.files++; out.events += r.events; out.badLines += r.badLines; if (r.rescanned) out.rescans++;
      touchLock();
      if (!r.done) break; // the budget ran out inside this file: it is still pending, and `i` stays on it
    }
    out.pending = todo.length - i;
    return out;
  } finally {
    try { db?.close(); } catch {}
    release(); out.ms = Date.now() - started;
    if (out.events || out.rescans || out.badLines || out.ms > 1000) log('info', 'log index', out);
  }
}
