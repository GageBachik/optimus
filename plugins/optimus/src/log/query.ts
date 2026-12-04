import path from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { canonical, paths } from '../lib/paths.js';
import { type LogDb, ROLES, SRCS, mungeCwd, projectsRoot } from './db.js';
import { discover, projectRootOf } from './indexer.js';

export type Scope = { here: string } | { session: string } | { all: true };
export type Hit = { ref: string; id: number; ts: string | null; session_id: string | null; agent_id: string | null; role: string | null; tool: string | null; snippet: string };
export type EventRow = { id: number; uuid: string; block: number; file_id: number; line_no: number; session_id: string | null; agent_id: string | null; ts: string | null; role: string | null; tool: string | null; tool_use_id: string | null; model: string | null; blob_id: string | null; src: string | null; chars: number; text: string };

/** FTS5 MATCH text for free words: each word becomes a quoted phrase, so punctuation never throws (`src/log/cli.ts` is the phrase
 *  `src log cli ts`, `C:\Users` works, a lone `"` works); words are ANDed. A trailing `*` on a word is kept as a prefix query. */
export function ftsQuery(words: string[]): string {
  return words.flatMap((w) => w.split(/\s+/)).filter(Boolean).slice(0, 40).map((w) => {
    const prefix = w.length > 1 && w.endsWith('*'), body = (prefix ? w.slice(0, -1) : w).replace(/"/g, '""');
    return /[\p{L}\p{N}]/u.test(body) ? `"${body}"${prefix ? '*' : ''}` : ''; // a word with no letter or digit has no token: it would match nothing
  }).filter(Boolean).join(' ');
}
const under = (root: string, p: string): boolean => { const rel = path.relative(root, p); return !rel.startsWith('..') && !path.isAbsolute(rel); };
/** The project directories that hold this folder's sessions. The directory name is lossy (`optimus-2` and `optimus/2` collide, and a sibling
 *  `optimus-x` shares the prefix of `optimus/x`), so a prefix match counts only when a session in it recorded a cwd under the project root. */
// Review 2026-12-03: a recorded cwd counts only when ITS project root is this root, not when it merely lies beneath it. From a folder with
// no `.kb.json` (the home directory, ~/projects) the root is that folder, and "beneath it" was every project on the machine: a default
// `log search` in a home-directory session returned the text of every registered project nested below. A session started in a subfolder
// of a registered project still resolves to that project's root. The walk stats up to 8 directories, so it is done once per distinct cwd.
export function hereProjectDirs(db: LogDb, cwd: string): string[] {
  const root = projectRootOf(cwd), rootName = mungeCwd(root).toLowerCase(), exact = new Set([rootName, mungeCwd(path.resolve(cwd)).toLowerCase(), mungeCwd(canonical(cwd)).toLowerCase()]);
  const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p), rootKey = fold(root), memo = new Map<string, boolean>();
  const sameProject = (c: string): boolean => { let v = memo.get(c); if (v === undefined) { v = under(root, canonical(c)) && fold(projectRootOf(c)) === rootKey; memo.set(c, v); } return v; };
  const out = new Set<string>();
  for (const r of db.prepare('SELECT DISTINCT project_dir, cwd FROM sessions WHERE project_dir IS NOT NULL').all() as { project_dir: string; cwd: string | null }[]) {
    const n = r.project_dir.toLowerCase();
    if (exact.has(n) || (r.cwd && sameProject(r.cwd)) || (!r.cwd && n.startsWith(rootName + '-'))) out.add(r.project_dir);
  }
  return [...out];
}
function scopeSql(db: LogDb, scope: Scope, col: string): { sql: string; args: string[] } {
  if ('all' in scope) return { sql: '', args: [] };
  if ('session' in scope) return /^[A-Za-z0-9_-]+$/.test(scope.session) ? { sql: ` AND ${col} >= ? AND ${col} < ?`, args: [scope.session, scope.session + '\uffff'] } : { sql: ' AND 0', args: [] }; // a prefix (the 8 characters a hit shows) as an index range
  const dirs = hereProjectDirs(db, scope.here);
  return dirs.length ? { sql: ` AND ${col} IN (SELECT session_id FROM sessions WHERE project_dir IN (${dirs.map(() => '?').join(',')}))`, args: dirs } : { sql: ' AND 0', args: [] };
}
const oneLine = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

