import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { sandbox, user, assistant, toolUse, toolResult, title, mainFile, subagentFile, write, append, munge, io, setClock } from './fixture.js';
const sb = sandbox();
const { runLog } = await import('../../src/log/cli.js');
const { ftsQuery, checkSelect } = await import('../../src/log/query.js');
const { openLogDb } = await import('../../src/log/db.js');
const { paths } = await import('../../src/lib/paths.js');

// Two projects: alpha (registered, the cwd of most runs) and beta. Alpha also has a session started in a subfolder, whose Claude project
// directory is a different, longer name, and a sibling folder `alpha-notes` whose directory name shares alpha's prefix.
const A1 = 'a1a1a1a1-0000-4000-8000-000000000001', A2 = 'a2a2a2a2-0000-4000-8000-000000000002', B1 = 'b1b1b1b1-0000-4000-8000-000000000003', N1 = 'c1c1c1c1-0000-4000-8000-000000000004';
const beta = path.join(path.dirname(sb.work), 'beta'), sibling = path.join(path.dirname(sb.work), 'alpha-notes'), sub = path.join(sb.work, 'packages', 'core');
for (const d of [beta, sibling, sub]) mkdirSync(d, { recursive: true });
const a = { sessionId: A1, cwd: sb.work }, agent = { ...a, agentId: 'agent0001xyz' };
setClock('2026-11-20T10:00:00.000Z');
const e = {
  ask: user(a, 'why does the quokka flake on windows'),
  dense: assistant(a, 'quokka quokka quokka: the lock file'),
  sparse: assistant(a, `${'filler words about nothing in particular. '.repeat(60)} one quokka here`),
  use: toolUse(a, 'Bash', { command: 'npm test -- quokka' }, 'toolu_q'),
  res: toolResult(a, 'toolu_q', 'FAIL tests/quokka.test.ts\nError: EPERM: operation not permitted, rename C:\\Users\\x\\a.tmp'),
  wide: toolResult(a, 'toolu_q', `wide ${'w'.repeat(900)}\nsecond line`),
  late: (setClock('2026-11-25T09:00:00.000Z'), assistant(a, 'late quokka note after the fix')),
};
write(mainFile(sb, A1), [title(A1, 'Quokka flake'), e.ask, e.dense, e.sparse, e.use, e.res, e.wide, e.late]);
const agentHit = assistant(agent, 'the subagent saw the quokka too');
write(subagentFile(sb, A1, 'agent0001xyz'), [agentHit]);
const inSub = user({ sessionId: A2, cwd: sub }, 'quokka from the packages/core folder');
write(mainFile(sb, A2, munge(sub)), [inSub]);
write(mainFile(sb, B1, munge(beta)), [user({ sessionId: B1, cwd: beta }, 'beta project quokka sighting')]);
write(mainFile(sb, N1, munge(sibling)), [user({ sessionId: N1, cwd: sibling }, 'sibling folder quokka')]);

const run = (argv: string[], cwd = sb.work) => { const o = io(cwd); const code = runLog(argv, o.io); return { code, out: o.out, err: o.err, lines: o.out.split('\n').filter(Boolean) }; };
const ref = (uuid: string) => { const db = openLogDb(); try { return 'e' + (db.prepare('SELECT id FROM events WHERE uuid=?').get(uuid) as { id: number }).id; } finally { db.close(); } };

test('a query builds the index for this project first, then answers; the other project waits for its own catch-up', () => {
  assert.equal(existsSync(paths.logDb()), false);
  const r = run(['search', 'quokka']); assert.equal(r.code, 0, r.err);
  assert.ok(r.lines.length >= 5);
  assert.equal(run(['search', 'quokka', '--all']).lines.some((l) => l.includes('beta project')), false, 'beta is not indexed by a query run in alpha');
  assert.equal(run(['index', '--all']).code, 0);
});

