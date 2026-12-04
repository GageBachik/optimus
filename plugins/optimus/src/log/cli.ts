import { paths } from '../lib/paths.js';
import { log } from '../lib/log.js';
import { type LogDb, ROLES, openLogDbReadOnly, projectsRoot } from './db.js';
import { type IndexScope, runIndex, withWriter } from './indexer.js';
import { type Scope, hitLine, listSessions, prune, readWindow, renderWindow, runSelect, schemaText, search, stats } from './query.js';

/** `cwd` is what `--here` means; it defaults to the process's (tests pass a fixture folder). */
export type LogIo = { out(s: string): void; err(s: string): void; cwd?: string };
const USAGE = `usage: kb log search <words…> [--here | --session <id> | --all] [--role <r>] [--tool <t>] [--since <iso>] [--limit 20] [--json]
       kb log read <e<id> | uuid> [--before 3] [--after 10] [--max-chars 20000]
       kb log sql "<SELECT or WITH …>" [--limit 200] [--full]
       kb log sessions [--here | --all] [--since <iso>] [--limit 30]
       kb log schema
       kb log stats
       kb log index [--all | --file <path> | --here] [--budget-ms <n>] [--quiet]
       kb log prune --before <iso date> [--apply]
  The default scope is --here: the sessions of the project in the current directory. A query first indexes that project's new
  transcript lines for up to 2 seconds (--no-index skips it).
`;
type Flags = { flags: Record<string, string | true>; rest: string[] };
/** `bools` take no value, `vals` take the next argument; anything else that starts with `--` is an error, so a typo is not searched for. */
function parse(argv: string[], bools: string[], vals: string[]): Flags {
  const flags: Record<string, string | true> = {}, rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    if (bools.includes(a)) flags[a] = true;
    else if (vals.includes(a)) { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); flags[a] = v; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else rest.push(a);
  }
  return { flags, rest };
}
const int = (f: Flags, name: string, dflt: number): number => { const v = f.flags[name]; if (v === undefined) return dflt; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new Error(`${name} needs a whole number`); return n; };
const str = (f: Flags, name: string): string | undefined => (typeof f.flags[name] === 'string' ? (f.flags[name] as string) : undefined);
/** `--since` and `--before` compare against ISO timestamps as text, so the value must be one: `2026-12-01` or a full ISO time. */
function iso(f: Flags, name: string): string | undefined {
  const v = str(f, name); if (v === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`${name} needs an ISO date (2026-12-01) or time`);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(v).toISOString();
}
function scopeOf(f: Flags, cwd: string): Scope {
  const n = ['--here', '--all', '--session'].filter((k) => f.flags[k] !== undefined); if (n.length > 1) throw new Error(`${n.join(' and ')} are alternatives`);
  return f.flags['--all'] ? { all: true } : str(f, '--session') ? { session: str(f, '--session')! } : { here: cwd };
}
/** The catch-up every query runs first: this project's new lines, 2 seconds at most, through the indexer's lock. When the lock is held
 *  (a hook's spawned run, or a backfill) the query just reads what is there. Never fatal: a query still answers from the existing index. */
function catchUp(f: Flags, cwd: string): void {
  if (f.flags['--no-index']) return;
  try { runIndex({ here: cwd }, { budgetMs: 2000 }); } catch (e) { log('warn', 'log: catch-up index failed', String(e)); }
}
function withDb<T>(io: LogIo, fn: (db: LogDb) => T): T | undefined {
  const db = openLogDbReadOnly();
  if (!db) { io.err(`no event log yet at ${paths.display(paths.logDb())}; \`${paths.kbCli()} log index --all\` builds it from ${paths.display(projectsRoot())}\n`); return undefined; }
  try { return fn(db); } finally { db.close(); }
}
const cell = (v: unknown, full: boolean): string => {
  const s = v === null || v === undefined ? '' : typeof v === 'object' ? `<${(v as Uint8Array).length ?? 0} bytes>` : String(v);
  return full ? s : (s.length > 300 ? `${s.slice(0, 300)}…[+${s.length - 300}]` : s).replace(/\r?\n/g, '\\n').replace(/\t/g, '\\t'); // one row per line unless --full
};
const kb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);