/** Ranked by bm25 over the stored text. The scope filters sessions, never files, so a subagent's events are found under its parent session. */
export function search(db: LogDb, words: string[], o: { scope: Scope; role?: string; tool?: string; since?: string; limit?: number }): Hit[] {
  const q = ftsQuery(words); if (!q) return [];
  const sc = scopeSql(db, o.scope, 'e.session_id'), args: (string | number)[] = [q, ...sc.args]; let where = sc.sql;
  if (o.role) { where += ' AND e.role = ?'; args.push(o.role); }
  if (o.tool) { where += ' AND e.tool = ?'; args.push(o.tool); }
  if (o.since) { where += ' AND e.ts >= ?'; args.push(o.since); }
  args.push(Math.max(1, Math.min(o.limit ?? 20, 500)));
  const rows = db.prepare(`SELECT e.id, e.ts, e.session_id, e.agent_id, e.role, e.tool, snippet(events_fts, 0, '', '', '…', 32) AS snip
    FROM events_fts JOIN events e ON e.id = events_fts.rowid WHERE events_fts MATCH ?${where} ORDER BY bm25(events_fts), e.id DESC LIMIT ?`).all(...args) as any[];
  return rows.map((r) => ({ ref: `e${r.id}`, id: r.id, ts: r.ts, session_id: r.session_id, agent_id: r.agent_id, role: r.role, tool: r.tool, snippet: oneLine(String(r.snip ?? ''), 200) }));
}
/** `e<id>  <ts>  <session8>[/<agent8>]  <role>[/<tool>]`: the head of a hit line and of every event `log read` prints. */
export const eventHead = (e: { id: number; ts: string | null; session_id: string | null; agent_id: string | null; role: string | null; tool: string | null }): string =>
  `e${e.id}  ${e.ts ?? '-'}  ${(e.session_id ?? '-').slice(0, 8)}${e.agent_id ? '/' + e.agent_id.slice(0, 8) : ''}  ${e.role ?? '-'}${e.tool ? '/' + e.tool : ''}`;
export const hitLine = (h: Hit): string => `${eventHead(h)}  ${h.snippet}`;

/** The event `ref` names (`e<id>`, a bare id, or an entry uuid: its first block) with the events around it in the same file, in file
 *  order (line, then block). Never by timestamp: 15,383 entries on disk are stamped earlier than the entry before them. */
export function readWindow(db: LogDb, ref: string, o: { before?: number; after?: number } = {}): { target: EventRow; rows: EventRow[] } | null {
  const m = /^e?(\d+)$/.exec(ref);
  const target = (m ? db.prepare('SELECT * FROM events WHERE id=?').get(Number(m[1])) : db.prepare('SELECT * FROM events WHERE uuid=? ORDER BY block LIMIT 1').get(ref)) as EventRow | undefined;
  if (!target) return null;
  const before = Math.max(0, Math.min(o.before ?? 3, 200)), after = Math.max(0, Math.min(o.after ?? 10, 200));
  // session_id is in the WHERE only so the (session_id, file_id, line_no) index serves it; every row of a file carries the same one.
  const ses = target.session_id === null ? 'session_id IS NULL' : 'session_id = ?', sa = target.session_id === null ? [] : [target.session_id];
  const prev = db.prepare(`SELECT * FROM events WHERE ${ses} AND file_id=? AND (line_no, block) < (?, ?) ORDER BY line_no DESC, block DESC LIMIT ?`).all(...sa, target.file_id, target.line_no, target.block, before) as EventRow[];
  const next = db.prepare(`SELECT * FROM events WHERE ${ses} AND file_id=? AND (line_no, block) > (?, ?) ORDER BY line_no, block LIMIT ?`).all(...sa, target.file_id, target.line_no, target.block, after) as EventRow[];
  return { target, rows: [...prev.reverse(), target, ...next] };
}
/** The window as text under a character budget: the named event gets up to 60% of it, the others share the rest equally; a cut is marked
 *  with what remains and the command that opens it. */
