import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { paths } from '../lib/paths.js';
import { loadSqlite, openDb } from '../kb/db.js';
import { loadProjectConfig } from '../kb/project.js';
import { computeBaseline } from './baseline.js';
import { runLiveTest, type LiveResult } from './live-test.js';
import { AUTO_COMPACT_WINDOW } from './setup.js';
import { AUTO_DOCUMENTED_WINDOW, WINDOW_RULES_SINCE, claudeProjectsRoot, compactPoint, describeWindow, kTokens, median, observedCompactions, resolveWindow, type Resolved } from '../lib/compact-window.js';
export type Check = { status: 'PASS' | 'WARN' | 'FAIL' | 'INFO'; name: string; detail: string };
const readJsonFile = (f: string): any => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
/** DESIGN §7 hard check: node:sqlite creates an FTS5 table. */
function fts5Probe(): Check {
  try { const { DatabaseSync } = loadSqlite(); const db = new DatabaseSync(':memory:'); db.exec('CREATE VIRTUAL TABLE t USING fts5(x)'); db.close(); return { status: 'PASS', name: 'sqlite-fts5', detail: 'node:sqlite creates an FTS5 table' }; }
  catch (e: any) { return { status: 'FAIL', name: 'sqlite-fts5', detail: `node:sqlite FTS5 probe failed: ${e?.message ?? e}` }; }
}
/** Installed plugins as `{ name, installPath }` from `~/.claude/plugins/installed_plugins.json` (version 2: `plugins: { name: [{ installPath }] }`).
 *  installPath is the folder Claude Code runs the plugin from: for a `directory` marketplace that is the plugin's `source` inside the marketplace
 *  folder (CLAUDE_PLUGIN_ROOT points there; the cache copy is not refreshed), otherwise the recorded cache path. */