test('search: ranked by bm25, one line per hit, scoped to here by default', () => {
  const r = run(['search', 'quokka']);
  assert.match(r.lines[0], new RegExp(`^${ref(e.dense.uuid)}  \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z  a1a1a1a1  assistant  quokka quokka quokka: the lock file$`), 'the densest short text ranks first');
  assert.ok(r.lines.findIndex((l) => l.startsWith(ref(e.sparse.uuid) + ' ')) > 0);
  assert.ok(r.lines.some((l) => l.includes('  a1a1a1a1/agent000  assistant  the subagent saw')), "a subagent's hit shows session/agent");
  assert.ok(r.lines.some((l) => l.includes('  tool_use/Bash  ')));
  assert.ok(r.lines.some((l) => l.includes('packages/core folder')), 'a session started in a subfolder of the project is here');
  assert.ok(!r.out.includes('beta project') && !r.out.includes('sibling folder'), 'another project, and a sibling whose directory name shares the prefix, are not');
  assert.ok(r.lines.every((l) => l.split('  ').slice(4).join('  ').length <= 200));
});
test('search: --all, --session, --role, --tool, --since, --limit, --json, and scopes from another folder', () => {
  const allHits = run(['search', 'quokka', '--all']); assert.ok(allHits.out.includes('beta project') && allHits.out.includes('sibling folder'));
  assert.deepEqual(run(['search', 'quokka'], beta).lines.map((l) => l.split('  ')[2]), ['b1b1b1b1']);
  assert.deepEqual(run(['search', 'quokka', '--session', 'b1b1b1b1']).lines.length, 1);
  assert.equal(run(['search', 'quokka', '--session', A2]).lines.length, 1);
  assert.ok(run(['search', 'quokka', '--role', 'tool_use']).lines.every((l) => l.includes('  tool_use/Bash  ')));
  assert.equal(run(['search', 'EPERM', '--tool', 'Bash', '--role', 'tool_result']).lines.length, 1);
  assert.equal(run(['search', 'EPERM', '--tool', 'Grep']).out, '0 hits in this project (--all searches every session)\n');
  assert.deepEqual(run(['search', 'quokka', '--since', '2026-11-25']).lines.map((l) => l.split('  ')[0]).sort(), [ref(e.late.uuid), ref(agentHit.uuid), ref(inSub.uuid)].sort());
  assert.equal(run(['search', 'quokka', '--since', '2026-11-25T09:00:00Z', '--role', 'assistant', '--session', A1]).lines.length, 2);
  assert.equal(run(['search', 'quokka', '--limit', '2']).lines.length, 2);
  const j = JSON.parse(run(['search', 'quokka', '--json', '--limit', '1']).out); assert.equal(j[0].ref, ref(e.dense.uuid)); assert.equal(j[0].session_id, A1);
  assert.equal(run(['search', 'quokka', '--here', '--all']).code, 1);
  assert.equal(run(['search', 'quokka', '--role', 'robot']).code, 1);
  assert.equal(run(['search', 'quokka', '--frobnicate']).code, 1, 'a mistyped option is an error, not a search word');
  assert.equal(run(['search']).code, 2);
});
test('search: every word is quoted, so punctuation never throws', () => {
  assert.equal(ftsQuery(['tests/quokka.test.ts', 'a"b', '(', 'NOT', 'quok*']), '"tests/quokka.test.ts" "a""b" "NOT" "quok"*');
  for (const words of [['tests/quokka.test.ts'], ['C:\\Users\\x\\a.tmp'], ['"EPERM:'], ['(', ')', '*', '"'], ['AND', 'OR', 'NOT'], ['col:umn', '-x', '^y']]) { const r = run(['search', '--no-index', '--', ...words]); assert.equal(r.code, 0, `${words.join(' ')}: ${r.err}`); }
  assert.equal(run(['search', 'tests/quokka.test.ts']).lines.length, 1);
  assert.equal(run(['search', 'C:\\Users\\x\\a.tmp']).lines.length, 1);
  assert.equal(run(['search', 'quok*', '--role', 'user', '--all']).lines.length, 4, 'a trailing * is a prefix query');
});