export function renderWindow(w: { target: EventRow; rows: EventRow[] }, maxChars = 20000): string {
  const max = Math.max(500, maxChars), others = w.rows.length - 1;
  const forTarget = others ? Math.floor(max * 0.6) : max, used = Math.min(w.target.text.length, forTarget), each = others ? Math.max(200, Math.floor((max - used) / others)) : 0;
  return w.rows.map((e) => {
    const cap = e.id === w.target.id ? forTarget : each, cut = e.text.length > cap;
    const body = cut ? `${e.text.slice(0, cap)}\n…[${(e.text.length - cap).toLocaleString('en-US')} more chars: log read e${e.id} --before 0 --after 0 --max-chars ${e.text.length + 500}]` : e.text;
    return `${e.id === w.target.id ? '>> ' : '-- '}${eventHead(e)}${e.src && e.src !== 'inline' ? `  [${e.src}]` : ''}\n${body}`;
  }).join('\n\n');
}

/** `log sql`: one SELECT or WITH statement, nothing else. The connection is also opened read-only, which is what actually stops a write
 *  (`WITH x AS (…) DELETE …` starts with WITH); this check turns PRAGMA, ATTACH and a second statement into a clear refusal up front. */
export function checkSelect(sql: string): string | null {
  // Strings, quoted identifiers and comments are blanked first so a `;` or a keyword inside them is not read as SQL.
  const bare = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/g, "''").replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim().replace(/;\s*$/, '');
  if (!bare) return 'empty statement';
  if (bare.includes(';')) return 'one statement only';
  if (!/^(select|with)\b/i.test(bare)) return 'only SELECT or WITH … SELECT is run here (the log is read-only)';
  return null; // no keyword blacklist: `replace(text, …)` is a function a SELECT may well call, and the read-only connection refuses every write
}
export function runSelect(db: LogDb, sql: string, limit = 200): { columns: string[]; rows: unknown[][]; more: boolean } {
  const bad = checkSelect(sql); if (bad) throw new Error(bad);
  const stmt = db.prepare(sql), max = Math.max(1, Math.min(limit, 10000)), rows: unknown[][] = []; let columns: string[] = [], more = false;
  for (const r of stmt.iterate() as Iterable<Record<string, unknown>>) {
    if (!columns.length) columns = Object.keys(r);
    if (rows.length >= max) { more = true; break; }
    rows.push(columns.map((c) => r[c]));
  }
  if (!columns.length) columns = stmt.columns().map((c) => c.name);
  return { columns, rows, more };
}

export function listSessions(db: LogDb, o: { scope: Scope; since?: string; limit?: number }): { session_id: string; project_dir: string | null; cwd: string | null; title: string | null; first_ts: string | null; last_ts: string | null; events: number }[] {
  const sc = scopeSql(db, o.scope, 's.session_id'), args: (string | number)[] = [...sc.args]; let where = sc.sql;
  if (o.since) { where += ' AND s.last_ts >= ?'; args.push(o.since); }
  args.push(Math.max(1, Math.min(o.limit ?? 30, 1000)));
  return db.prepare(`SELECT s.*, (SELECT count(*) FROM events e WHERE e.session_id = s.session_id) AS events FROM sessions s WHERE 1${where} ORDER BY s.last_ts DESC LIMIT ?`).all(...args) as any[];
}