/** `kb log …` (DESIGN §3.12). Returns the exit code: 0 done, 1 failed, 2 usage. */
export function runLog(argv: string[], io: LogIo): number {
  const [sub, ...rest] = argv, cwd = io.cwd ?? process.cwd();
  try {
    if (sub === 'search') {
      const f = parse(rest, ['--here', '--all', '--json', '--no-index'], ['--session', '--role', '--tool', '--since', '--limit']);
      if (!f.rest.length) { io.err(USAGE); return 2; }
      const role = str(f, '--role'); if (role && !(ROLES as readonly string[]).includes(role)) throw new Error(`--role is one of ${ROLES.join(', ')}`);
      const scope = scopeOf(f, cwd), since = iso(f, '--since'), limit = int(f, '--limit', 20);
      catchUp(f, cwd);
      const hits = withDb(io, (db) => search(db, f.rest, { scope, role, tool: str(f, '--tool'), since, limit })); if (!hits) return 1;
      if (f.flags['--json']) io.out(JSON.stringify(hits) + '\n');
      // A session continued under a new id (fork) keeps its copied history filed under the old id, so a bare "0 hits" for a session
      // scope read as "nothing was said" when the default scope would have found it (review 2026-12-03).
      else if (!hits.length) io.out(`0 hits${'here' in scope ? ' in this project (--all searches every session)' : 'session' in scope ? ' in this session (without --session the search covers this project; a session continued under a new id keeps its earlier history under the old one)' : ''}\n`);
      else io.out(hits.map(hitLine).join('\n') + '\n');
      return 0;
    }
    if (sub === 'read') {
      const f = parse(rest, ['--no-index'], ['--before', '--after', '--max-chars']);
      if (f.rest.length !== 1) { io.err(USAGE); return 2; }
      const before = int(f, '--before', 3), after = int(f, '--after', 10), max = int(f, '--max-chars', 20000);
      catchUp(f, cwd);
      const w = withDb(io, (db) => readWindow(db, f.rest[0], { before, after })); if (w === undefined) return 1;
      if (!w) { io.err(`no event ${f.rest[0]} in the log (a reference is e<id> from \`log search\`, or an entry uuid)\n`); return 1; }
      io.out(renderWindow(w, max) + '\n'); return 0;
    }
    if (sub === 'sql') {
      const f = parse(rest, ['--full', '--no-index'], ['--limit']);
      if (f.rest.length !== 1) { io.err(USAGE); return 2; }
      const limit = int(f, '--limit', 200), full = !!f.flags['--full'];
      catchUp(f, cwd);
      const r = withDb(io, (db) => runSelect(db, f.rest[0], limit)); if (!r) return 1;
      io.out([r.columns.join('\t'), ...r.rows.map((row) => row.map((v) => cell(v, full)).join('\t'))].join('\n') + '\n');
      if (r.more) io.err(`(first ${r.rows.length} rows; --limit <n> shows more)\n`);
      return 0;
    }
    if (sub === 'sessions') {
      const f = parse(rest, ['--here', '--all', '--no-index'], ['--since', '--limit']);
      const scope = scopeOf(f, cwd), since = iso(f, '--since'), limit = int(f, '--limit', 30);
      catchUp(f, cwd);
      const rows = withDb(io, (db) => listSessions(db, { scope, since, limit })); if (!rows) return 1;
      io.out(rows.length ? rows.map((s) => `${s.session_id}  ${s.first_ts ?? '-'} → ${s.last_ts ?? '-'}  ${s.events} events  ${s.title ?? ''}${s.cwd ? `  (${paths.display(s.cwd)})` : ''}`).join('\n') + '\n' : `0 sessions${'here' in scope ? ' in this project (--all lists every project)' : ''}\n`);
      return 0;
    }
    if (sub === 'schema') { io.out(schemaText()); return 0; }
    if (sub === 'stats') {
      const f = parse(rest, ['--no-index'], []); catchUp(f, cwd);
      const db = openLogDbReadOnly(); let s; try { s = stats(db); } finally { db?.close(); }
      io.out(`log: ${s.db} (${kb(s.bytes)})\nfiles: ${s.files} indexed, ${s.onDisk} on disk, ${s.unindexed} not fully indexed\nevents: ${s.events} in ${s.sessions} sessions, ${s.chars.toLocaleString('en-US')} chars of text\noldest: ${s.oldest ?? '-'}\nnewest: ${s.newest ?? '-'}\n${s.prunedBefore ? `pruned before: ${s.prunedBefore}\n` : ''}`);
      return 0;
    }
    if (sub === 'index') {
      const f = parse(rest, ['--all', '--here', '--quiet'], ['--file', '--budget-ms']);
      const n = ['--all', '--here', '--file'].filter((k) => f.flags[k] !== undefined); if (n.length > 1) throw new Error(`${n.join(' and ')} are alternatives`);
      const scope: IndexScope = f.flags['--all'] ? { all: true } : str(f, '--file') ? { file: str(f, '--file')! } : { here: cwd };
      const r = runIndex(scope, f.flags['--budget-ms'] === undefined ? {} : { budgetMs: int(f, '--budget-ms', 0) });
      // `log.retainDays` (config; unset = the log is kept): an index run that finished also drops what is older.
      const days = paths.config().log?.retainDays; let pruned = 0;
      if (r.status === 'ok' && typeof days === 'number' && days > 0) { const p = withWriter((db) => prune(db, new Date(Date.now() - days * 864e5).toISOString(), true)); if (p !== 'busy') pruned = p.events; }
      if (!f.flags['--quiet']) io.out(r.status === 'busy' ? 'log index: another run holds the lock\n' : `log index: ${r.events} events from ${r.files} files in ${r.ms} ms${r.rescans ? `, ${r.rescans} rescanned from the start` : ''}${r.badLines ? `, ${r.badLines} unparseable lines skipped` : ''}${r.pending ? `, ${r.pending} files still pending` : ''}${pruned ? `; pruned ${pruned} events older than ${days} days` : ''}\n`);
      return 0;
    }
    if (sub === 'prune') {
      const f = parse(rest, ['--apply'], ['--before']); const before = iso(f, '--before');
      if (!before) { io.err(USAGE); return 2; }
      const apply = !!f.flags['--apply'];
      const r = withWriter((db) => prune(db, before, apply));
      if (r === 'busy') { io.err('log prune: an index run holds the lock; try again when it ends\n'); return 1; }
      io.out(apply ? `pruned ${r.events} events and ${r.sessions} sessions stamped before ${before}\n` : `would prune ${r.events} events and ${r.sessions} sessions stamped before ${before}; --apply deletes them\n`);
      return 0;
    }
    io.err(USAGE); return sub === undefined || sub === 'help' || sub === '--help' ? 0 : 2;
  } catch (e) { io.err(`kb log: ${(e as Error).message}\n`); return 1; }
}