test('read: the event with its neighbours in file order, by e<id> or uuid, under a character budget', () => {
  const r = run(['read', ref(e.use.uuid), '--before', '1', '--after', '2']); assert.equal(r.code, 0, r.err);
  const heads = r.lines.filter((l) => /^(>>|--) e\d+  /.test(l));
  assert.deepEqual(heads.map((l) => l.split('  ')[0]), [`-- ${ref(e.sparse.uuid)}`, `>> ${ref(e.use.uuid)}`, `-- ${ref(e.res.uuid)}`, `-- ${ref(e.wide.uuid)}`]);
  assert.ok(r.out.includes('{"command":"npm test -- quokka"}')); assert.ok(r.out.includes('Error: EPERM: operation not permitted, rename C:\\Users\\x\\a.tmp'), 'verbatim, line breaks kept');
  assert.equal(run(['read', e.use.uuid, '--before', '1', '--after', '2']).out, r.out);
  assert.equal(run(['read', ref(e.ask.uuid), '--before', '5', '--after', '0']).lines.filter((l) => /^(>>|--) e\d+  /.test(l)).length, 1, 'nothing before the first event of the file');
  const cut = run(['read', ref(e.sparse.uuid), '--before', '0', '--after', '0', '--max-chars', '600']);
  assert.match(cut.out, /…\[1,9\d\d more chars: log read e\d+ --before 0 --after 0 --max-chars \d+\]/);
  const agentWindow = run(['read', ref(agentHit.uuid)]); assert.equal(agentWindow.lines.filter((l) => /^(>>|--) e\d+  /.test(l)).length, 1, "a subagent's file is its own window");
  assert.equal(run(['read', 'e999999']).code, 1); assert.equal(run(['read']).code, 2);
});

test('sql: one SELECT or WITH on a read-only connection; writes, pragmas and second statements are refused', () => {
  const n = () => Number(run(['sql', 'SELECT count(*) AS n FROM events', '--no-index']).lines[1]);
  const before = n(); assert.ok(before >= 9);
  const r = run(['sql', "SELECT role, count(*) n FROM events WHERE session_id LIKE 'a1a1%' GROUP BY role ORDER BY role"]);
  assert.equal(r.lines[0], 'role\tn'); assert.ok(r.lines.includes('tool_result\t2'));
  assert.equal(run(['sql', "WITH t AS (SELECT text FROM events WHERE text LIKE '%;%') SELECT count(*) FROM t;"]).code, 0, 'a semicolon inside a string, and a trailing one, are fine');
  assert.equal(run(['sql', "SELECT replace(text, 'quokka', 'Q') FROM events LIMIT 1"]).code, 0);
  for (const bad of ['DELETE FROM events', 'PRAGMA journal_mode=DELETE', 'SELECT 1; DROP TABLE events', 'WITH x AS (SELECT 1) DELETE FROM events', "UPDATE events SET text='x'", 'ATTACH DATABASE \'x.db\' AS x', "INSERT INTO meta VALUES('a','b')", '-- hi\n', 'VACUUM']) {
    const b = run(['sql', bad]); assert.equal(b.code, 1, bad); assert.match(b.err, /^kb log: /);
  }
  assert.equal(checkSelect('SELECT 1; DROP TABLE events'), 'one statement only'); assert.match(checkSelect('PRAGMA user_version')!, /only SELECT/);
  assert.equal(n(), before, 'nothing was written');
  // Cells are cut to 300 chars and kept on one line unless --full.
  const wide = run(['sql', `SELECT text FROM events WHERE uuid='${e.wide.uuid}'`]); assert.match(wide.lines[1], /^wide w{295}…\[\+\d+\]$/); assert.equal(wide.lines.length, 2);
  const full = run(['sql', `SELECT text FROM events WHERE uuid='${e.wide.uuid}'`, '--full']); assert.ok(full.out.includes('w'.repeat(900) + '\nsecond line'));
  const lim = run(['sql', 'SELECT id FROM events', '--limit', '3']); assert.equal(lim.lines.length, 4); assert.match(lim.err, /first 3 rows/);
});