export function installedPlugins(home: string): { name: string; installPath: string }[] {
  const dir = path.join(home, '.claude', 'plugins'), j = readJsonFile(path.join(dir, 'installed_plugins.json')), markets = readJsonFile(path.join(dir, 'known_marketplaces.json')) ?? {};
  const runDir = (name: string, cached: string) => {
    const [plugin, market] = name.split('@'), m = markets[market];
    if (m?.source?.source !== 'directory') return cached;
    const root = m.installLocation ?? m.source.path, src = readJsonFile(path.join(root, '.claude-plugin', 'marketplace.json'))?.plugins?.find((p: any) => p?.name === plugin)?.source;
    return typeof src === 'string' ? path.resolve(root, src) : cached;
  };
  return Object.entries<any>(j?.plugins ?? {}).flatMap(([name, entries]) => (Array.isArray(entries) ? entries : []).filter((e) => typeof e?.installPath === 'string').map((e) => ({ name, installPath: runDir(name, e.installPath) })));
}
/** DESIGN §7: bank repo present, clean/dirty, ahead/behind, remote reachable (`git ls-remote`, 10 s). */
function bankChecks(): Check[] {
  const bank = paths.bankDir();
  if (!existsSync(path.join(bank, '.git'))) return [{ status: 'WARN', name: 'bank', detail: `${bank} is not a git repository (run \`kb init\`)` }];
  const g = (args: string[], timeout = 60_000) => spawnSync('git', args, { cwd: bank, encoding: 'utf8', timeout, windowsHide: true });
  const st = g(['status', '--porcelain']);
  if (st.error) return [{ status: 'WARN', name: 'bank', detail: `${bank}: git failed: ${st.error.message}` }];
  const dirty = (st.stdout ?? '').trim() ? 'dirty' : 'clean';
  const ab = g(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']); const [ahead, behind] = (ab.stdout ?? '').trim().split(/\s+/);
  const out: Check[] = [{ status: 'PASS', name: 'bank', detail: `${bank}: ${dirty}, ${ab.status === 0 ? `ahead ${ahead} behind ${behind}` : 'no upstream yet'}` }];
  const remote = (g(['remote']).stdout ?? '').split('\n')[0].trim();
  if (!remote) out.push({ status: 'INFO', name: 'bank-remote', detail: 'no remote configured; kb sync stops at no-remote' });
  else { const ls = g(['ls-remote', '-q', remote], 10_000); out.push(ls.status === 0 ? { status: 'PASS', name: 'bank-remote', detail: `${remote} reachable (${(g(['remote', 'get-url', remote]).stdout ?? '').trim()})` } : { status: 'WARN', name: 'bank-remote', detail: `${remote} unreachable: ${(ls.error?.message || ls.stderr || `exit ${ls.status}`).trim()}` }); }
  return out;
}
/** DESIGN §7: kb.sqlite size and row counts per kind, pending merges, last sync result and time. */
function indexChecks(): Check[] {
  const file = path.join(paths.stateDir(), 'kb.sqlite'), at = paths.config().lastSyncAt ?? 'unknown time';
  if (!existsSync(file)) return [{ status: 'INFO', name: 'index', detail: 'no kb.sqlite yet (kb init builds it)' }, { status: 'INFO', name: 'last-sync', detail: 'never' }];
  let db; try { db = openDb(file); } catch (e: any) { return [{ status: 'FAIL', name: 'index', detail: `${file}: ${e?.message ?? e}` }]; }
  try {
    const counts = (db.sql.prepare('SELECT kind, COUNT(*) AS n FROM note WHERE deleted_at IS NULL GROUP BY kind ORDER BY kind').all() as { kind: string; n: number }[]).map((r) => `${r.kind} ${r.n}`).join(', ') || 'no notes';
    const pending = (db.sql.prepare('SELECT COUNT(*) AS n FROM pending_merge WHERE resolved IS NULL').get() as { n: number }).n;
    const result = (db.sql.prepare("SELECT value FROM meta WHERE key='lastSyncResult'").get() as { value: string } | undefined)?.value;
    return [
      { status: 'INFO', name: 'index', detail: `${file} ${(statSync(file).size / 1048576).toFixed(1)} MB: ${counts}` },
      { status: 'INFO', name: 'pending-merges', detail: pending ? `${pending} awaiting review (kb concepts review)` : 'none' },
      !result ? { status: 'INFO', name: 'last-sync', detail: 'never' }
        : { status: result.startsWith('failed') ? 'WARN' : result === 'ok' ? 'PASS' : 'INFO', name: 'last-sync', detail: `${result} at ${at}${result.includes('rebase conflict') ? ` — resolve with git in ${paths.bankDir()}, then kb sync` : ''}` },
    ];
  } finally { db.sql.close(); }
}
/** DESIGN §7 (v1.8): the compaction window in force per configured model and for every other model, as Claude Code 2.1.336 resolves it
 *  (compact-window.ts). The v1.7 check read the top-level key alone and reported PASS on 333000 while ten per-model "auto" entries
 *  replaced it for every model in use. PASS on 400000 or "auto" (the documented 400K); WARN on a lower number and on each setting that
 *  lowers or removes the threshold whatever the window says. Models that resolve alike share a line. */
export function windowChecks(settings: any, env: Record<string, string | undefined> = {}): Check[] {
  const out: Check[] = [], groups = new Map<string, { r: Resolved; who: string[] }>();
  const models = settings?.modelSettings && typeof settings.modelSettings === 'object' && !Array.isArray(settings.modelSettings) ? Object.keys(settings.modelSettings) : [];
  const add = (who: string, model?: string) => { const r = resolveWindow(settings, env, model), k = `${r.window}|${r.source}`; (groups.get(k) ?? groups.set(k, { r, who: [] }).get(k)!).who.push(who); };
  for (const m of models) add(m, m); add(models.length ? 'every other model' : 'every model');
  const from = { env: 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', model: 'its modelSettings entry', top: 'top-level autoCompactWindow', default: 'no setting, Claude Code\'s default' };
  for (const { r, who } of groups.values()) {
    const detail = `${who.join(', ')}: ${describeWindow(r.window)} from ${from[r.source]}`;
    if (r.window === 'auto' || r.window === AUTO_COMPACT_WINDOW) out.push({ status: 'PASS', name: 'compact-window', detail });
    else if (r.window < AUTO_COMPACT_WINDOW) out.push({ status: 'WARN', name: 'compact-window', detail: `${detail}; below ${AUTO_COMPACT_WINDOW} (run \`kb setup\`${r.source === 'model' ? '; a per-model number that is not an older optimus value is left alone, `kb setup --pin` overwrites it' : ''})` });
    else out.push({ status: 'INFO', name: 'compact-window', detail: `${detail}; above the ${AUTO_COMPACT_WINDOW} optimus asks for` });
  }
  const senv = settings?.env && typeof settings.env === 'object' ? settings.env : {}, envOf = (k: string): string | undefined => env[k] ?? (senv[k] === undefined ? undefined : String(senv[k]));
  const on = (v: string | undefined) => v !== undefined && !/^(|0|false|no|off)$/i.test(v.trim());
  const warn = (detail: string) => out.push({ status: 'WARN', name: 'compact-override', detail });
  const n = out.length;
  if (envOf('CLAUDE_CODE_AUTO_COMPACT_WINDOW') !== undefined) warn(`CLAUDE_CODE_AUTO_COMPACT_WINDOW=${envOf('CLAUDE_CODE_AUTO_COMPACT_WINDOW')} is set: it beats every autoCompactWindow in settings.json`);
  if (on(envOf('CLAUDE_CODE_DISABLE_1M_CONTEXT'))) warn('CLAUDE_CODE_DISABLE_1M_CONTEXT is set: sessions are held at 200K and no window above that applies');
  if (envOf('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE') !== undefined) warn(`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=${envOf('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE')} is set: compaction starts at that percentage of the window, never later than the window's own point`);
  if (settings?.autoCompactEnabled === false) warn('autoCompactEnabled is false: nothing compacts until /compact or the model\'s hard limit');
  for (const k of ['DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT']) if (on(envOf(k))) warn(`${k} is set: automatic compaction is off`);
  if (out.length === n) out.push({ status: 'PASS', name: 'compact-override', detail: 'no environment variable or setting overrides the window' });
  return out;
}
/** What the window measures to: the documented 400K for "auto" is served to the client, not read from the binary, and no compaction had
 *  been logged under 2.1.336 when v1.8 was written. INFO only: a low median is a reason to look (`kb setup --pin`), not a failed check. */
export function compactionObservedCheck(projectsRoot: string, opts: { budgetMs?: number; now?: number; minVersion?: string } = {}): Check {
  const minVersion = opts.minVersion ?? WINDOW_RULES_SINCE, seen = observedCompactions(projectsRoot, { ...opts, minVersion });
  return { status: 'INFO', name: 'compaction-observed', detail: seen.length
    ? `median ${kTokens(median(seen))} tokens before the last ${seen.length} threshold compaction${seen.length === 1 ? '' : 's'} in main sessions under Claude Code >= ${minVersion} (range ${kTokens(Math.min(...seen))} to ${kTokens(Math.max(...seen))}; a ${kTokens(AUTO_DOCUMENTED_WINDOW)} window compacts near ${kTokens(compactPoint(AUTO_DOCUMENTED_WINDOW))})`
    : `none yet under ${minVersion} (main sessions of the last 14 days, auto and not precomputed)` };
}
/** The event log (log.sqlite), read-only and without src/log: size on disk, rows, newest event. Its absence is normal before the first
 *  `kb log index`. WARN above 20 GB: the text of every session is stored, and nothing prunes it unless `log.retainDays` or `kb log prune` does. */
export function eventLogCheck(file = paths.logDb()): Check {
  if (!existsSync(file)) return { status: 'INFO', name: 'event-log', detail: 'no log.sqlite yet (kb log index builds it)' };
  const bytes = [file, `${file}-wal`].reduce((n, f) => { try { return n + statSync(f).size; } catch { return n; } }, 0), size = bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : `${(bytes / 1048576).toFixed(1)} MB`;
  let db: any;
  try {
    db = new (loadSqlite().DatabaseSync)(file, { readOnly: true }); db.exec('PRAGMA busy_timeout=2000');
    const r = db.prepare('SELECT COUNT(*) AS n, MAX(ts) AS newest FROM events').get() as { n: number; newest: string | null };
    const big = bytes > 20 * 1073741824;
    return { status: big ? 'WARN' : 'INFO', name: 'event-log', detail: `${file} ${size}, ${r.n} events, newest ${r.newest ?? 'none'}${big ? ' (above 20 GB: kb log prune --before <date> removes old sessions)' : ''}` };
  } catch (e: any) { return { status: 'INFO', name: 'event-log', detail: `${file} ${size}, not readable yet: ${e?.message ?? e}` }; }
  finally { try { db?.close(); } catch {} }
}
/** The ceiling a Bash call's `timeout` is clamped to. Claude Code's default is ten minutes; `kb setup` writes two hours into the settings env. */
export function bashTimeoutCheck(settings: any): Check {
  const v = settings?.env && typeof settings.env === 'object' ? settings.env.BASH_MAX_TIMEOUT_MS : undefined;
  return { status: 'INFO', name: 'bash-timeout', detail: v === undefined ? '600000 default (BASH_MAX_TIMEOUT_MS unset in settings.json env; kb setup sets 7200000)' : `BASH_MAX_TIMEOUT_MS ${v} in settings.json env${/^\d+$/.test(String(v)) ? ` (${Math.round(Number(v) / 60000)} minutes)` : ''}` };
}
const matchesAgent = (matcher: unknown) => { if (matcher === undefined || matcher === '' || matcher === '*') return true; try { return new RegExp(`^(?:${matcher})$`).test('Agent'); } catch { return matcher === 'Agent'; } };
export function doctorChecks(home: string): Check[] {
  const out: Check[] = [];
  out.push({ status: 'INFO', name: 'node', detail: `${process.version} (>= 24.4 required)` });
  out.push(fts5Probe());
  const git = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
  out.push(git.status === 0 ? { status: 'PASS', name: 'git', detail: git.stdout.trim() } : { status: 'FAIL', name: 'git', detail: 'git not found on PATH' });
  const kb = loadProjectConfig(process.cwd());
  out.push(kb ? { status: 'PASS', name: 'kb-json', detail: `project ${kb.project_id} (domain ${kb.domain})` } : { status: 'WARN', name: 'kb-json', detail: `no valid .kb.json in ${process.cwd()} (missing project_id or domain): run kb project init` });
  out.push(...bankChecks(), ...indexChecks());
  const state = paths.stateDir();
  try { const probe = path.join(state, `.doctor-${process.pid}`); writeFileSync(probe, 'ok'); unlinkSync(probe); out.push({ status: 'PASS', name: 'state-dir', detail: `${state} writable` }); }
  catch (e: any) { out.push({ status: 'FAIL', name: 'state-dir', detail: `${state} not writable: ${e?.message ?? e}` }); }
  const blobs = readdirSync(paths.blobsDir()).filter((f) => f.length === 64).map((f) => statSync(path.join(paths.blobsDir(), f)));
  const bytes = blobs.reduce((n, s) => n + s.size, 0); const oldest = blobs.length ? new Date(Math.min(...blobs.map((s) => s.mtimeMs))).toISOString() : 'none';
  out.push({ status: 'INFO', name: 'blobs', detail: `${blobs.length} blobs, ${(bytes / 1048576).toFixed(1)} MB, oldest ${oldest}` });
  const sessionsDir = path.join(state, 'sessions');
  out.push({ status: 'INFO', name: 'sessions', detail: `${existsSync(sessionsDir) ? readdirSync(sessionsDir).length : 0} session dirs` });
  const settings = readJsonFile(path.join(home, '.claude', 'settings.json')) ?? {};
  out.push(...windowChecks(settings, process.env), compactionObservedCheck(claudeProjectsRoot(home)), eventLogCheck(), bashTimeoutCheck(settings));
  const enabled: Record<string, boolean> = settings.enabledPlugins ?? {}; const installed = installedPlugins(home);
  const ours = installed.filter((p) => p.name.startsWith('optimus@'));
  const live = ours.find((p) => enabled[p.name] && existsSync(path.join(p.installPath, 'hooks', 'hooks.json')) && existsSync(path.join(p.installPath, 'dist', 'hook.js')));
  out.push(live ? { status: 'PASS', name: 'hooks', detail: `${live.name} hooks present in ${live.installPath}` } : { status: 'WARN', name: 'hooks', detail: ours.length ? `${ours[0].name} installed but not enabled or ${ours[0].installPath} lacks hooks/hooks.json + dist/hook.js` : 'optimus plugin not installed in the plugin cache' });
  const collisions: string[] = [];
  for (const p of installed) {
    if (!enabled[p.name] || p.name.startsWith('optimus@')) continue;
    const hooks = readJsonFile(path.join(p.installPath, 'hooks', 'hooks.json'))?.hooks ?? {};
    if ((hooks.PreToolUse ?? []).some((e: any) => matchesAgent(e?.matcher))) collisions.push(`${p.name}: PreToolUse matcher covers Agent`);
    if ((hooks.SubagentStart ?? []).length) collisions.push(`${p.name}: SubagentStart hook`);
  }
  if (collisions.length) for (const c of collisions) out.push({ status: 'WARN', name: 'collision', detail: c });
  else out.push({ status: 'PASS', name: 'collision', detail: 'no other enabled plugin hooks PreToolUse Agent or SubagentStart' });
  return out;
}
/** DESIGN §7 `--live`: PASS/FAIL per behaviour the plugin depends on, measured on this machine. */
function liveChecks(r: LiveResult): Check[] {
  const pf = (ok: boolean, name: string, pass: string, fail: string): Check => ({ status: ok ? 'PASS' : 'FAIL', name, detail: ok ? pass : fail });
  return [
    pf(r.postToolUseReplaced, 'live:offload', 'PostToolUse replaced the 24K-char `seq 1 5000` output with the head+tail placeholder', 'placeholder not found in the Bash tool result (see log)'),
    pf(r.subagentBriefSeen, 'live:subagent', 'subagent echoed the SubagentStart brief', 'subagent reply did not carry the SubagentStart brief (see log)'),
    pf(r.capTruncates, 'live:10k-cap', '12,000-char SessionStart brief: head marker seen, tail marker lost; fit-by-measure stays mandatory', 'cap behaviour differs from DESIGN §1 rule 5 (see log)'),
    { status: 'INFO', name: 'live:wall', detail: `${(r.wallMs / 1000).toFixed(1)} s for two headless claude-haiku-5-5 runs` },
  ];
}
export function doctor(home: string, opts: { baseline?: boolean; live?: boolean } = {}): number {
  const checks = doctorChecks(home);
  const print = (c: Check) => process.stdout.write(`${c.status.padEnd(4)}  ${c.name.padEnd(18)} ${c.detail}\n`);
  for (const c of checks) print(c);
  if (opts.live) {
    const v = spawnSync('claude', ['--version'], { encoding: 'utf8', windowsHide: true });
    process.stdout.write('\n');
    if (v.status !== 0) { const c: Check = { status: 'FAIL', name: 'live:claude', detail: `claude --version failed (${v.error?.message ?? `exit ${v.status}`}); live test skipped` }; checks.push(c); print(c); }
    else {
      print({ status: 'INFO', name: 'live:claude', detail: (v.stdout ?? '').trim() });
      process.stdout.write(`live marker test (two headless runs, about two minutes)...\n`);
      const r = runLiveTest(); const live = liveChecks(r); checks.push(...live);
      for (const c of live) print(c);
      process.stdout.write(`${live.some((c) => c.status === 'FAIL') ? r.log : r.log.split('\n')[0]}\n`);
    }
  }
  if (opts.baseline) {
    const dir = path.join(home, '.claude', 'projects');
    if (!existsSync(dir)) process.stdout.write(`\nbaseline: ${dir} not found\n`);
    else { const b = computeBaseline(dir); const k = (n: number) => `${Math.round(n / 1000)}K`;
      process.stdout.write(`\nbaseline (${dir})\n  sessions        ${b.sessions}\n  turns           ${b.turns}\n  context p50     ${k(b.p50)}\n  context p90     ${k(b.p90)}\n  context p99     ${k(b.p99)}\n  context max     ${k(b.max)}\n  compactions     ${b.compactions}\n  cache-read share ${(b.cacheReadShare * 100).toFixed(1)}%\n`); }
  }
  return checks.some((c) => c.status === 'FAIL') ? 1 : 0;
}