export type Stats = { db: string; bytes: number; files: number; events: number; chars: number; sessions: number; oldest: string | null; newest: string | null; onDisk: number; unindexed: number; prunedBefore: string | null };
export function stats(db: LogDb | null, file = paths.logDb()): Stats {
  const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } };
  const one = (q: string): any => (db ? db.prepare(q).get() : undefined) ?? {};
  const known = new Map<string, number>(db ? (db.prepare('SELECT path, offset FROM files').all() as { path: string; offset: number }[]).map((r) => [r.path, r.offset]) : []);
  const disk = existsSync(projectsRoot()) ? discover() : [];
  // "unindexed" = a transcript the index has not reached the end of (a live file's unterminated last line counts until its newline lands).
  const unindexed = disk.filter((r) => known.get(r.rel) !== size(r.abs)).length;
  return {
    db: paths.display(file), bytes: size(file) + size(file + '-wal'), files: one('SELECT count(*) n FROM files').n ?? 0, events: one('SELECT count(*) n FROM events').n ?? 0,
    chars: one('SELECT sum(chars) n FROM events').n ?? 0, sessions: one('SELECT count(*) n FROM sessions').n ?? 0,
    oldest: one('SELECT min(ts) t FROM events').t ?? null, newest: one('SELECT max(ts) t FROM events').t ?? null, onDisk: disk.length, unindexed,
    prunedBefore: db ? ((db.prepare("SELECT value FROM meta WHERE key='pruned_before'").get() as { value: string } | undefined)?.value ?? null) : null,
  };
}

/** Events stamped before `before`. With `apply`, they are deleted (the delete trigger takes them out of the FTS index), sessions left
 *  with no events go too, and the date is recorded so a later rescan of a still-present transcript does not index them again. Needs the
 *  read-write connection, so the caller holds the index lock. The file keeps its size until SQLite reuses the freed pages. */
export function prune(db: LogDb, before: string, apply: boolean): { events: number; sessions: number } {
  const events = (db.prepare('SELECT count(*) n FROM events WHERE ts < ?').get(before) as { n: number }).n;
  if (!apply) return { events, sessions: (db.prepare('SELECT count(*) n FROM sessions s WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.session_id AND (e.ts >= ? OR e.ts IS NULL))').get(before) as { n: number }).n };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM events WHERE ts < ?').run(before);
    const sessions = Number(db.prepare('DELETE FROM sessions WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = sessions.session_id)').run().changes);
    db.prepare("INSERT INTO meta(key, value) VALUES('pruned_before', ?) ON CONFLICT(key) DO UPDATE SET value = MAX(value, excluded.value)").run(before);
    db.exec('COMMIT'); return { events, sessions };
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}

export const schemaText = (): string => `Event log: ${paths.display(paths.logDb())} (SQLite, read-only from \`log sql\`). One row of events per content block of a transcript entry.

files(id, path, kind, session_id, agent_id, project_dir, offset, guard, lines, indexed_at)
  one row per transcript file; path is relative to the Claude projects directory; kind: main | subagent | workflow
sessions(session_id, project_dir, cwd, title, first_ts, last_ts)
events(id, uuid, block, file_id, line_no, session_id, agent_id, ts, role, tool, tool_use_id, model, blob_id, src, chars, text)
  id        the number in an e<id> reference
  uuid      the transcript entry's uuid; block is the index of the content block inside it
  session_id  the main session, also on a subagent's events; agent_id is set on subagent and workflow-agent events
  role      ${ROLES.join(' | ')}
            (tool_use text is the JSON of the tool input; boundary text is JSON {trigger, preTokens, postTokens})
  tool      the tool name on tool_use rows and on the tool_result that answers them
  src       ${SRCS.join(' | ')}
            inline = the text as the transcript holds it; blob = an offloaded output, stored in full; persisted = a harness
            "Output too large" result, stored from its saved file; dead = only the placeholder or preview survived
  order     file_id, line_no, block. Timestamps are not monotonic (a compact summary is stamped before the entry it follows).
events_fts(text)  FTS5 over events.text, rowid = events.id, tokenizer unicode61 (no stemming)

Examples:
  SELECT tool, count(*) n, sum(chars) chars FROM events WHERE role='tool_result' GROUP BY tool ORDER BY chars DESC
  SELECT e.id, e.ts, e.tool, substr(e.text, 1, 200) FROM events_fts JOIN events e ON e.id = events_fts.rowid WHERE events_fts MATCH '"database is locked"' ORDER BY e.id DESC
  SELECT s.title, e.ts, e.text FROM events e JOIN sessions s USING(session_id) WHERE e.role='boundary' ORDER BY e.ts DESC
`;