test('sessions, stats, schema', () => {
  const s = run(['sessions']); assert.equal(s.code, 0);
  assert.equal(s.lines.length, 2); assert.ok(s.lines[0].startsWith(A2), 'newest first'); assert.match(s.lines[1], new RegExp(`^${A1}  2026-11-20T\\S+ → 2026-11-25T\\S+  8 events  Quokka flake  \\(`));
  assert.equal(run(['sessions', '--all']).lines.length, 4);
  assert.deepEqual(run(['sessions', '--all', '--since', '2026-11-25', '--limit', '1']).lines.map((l) => l.slice(0, 8)), [N1.slice(0, 8)]); // the sibling was written last; newest first
  const st = run(['stats']); assert.match(st.out, /files: 5 indexed, 5 on disk, 0 not fully indexed\nevents: 11 in 4 sessions, [\d,]+ chars of text\noldest: 2026-11-20T/);
  append(mainFile(sb, B1, munge(beta)), [user({ sessionId: B1, cwd: beta }, 'not yet indexed')]);
  assert.match(run(['stats']).out, /1 not fully indexed/, 'a query in alpha does not catch up beta');
  const sc = run(['schema']); for (const w of ['events(id, uuid, block', 'user | assistant | thinking | tool_use | tool_result | summary | boundary', 'inline | blob | persisted | dead', 'Examples:', 'events_fts MATCH']) assert.ok(sc.out.includes(w), w);
  assert.equal(run(['bogus']).code, 2); assert.match(run([]).err, /usage: kb log search/);
});

test('index: --file, --here, --all; prune: dry run, --apply, and a rescan does not bring pruned events back', () => {
  assert.match(run(['index', '--all']).out, /^log index: 1 events from 1 files in \d+ ms\n$/);
  assert.equal(run(['index', '--here', '--quiet']).out, '');
  assert.equal(run(['index', '--file', mainFile(sb, A1)]).code, 0);
  assert.equal(run(['index', '--file', path.join(sb.root, 'nope.txt')]).code, 1);
  assert.equal(run(['prune']).code, 2); assert.equal(run(['prune', '--before', 'yesterday']).code, 1);
  const dry = run(['prune', '--before', '2026-11-21']); assert.equal(dry.out, 'would prune 6 events and 0 sessions stamped before 2026-11-21; --apply deletes them\n');
  assert.equal(run(['search', 'lock', 'file', '--no-index']).lines.length, 1, 'a dry run deletes nothing');
  assert.equal(run(['prune', '--before', '2026-11-21', '--apply']).out, 'pruned 6 events and 0 sessions stamped before 2026-11-21\n');
  assert.equal(run(['search', 'lock', 'file']).out, '0 hits in this project (--all searches every session)\n', 'pruned text is gone from the FTS index too');
  assert.deepEqual(run(['search', 'quokka', '--session', A1]).lines.map((l) => l.split('  ')[0]).sort(), [ref(e.late.uuid), ref(agentHit.uuid)].sort(), 'the two stamped after the date remain');
  const db = openLogDb(); try { db.exec("INSERT INTO events_fts(events_fts, rank) VALUES('integrity-check', 1)"); } finally { db.close(); }
  // The transcript is still on disk; rewrite its head so the guard fails and the whole file is read again.
  write(mainFile(sb, A1), [{ type: 'last-prompt', leafUuid: 'new-head', sessionId: A1 }, title(A1, 'Quokka flake'), e.ask, e.dense, e.sparse, e.use, e.res, e.wide, e.late]);
  assert.match(run(['index', '--here']).out, /0 events from 1 files .* 1 rescanned from the start/);
  assert.match(run(['stats']).out, /pruned before: 2026-11-21/);
  // A prune that empties a session removes the session row.
  assert.match(run(['prune', '--before', '2027-01-01', '--apply']).out, /^pruned 6 events and 4 sessions/);
  assert.equal(run(['sessions', '--all']).out, '0 sessions\n');
});

