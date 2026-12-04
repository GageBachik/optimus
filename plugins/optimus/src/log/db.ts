import type { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { chmodSync, closeSync, existsSync, openSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { paths } from '../lib/paths.js';
import { loadSqlite } from '../kb/db.js';
/** The event log (v1.8). Claude Code's transcripts are the log; this is their index, with the text itself stored, because the sources
 *  vanish: sessions are cleaned up at about 30 days, 173 of 673 persisted-output files and about 70% of the optimus blobs named in
 *  transcripts were already gone on 2026-12-03. Machine-local, never synced, separate from kb.sqlite so `kb rebuild` cannot touch it.
 *  Nothing here reaches `yaml`: blob GC (a hook) and the MCP server read this file. */
export type LogDb = DatabaseSync;
export const ROLES = ['user', 'assistant', 'thinking', 'tool_use', 'tool_result', 'summary', 'boundary'] as const;
export const SRCS = ['inline', 'blob', 'persisted', 'dead'] as const;
/** `~/.claude/projects`, or OPTIMUS_CLAUDE_PROJECTS (tests build fixture transcripts there). */
export const projectsRoot = (): string => path.normalize(process.env.OPTIMUS_CLAUDE_PROJECTS ?? path.join(os.homedir(), '.claude', 'projects'));
/** Claude Code's project directory name: the cwd with every non-alphanumeric character turned into `-` (lossy: `a-b` and `a/b` collide). */
export const mungeCwd = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');
// Why each choice:
// - events.id is AUTOINCREMENT: `e<id>` is the handle a session pastes into `log read`; without it SQLite reuses the highest rowid after
//   a prune and an old handle would open a different event.
// - UNIQUE(uuid, block) and nothing on position: heads are rewritten in place in 53 of 89 main files, so a rescan shifts positions; a
//   unique key on (session, seq) with INSERT OR IGNORE would drop the shifted rows silently. Order is (file_id, line_no, block), never ts
//   (15,383 timestamp inversions on disk; every compact summary is stamped earlier than the entry before it).
// - events_fts is an external-content FTS5 table (the text is stored once, in events; a plain fts5 table would hold a second copy of
//   ~1 GB). It stays consistent because text can only arrive by INSERT and leave by DELETE, each mirrored by a trigger that hands FTS the
//   exact old text, and a third trigger aborts any UPDATE of text. tests/log run FTS5's integrity-check against the content table.
// - unicode61 without porter: the log is searched for exact names, paths, ids and error strings; stemming would merge them.
const DDL = `
CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind TEXT, session_id TEXT, agent_id TEXT, project_dir TEXT, offset INTEGER NOT NULL DEFAULT 0, guard TEXT, lines INTEGER NOT NULL DEFAULT 0, indexed_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(session_id TEXT PRIMARY KEY, project_dir TEXT, cwd TEXT, title TEXT, first_ts TEXT, last_ts TEXT);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL, block INTEGER NOT NULL, file_id INTEGER NOT NULL, line_no INTEGER NOT NULL, session_id TEXT, agent_id TEXT, ts TEXT, role TEXT, tool TEXT, tool_use_id TEXT, model TEXT, blob_id TEXT, src TEXT, chars INTEGER, text TEXT, UNIQUE(uuid, block));
CREATE INDEX IF NOT EXISTS events_pos ON events(session_id, file_id, line_no);
CREATE INDEX IF NOT EXISTS events_blob ON events(blob_id);
CREATE INDEX IF NOT EXISTS events_tool ON events(tool);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(text, content='events', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS events_ai AFTER INSERT ON events BEGIN INSERT INTO events_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER IF NOT EXISTS events_ad AFTER DELETE ON events BEGIN INSERT INTO events_fts(events_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
CREATE TRIGGER IF NOT EXISTS events_au BEFORE UPDATE OF text ON events BEGIN SELECT RAISE(ABORT, 'events.text is immutable (the FTS index mirrors inserts and deletes only)'); END;`;
/** The log holds the text of every session, and Claude Code writes its transcripts owner-only (0600 files in 0700 directories, binary
 *  2.1.336); SQLite would create log.sqlite 0644 under the usual umask. The file is created empty with mode 0600 before SQLite opens it
 *  (an empty file is a new database), and an existing one is narrowed; the -wal and -shm files take the main file's mode. Windows has
 *  no modes (ACLs under the user profile govern), so nothing is done there. */
export function ownerOnly(file: string): void {
  if (process.platform === 'win32') return;
  try { if (existsSync(file)) chmodSync(file, 0o600); else closeSync(openSync(file, 'a', 0o600)); } catch {}
}
/** The one read-write connection belongs to `kb log index` under its lock (src/log/indexer.ts). busy_timeout 5000: hooks.log already holds
 *  29 `database is locked` errors on kb.sqlite at 3000 with several writers; here a second writer exists only in the stale-lock takeover. */
export function openLogDb(file = paths.logDb()): LogDb {
  ownerOnly(file);
  const sql = new (loadSqlite().DatabaseSync)(file);
  sql.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;'); sql.exec(DDL);
  return sql;
}
/** A read-only connection, or null when no log has been built yet. Readers never block the indexer under WAL. */
export function openLogDbReadOnly(file = paths.logDb()): LogDb | null {
  if (!existsSync(file)) return null;
  const sql = new (loadSqlite().DatabaseSync)(file, { readOnly: true }); sql.exec('PRAGMA busy_timeout=5000;');
  return sql;
}
export const getMeta = (db: LogDb, key: string): string | undefined => { try { return (db.prepare('SELECT value FROM meta WHERE key=?').get(key) as { value: string } | undefined)?.value; } catch { return undefined; } };
/** The blob ids (16 hex) whose full text the log holds, out of the ones asked about: what lets blob GC treat blobs/ as a spool. Rows with
 *  src='dead' carry the id but only the placeholder, so they do not count. Any failure (no log yet, locked, old schema) reads as "none". */
export function indexedBlobIds(id16s: string[]): Set<string> {
  const out = new Set<string>(); if (!id16s.length) return out;
  let db: LogDb | null = null;
  try { db = openLogDbReadOnly(); if (!db) return out; const q = db.prepare("SELECT 1 FROM events WHERE blob_id=? AND src='blob' LIMIT 1"); for (const id of id16s) if (q.get(id)) out.add(id); }
  catch {} finally { try { db?.close(); } catch {} }
  return out;
}
/** A blob's id is the sha256 of its text, so a stored row can be checked against it. Two things make a row differ from its blob: the
 *  indexer stores a NUL as U+2400 (node:sqlite cuts a text column at a NUL), and it keeps what Claude Code appended after a placeholder
 *  (`\nShell cwd was reset to …`). Both are undone here when the hash confirms the result; otherwise the row is returned as stored. */
function exactBlobText(id16: string, text: string): string {
  const is = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex').startsWith(id16);
  const nul = text.includes('\u2400');
  for (let end = text.length, i = 0; i < 6 && end > 0; i++, end = text.lastIndexOf('\n', end - 1)) {
    const t = text.slice(0, end); if (is(t)) return t;
    if (nul) { const r = t.replace(/\u2400/g, '\u0000'); if (is(r)) return r; }
  }
  return text;
}
/** The stored text of an offloaded output whose blob file is gone (`recall` falls back to this). `id` is 8-64 hex, as recall accepts. */
export function blobTextFromLog(id: string): { id16: string; text: string } | null {
  if (!/^[0-9a-f]{8,64}$/.test(id)) return null;
  let db: LogDb | null = null;
  try {
    db = openLogDbReadOnly(); if (!db) return null;
    const rows = (id.length >= 16
      ? db.prepare("SELECT DISTINCT blob_id FROM events WHERE blob_id=? AND src='blob'").all(id.slice(0, 16))
      : db.prepare("SELECT DISTINCT blob_id FROM events WHERE blob_id >= ? AND blob_id < ? AND src='blob' LIMIT 3").all(id, id + 'g')) as { blob_id: string }[]; // 'g' sorts after every hex digit: an index range, not a LIKE scan
    if (rows.length > 1) throw new Error(`ambiguous blob prefix ${id} (${rows.length} matches in the event log); pass more hex characters`);
    if (!rows.length) return null;
    // The shortest row: one that also carries a harness suffix (indexer.ts fitBlob) is longer than the blob.
    const row = db.prepare("SELECT text FROM events WHERE blob_id=? AND src='blob' ORDER BY chars LIMIT 1").get(rows[0].blob_id) as { text: string };
    return { id16: rows[0].blob_id, text: exactBlobText(rows[0].blob_id, row.text) };
  } catch (e) { if (/^ambiguous/.test((e as Error).message)) throw e; return null; } finally { try { db?.close(); } catch {} }
}
