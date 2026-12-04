import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-')); process.env.OPTIMUS_BANK = mkdtempSync(path.join(tmpdir(), 'bank-'));
const root = mkdtempSync(path.join(tmpdir(), 'projects-')); process.env.OPTIMUS_CLAUDE_PROJECTS = root;
for (const k of ['CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', 'DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT']) delete process.env[k];
const { windowChecks, compactionObservedCheck, eventLogCheck, bashTimeoutCheck, doctorChecks } = await import('../../src/cli/doctor.js');
const { loadSqlite } = await import('../../src/kb/db.js');
const { paths } = await import('../../src/lib/paths.js');
const line = (c: { status: string; name: string; detail: string }) => `${c.status} ${c.name} ${c.detail}`;

test('the window check reports what is in force per model: the v1.7 check passed a top-level number that ten "auto" entries replaced', () => {
  const owner = { autoCompactWindow: 333000, modelSettings: { 'claude-opus-5-5': { autoCompactWindow: 'auto' }, 'claude-fable-5-2': { autoCompactWindow: 'auto' } } };
  assert.deepEqual(windowChecks(owner, {}).map(line), [
    'PASS compact-window claude-opus-5-5, claude-fable-5-2: auto (400K documented) window (compacts ~367K) from its modelSettings entry',
    'WARN compact-window every other model: 333K window (compacts ~300K) from top-level autoCompactWindow; below 400000 (run `kb setup`)',
    'PASS compact-override no environment variable or setting overrides the window',
  ]);
  assert.deepEqual(windowChecks({ autoCompactWindow: 400000 }, {}).map(line).slice(0, 1), ['PASS compact-window every model: 400K window (compacts ~367K) from top-level autoCompactWindow']);
  assert.match(line(windowChecks({}, {})[0]), /^PASS compact-window every model: auto .* from no setting, Claude Code's default$/);
});
test('a lower per-model number warns and names --pin; a higher one is information', () => {
  const c = windowChecks({ autoCompactWindow: 400000, modelSettings: { low: { autoCompactWindow: 250000 }, high: { autoCompactWindow: 600000 } } }, {});
  assert.match(line(c[0]), /^WARN compact-window low: 250K window \(compacts ~217K\) from its modelSettings entry; below 400000 .*kb setup --pin/);
  assert.match(line(c[1]), /^INFO compact-window high: 600K window .* above the 400000 optimus asks for$/);
  assert.match(line(c[2]), /^PASS compact-window every other model: 400K/);
});
test('each override warns: the env window, the 1M switch, the percentage, autoCompactEnabled false, the disable switches (process env or settings env)', () => {
  const c = windowChecks({ autoCompactWindow: 400000, autoCompactEnabled: false, env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: 80, DISABLE_AUTO_COMPACT: '1' } }, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k', CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', DISABLE_COMPACT: '0' });
  assert.match(line(c[0]), /^WARN compact-window every model: 200K window \(compacts ~167K\) from CLAUDE_CODE_AUTO_COMPACT_WINDOW; below 400000/);
  const warns = c.filter((x) => x.name === 'compact-override'); assert.ok(warns.every((x) => x.status === 'WARN'));
  assert.deepEqual(warns.map((x) => x.detail.split(/[ =]/)[0]), ['CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', 'autoCompactEnabled', 'DISABLE_AUTO_COMPACT']);
});
const boundary = (pre: number, extra: object = {}, version = '2.1.336') => JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: `b${pre}`, compactMetadata: { trigger: 'auto', preTokens: pre, ...extra }, version });
test('compaction-observed: the median of the threshold compactions under this Claude Code, or "none yet"', () => {
  assert.deepEqual(compactionObservedCheck(root), { status: 'INFO', name: 'compaction-observed', detail: 'none yet under 2.1.336 (main sessions of the last 14 days, auto and not precomputed)' });
  const pd = path.join(root, 'C--proj'); mkdirSync(pd);
  writeFileSync(path.join(pd, 's1.jsonl'), [boundary(301000, {}, '2.1.332'), boundary(360000), boundary(240000, { precomputed: true }), boundary(366000), boundary(368000)].join('\n') + '\n');
  assert.equal(line(compactionObservedCheck(root)), 'INFO compaction-observed median 366K tokens before the last 3 threshold compactions in main sessions under Claude Code >= 2.1.336 (range 360K to 368K; a 400K window compacts near 367K)');
});
test('event-log: absent, unreadable and present are all information; nothing is written to it', () => {
  assert.deepEqual(eventLogCheck(), { status: 'INFO', name: 'event-log', detail: 'no log.sqlite yet (kb log index builds it)' });
  const file = paths.logDb(); writeFileSync(file, 'not a database');
  assert.match(line(eventLogCheck()), /^INFO event-log .*log\.sqlite 0\.0 MB, not readable yet: /);
  const other = path.join(mkdtempSync(path.join(tmpdir(), 'log-')), 'log.sqlite'); const db = new (loadSqlite().DatabaseSync)(other);
  db.exec("CREATE TABLE events(id INTEGER PRIMARY KEY, ts TEXT, text TEXT); INSERT INTO events(ts, text) VALUES ('2026-12-01T00:00:00Z','a'), ('2026-12-03T09:00:00Z','b'), (NULL,'c')"); db.close();
  assert.match(line(eventLogCheck(other)), /^INFO event-log .*log\.sqlite 0\.0 MB, 3 events, newest 2026-12-03T09:00:00Z$/);
  const empty = path.join(mkdtempSync(path.join(tmpdir(), 'log-')), 'log.sqlite'); const db2 = new (loadSqlite().DatabaseSync)(empty); db2.exec('CREATE TABLE other(x)'); db2.close();
  assert.match(line(eventLogCheck(empty)), /not readable yet: .*events/);
});
test('bash-timeout: the settings env value, or the 600000 default', () => {
  assert.equal(line(bashTimeoutCheck({})), 'INFO bash-timeout 600000 default (BASH_MAX_TIMEOUT_MS unset in settings.json env; kb setup sets 7200000)');
  assert.equal(line(bashTimeoutCheck({ env: { BASH_MAX_TIMEOUT_MS: '7200000' } })), 'INFO bash-timeout BASH_MAX_TIMEOUT_MS 7200000 in settings.json env (120 minutes)');
});
test('doctorChecks carries the new lines and no longer the single top-level check', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'home ')); mkdirSync(path.join(home, '.claude'));
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ autoCompactWindow: 400000, modelSettings: { 'claude-fable-5-2': { autoCompactWindow: 'auto' } }, env: { BASH_MAX_TIMEOUT_MS: '7200000' } }));
  const names = doctorChecks(home).map((c) => c.name);
  for (const n of ['compact-window', 'compact-override', 'compaction-observed', 'event-log', 'bash-timeout']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('autoCompactWindow'));
  assert.equal(names.filter((n) => n === 'compact-window').length, 2);
});