test('log.retainDays: an index run that finishes drops what is older; unset keeps everything', () => {
  const S = 'd1d1d1d1-0000-4000-8000-000000000005', f = mainFile(sb, S);
  setClock(new Date(Date.now() - 40 * 864e5).toISOString()); const old = user({ sessionId: S, cwd: sb.work }, 'forty days old numbat');
  setClock(new Date(Date.now() - 3600e3).toISOString()); const fresh = user({ sessionId: S, cwd: sb.work }, 'fresh numbat');
  const db = openLogDb(); db.exec("DELETE FROM meta WHERE key='pruned_before'"); db.close(); // the previous test pruned to 2027
  write(f, [old, fresh]); run(['index', '--here', '--quiet']);
  assert.equal(run(['search', 'numbat', '--no-index']).lines.length, 2);
  writeFileSync(paths.configPath(), JSON.stringify({ log: { retainDays: 30 } }));
  assert.match(run(['index', '--here']).out, /; pruned 1 events older than 30 days\n$/);
  assert.deepEqual(run(['search', 'numbat', '--no-index']).lines.map((l) => l.split('  ')[0]), [ref(fresh.uuid)]);
});

test('--here from an unregistered parent folder (a home directory) is that folder only, not every project beneath it', () => {
  const home2 = path.join(path.dirname(path.dirname(sb.work)), 'home2'), gamma = path.join(home2, 'projects', 'gamma'), gsub = path.join(gamma, 'src'), scratch = path.join(home2, 'scratch');
  for (const d of [gsub, scratch]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(gamma, '.kb.json'), JSON.stringify({ project_id: 'gamma', domain: 'tooling' }));
  setClock(new Date(Date.now() - 3600e3).toISOString());
  const ids = { home: 'e1e1e1e1-0000-4000-8000-000000000011', gamma: 'e2e2e2e2-0000-4000-8000-000000000012', gsub: 'e3e3e3e3-0000-4000-8000-000000000013', scratch: 'e4e4e4e4-0000-4000-8000-000000000014' };
  const dirs = { home: home2, gamma, gsub, scratch };
  for (const k of Object.keys(ids) as (keyof typeof ids)[]) write(mainFile(sb, ids[k], munge(dirs[k])), [user({ sessionId: ids[k], cwd: dirs[k] }, `wallaby seen in ${k}`)]);
  assert.equal(run(['index', '--all', '--quiet']).code, 0);
  const sessionsOf = (cwd: string) => run(['search', 'wallaby', '--no-index'], cwd).lines.map((l) => l.split('  ')[2]).sort();
  assert.deepEqual(sessionsOf(home2), ['e1e1e1e1'], 'a registered project nested below, and another unregistered folder, are not "here"');
  assert.deepEqual(run(['sessions', '--no-index'], home2).lines.map((l) => l.slice(0, 8)), ['e1e1e1e1']);
  assert.deepEqual(sessionsOf(gamma), ['e2e2e2e2', 'e3e3e3e3'], 'a session started in a subfolder of a registered project belongs to it');
  assert.deepEqual(sessionsOf(gsub), ['e2e2e2e2', 'e3e3e3e3']);
  assert.deepEqual(sessionsOf(scratch), ['e4e4e4e4']);
  assert.equal(run(['search', 'wallaby', '--all', '--no-index']).lines.length, 4);
});
