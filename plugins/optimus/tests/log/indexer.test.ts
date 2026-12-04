import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { sandbox, user, assistant, thinking, toolUse, toolResult, boundary, summary, title, sideRecords, lines, mainFile, subagentFile, workflowFile, write, append, munge } from './fixture.js';
const sb = sandbox();
const { runIndex, classify, discover, MAX_EVENT_CHARS } = await import('../../src/log/indexer.js');
const { openLogDb } = await import('../../src/log/db.js');
const { storeBlob } = await import('../../src/offload/blobs.js');
const { buildPlaceholder } = await import('../../src/offload/placeholder.js');

const S1 = 'aaaaaaaa-1111-4111-8111-111111111111', b1 = { sessionId: S1, cwd: sb.work };
const all = <T = any>(sql: string, ...args: any[]): T[] => { const db = openLogDb(); try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); } };
const one = <T = any>(sql: string, ...args: any[]): T => all<T>(sql, ...args)[0];
const eventsOf = (uuid: string) => all('SELECT * FROM events WHERE uuid=? ORDER BY block', uuid);
const count = () => one<{ n: number }>('SELECT count(*) n FROM events').n;
/** FTS5's own check of the index against the content table: it throws when a row's text and its index entries disagree. */
const ftsConsistent = () => { const db = openLogDb(); try { db.exec("INSERT INTO events_fts(events_fts, rank) VALUES('integrity-check', 1)"); } finally { db.close(); } };

test('the three path shapes are indexed; journal.jsonl, work/** and side records are not', () => {
  const main = mainFile(sb, S1), sub = subagentFile(sb, S1, 'a1b2c3d4e5'), wf = workflowFile(sb, S1, 'run1', 'w9w9w9w9w9');
  const u = user(b1, 'first prompt about the zebra crossing'), tu = toolUse(b1, 'Bash', { command: 'ls -la' }, 'toolu_ls');
  write(main, [...sideRecords(S1), title(S1, 'Zebra work'), u, thinking(b1, 'pondering stripes'), tu, toolResult(b1, 'toolu_ls', 'total 0\nfile.txt'), boundary(b1), summary(b1, 'Summary: the zebra crossing was discussed'), assistant(b1, 'done with stripes')]);
  write(sub, [user({ ...b1, agentId: 'a1b2c3d4e5' }, 'subagent task: count giraffes'), assistant({ ...b1, agentId: 'a1b2c3d4e5' }, 'seven giraffes')]);
  write(wf, [user({ ...b1, agentId: 'w9w9w9w9w9' }, 'workflow step: weigh the hippo')]);
  writeFileSync(path.join(path.dirname(wf), 'journal.jsonl'), lines([{ type: 'launched', key: 'k', agentId: 'w9w9w9w9w9', uuid: 'journal-uuid', message: { content: 'JOURNAL_NEVER_INDEXED' } }]));
  mkdirSync(path.join(sb.root, sb.projectDir, S1, 'work'), { recursive: true });
  writeFileSync(path.join(sb.root, sb.projectDir, S1, 'work', 'data.jsonl'), lines([user(b1, 'WORK_FILE_NEVER_INDEXED')]));
  writeFileSync(path.join(path.dirname(sub), 'agent-a1b2c3d4e5.meta.json'), '{}');
  assert.equal(classify(sb.root, path.join(path.dirname(wf), 'journal.jsonl')), null);
  assert.deepEqual(discover(sb.root).map((r) => r.kind).sort(), ['main', 'subagent', 'workflow']);

  const r = runIndex({ all: true }); assert.equal(r.status, 'ok'); assert.equal(r.files, 3); assert.equal(r.badLines, 0);
  assert.deepEqual(all('SELECT kind, session_id, agent_id, project_dir FROM files ORDER BY kind').map((f) => [f.kind, f.session_id, f.agent_id, f.project_dir]),
    [['main', S1, null, sb.projectDir], ['subagent', S1, 'a1b2c3d4e5', sb.projectDir], ['workflow', S1, 'w9w9w9w9w9', sb.projectDir]]);
  assert.ok(all('SELECT path FROM files').every((f) => !f.path.includes('\\') && !path.isAbsolute(f.path)), 'paths are relative, forward slashes');
  // One row per content block, in file order, with the roles of the spec.
  const mainRows = all("SELECT role, tool, tool_use_id, model, src, text FROM events WHERE agent_id IS NULL ORDER BY line_no, block");
  assert.deepEqual(mainRows.map((e) => e.role), ['user', 'thinking', 'tool_use', 'tool_result', 'boundary', 'summary', 'assistant']);
  assert.equal(mainRows[2].tool, 'Bash'); assert.equal(mainRows[2].text, '{"command":"ls -la"}'); assert.equal(mainRows[2].model, 'claude-fable-5-2');
  assert.equal(mainRows[3].tool, 'Bash', 'a result carries the name of the tool it answers'); assert.equal(mainRows[3].tool_use_id, 'toolu_ls'); assert.equal(mainRows[3].src, 'inline');
  assert.deepEqual(JSON.parse(mainRows[4].text), { trigger: 'auto', preTokens: 301000, postTokens: 24000 });
  assert.equal(all("SELECT 1 FROM events WHERE agent_id='a1b2c3d4e5' AND session_id=?", S1).length, 2, "a subagent's events sit under the parent session");
  const text = all('SELECT text FROM events').map((e) => e.text).join('\n');
  for (const never of ['NEVER_INDEXED', 'SIGNATURE_BYTES']) assert.ok(!text.includes(never), never);
  const s = one('SELECT * FROM sessions WHERE session_id=?', S1);
  assert.equal(s.title, 'Zebra work'); assert.equal(s.cwd, sb.work); assert.equal(s.project_dir, sb.projectDir); assert.ok(s.first_ts < s.last_ts);
  // A second run with nothing new opens nothing and adds nothing.
  const again = runIndex({ all: true }); assert.equal(again.files, 0); assert.equal(again.events, 0);
  ftsConsistent();
});

test('a rewritten head makes the guard fail: the file is rescanned with no duplicates and no losses, and file order holds', () => {
  const S = 'bbbbbbbb-2222-4222-8222-222222222222', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const head = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'last-prompt', leafUuid: `leaf-${i}`, sessionId: S }));
  const e = [user(b, 'head test one'), assistant(b, 'head test two'), user(b, 'head test three')];
  write(f, [...head(4), ...e]); assert.equal(runIndex({ file: f }).events, 3);
  const order = () => all('SELECT uuid FROM events WHERE session_id=? ORDER BY file_id, line_no, block', S).map((r) => r.uuid);
  // Longer head: every byte after it moves, so the stored offset no longer follows the bytes it was taken after.
  const more = [assistant(b, 'head test four'), user(b, 'head test five')];
  write(f, [...head(7), ...e, ...more]);
  const grown = runIndex({ file: f }); assert.equal(grown.rescans, 1); assert.equal(grown.events, 2, 'only the two new entries are added');
  assert.deepEqual(order(), [...e, ...more].map((x) => x.uuid));
  // Shorter head: old rows would now sit at higher line numbers than the new entry; the rescan moves them down.
  const last = assistant(b, 'head test six');
  write(f, [...head(1), ...e, ...more, last]);
  const shrunk = runIndex({ file: f }); assert.equal(shrunk.rescans, 1); assert.equal(shrunk.events, 1);
  assert.deepEqual(order(), [...e, ...more, last].map((x) => x.uuid));
  assert.deepEqual(all('SELECT line_no FROM events WHERE session_id=? ORDER BY line_no', S).map((r) => r.line_no), [2, 3, 4, 5, 6, 7], 'line numbers are the true ones again');
  assert.equal(all('SELECT uuid, block, count(*) n FROM events GROUP BY uuid, block HAVING n > 1').length, 0);
  ftsConsistent();
});

test('a uuid written twice in one file, and copied into a forked file, is one event', () => {
  const S = 'cccccccc-3333-4333-8333-333333333333', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const a = user(b, 'duplicate walrus alpha'), c = assistant(b, 'duplicate walrus beta'), d = user(b, 'duplicate walrus gamma');
  write(f, [a, c, d, { ...a, slug: 're-appended' }, { ...c, slug: 're-appended' }]); // history re-appended in the same file (838 uuids in one real session)
  assert.equal(runIndex({ file: f }).events, 3);
  assert.deepEqual(all('SELECT line_no FROM events WHERE session_id=? ORDER BY line_no', S).map((r) => r.line_no), [1, 2, 3], 'the first occurrence keeps its place');
  const F = 'dddddddd-4444-4444-8444-444444444444', fork = mainFile(sb, F), fresh = user({ sessionId: F, cwd: sb.work }, 'forked walrus delta');
  write(fork, [{ type: 'derived-from', via: 'fork', sessionId: F }, { ...a, sessionId: F }, { ...c, sessionId: F }, fresh]); // the predecessor's uuids under the new sessionId
  assert.equal(runIndex({ file: fork }).events, 1);
  assert.equal(eventsOf(a.uuid).length, 1); assert.equal(eventsOf(a.uuid)[0].session_id, S, 'the copy does not move or double the original');
  assert.equal(eventsOf(fresh.uuid)[0].session_id, F);
});

test('raw U+2028, a NUL run, an unparseable line and a missing final newline', () => {
  const S = 'eeeeeeee-5555-4555-8555-555555555555', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const sep = user(b, 'before\u2028after the line separator\u2029end'), afterNul = assistant(b, 'entry after the NUL run'), tail = user(b, 'entry whose newline has not landed');
  assert.ok(JSON.stringify(sep).includes('\u2028'), 'the fixture line holds the raw character, as Claude Code writes it');
  writeFileSync(f, Buffer.concat([Buffer.from(lines([sep])), Buffer.alloc(187), Buffer.from(lines([afterNul])), Buffer.alloc(40), Buffer.from('\n{"uuid":"broken-entry","type":"user","message":{"content":"cut off\n'), Buffer.from(JSON.stringify(tail))]));
  const r = runIndex({ file: f }); assert.equal(r.events, 2); assert.equal(r.badLines, 1);
  assert.equal(eventsOf(sep.uuid)[0].text, 'before\u2028after the line separator\u2029end');
  assert.equal(eventsOf(afterNul.uuid)[0].text, 'entry after the NUL run');
  assert.equal(eventsOf(tail.uuid).length, 0, 'the partial line waits');
  assert.equal(runIndex({ file: f }).events, 0, 'and keeps waiting while nothing changes');
  appendFileSync(f, '\n');
  assert.equal(runIndex({ file: f }).events, 1); assert.equal(eventsOf(tail.uuid)[0].text, 'entry whose newline has not landed');
  assert.equal(eventsOf(tail.uuid)[0].line_no, 5);
});

test('an optimus placeholder is stored as the blob text; a dead one and a merely quoted one are kept as written', () => {
  const S = 'ffffffff-6666-4666-8666-666666666666', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const out = Array.from({ length: 300 }, (_, i) => `row ${i} of the armadillo census`).join('\n'), blob = storeBlob(out, { tool: 'Bash', sessionId: S });
  const ph = (seen: boolean, id16 = blob.id16) => buildPlaceholder({ text: out, chars: out.length, lines: 300, id16, seen, headLines: 30, tailLines: 15 });
  const live = toolResult(b, 'toolu_c1', ph(false)), again = toolResult(b, 'toolu_c2', ph(true)), dead = toolResult(b, 'toolu_c3', ph(false, '0123456789abcdef'));
  const quoted = toolResult(b, 'toolu_c4', `86\tthe doc says: \`…[488 lines offloaded · id ${blob.id16} · recall(id="${blob.id16}", offset=0) pages the full 41,270 chars]…\`, then the tail`);
  const foreign = toolResult(b, 'toolu_c5', ph(false).replace('row 0 of', 'ROW ZERO OF')); // the marker on its own line, but the head is not this blob's head
  write(f, [toolUse(b, 'Bash', { command: 'census' }, 'toolu_c1'), live, again, dead, quoted, foreign]);
  runIndex({ file: f });
  const get = (e: { uuid: string }) => eventsOf(e.uuid)[0];
  assert.equal(get(live).text, out); assert.equal(get(live).src, 'blob'); assert.equal(get(live).blob_id, blob.id16); assert.equal(get(live).chars, out.length); assert.equal(get(live).tool, 'Bash');
  assert.equal(get(again).text, out); assert.equal(get(again).src, 'blob');
  assert.equal(get(dead).src, 'dead'); assert.equal(get(dead).blob_id, '0123456789abcdef'); assert.ok(get(dead).text.includes('lines offloaded'));
  assert.equal(get(quoted).src, 'inline'); assert.equal(get(quoted).blob_id, null); assert.ok(get(quoted).text.startsWith('86\tthe doc says'));
  assert.equal(get(foreign).src, 'inline'); assert.ok(get(foreign).text.includes('ROW ZERO OF'));
});

test('a persisted-output result is stored as the saved file; a missing file and a path outside the projects root stay as the preview', () => {
  const S = '11111111-7777-4777-8777-777777777777', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const dir = path.join(sb.root, sb.projectDir, S, 'tool-results'); mkdirSync(dir, { recursive: true });
  const saved = path.join(dir, 'b1nglcyjx.txt'); writeFileSync(saved, 'FULL OUTPUT of the pangolin survey\n' + 'scale\n'.repeat(5000) + 'export SURVEY_TOKEN=pangolin1234567\n');
  const outside = path.join(sb.home, 'tool-results', 'private.txt'); mkdirSync(path.dirname(outside), { recursive: true }); writeFileSync(outside, 'OUTSIDE_FILE_CONTENT');
  const po = (p: string) => `<persisted-output>\nOutput too large (66.7KB). Full output saved to: ${p}\n\nPreview (first 2KB):\nFULL OUTPUT of the pangolin survey\nscale\n...\n</persisted-output>`;
  const ok = toolResult(b, 'toolu_p1', po(saved)), gone = toolResult(b, 'toolu_p2', po(path.join(dir, 'missing.txt'))), forged = toolResult(b, 'toolu_p3', po(outside));
  const arr = toolResult(b, 'toolu_p4', [{ type: 'text', text: 'part one' }, { type: 'image', source: { type: 'base64', data: 'BASE64_IMAGE_NEVER_INDEXED' } }, { type: 'tool_reference', tool_name: 'x' }, { type: 'text', text: 'part two' }]);
  write(f, [ok, gone, forged, arr]); runIndex({ file: f });
  const get = (e: { uuid: string }) => eventsOf(e.uuid)[0];
  assert.equal(get(ok).src, 'persisted'); assert.ok(get(ok).text.startsWith('FULL OUTPUT of the pangolin survey\nscale\nscale')); assert.ok(get(ok).chars > 30000);
  assert.ok(!get(ok).text.includes('pangolin1234567') && get(ok).text.includes('SURVEY_TOKEN=[REDACTED:named]'), 'a persisted file is redacted on the way in');
  assert.equal(get(gone).src, 'dead'); assert.ok(get(gone).text.startsWith('<persisted-output>'));
  assert.equal(get(forged).src, 'dead'); assert.ok(!get(forged).text.includes('OUTSIDE_FILE_CONTENT'));
  assert.equal(get(arr).text, 'part one\npart two');
});

test('every text is redacted; a field over 1M chars is scanned in windows, and one over 2M is cut with a marker', () => {
  const S = '22222222-8888-4888-8888-888888888888', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const secret = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789';
  const cmd = toolUse(b, 'Bash', { command: 'export IBKR_PASSWORD=hunter2hunter && curl -u x https://api', env: { password: 'correct-horse-9' } });
  const plain = user(b, `my key is ${secret} ok`);
  // The secret straddles the first window's end (1,000,000): only the overlap makes it whole in the second window.
  const big = user(b, 'x '.repeat(499_990) + secret + ' y'.repeat(120_000));
  const huge = user(b, 'lorem ipsum '.repeat(180_000) + secret); // 2.16M chars: the secret is beyond the cap
  write(f, [cmd, plain, big, huge]); runIndex({ file: f });
  const get = (e: { uuid: string }) => eventsOf(e.uuid)[0];
  assert.ok(!get(cmd).text.includes('hunter2hunter') && !get(cmd).text.includes('correct-horse-9'), get(cmd).text); assert.ok(get(cmd).text.includes('IBKR_PASSWORD=[REDACTED:named]'));
  assert.equal(get(plain).text, 'my key is [REDACTED:anthropic] ok');
  assert.ok(get(big).chars > 1_200_000, 'not replaced wholesale'); assert.ok(!get(big).text.includes('sk-ant-oat01')); assert.equal(get(big).text.split('[REDACTED:anthropic]').length, 2, 'redacted once');
  assert.ok(get(huge).text.length < MAX_EVENT_CHARS + 200); assert.match(get(huge).text, /…\[event text cut at 2,000,000 of 2,160,049 chars by the optimus log\]$/);
  assert.equal(all("SELECT 1 FROM events WHERE text LIKE '%sk-ant-oat01%'").length, 0);
  ftsConsistent();
});

test('one writer: a held lock means busy, a stale lock is taken over, and a budget leaves the rest pending', () => {
  const S = '33333333-9999-4999-8999-999999999999', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S), f2 = mainFile(sb, '33333333-9999-4999-8999-99999999999a');
  write(f, [user(b, 'lock test entry')]); write(f2, [user({ ...b, sessionId: '33333333-9999-4999-8999-99999999999a' }, 'lock test second file')]);
  const lock = path.join(sb.home, 'log-index.lock'); mkdirSync(lock);
  const before = count(); assert.equal(runIndex({ all: true }).status, 'busy'); assert.equal(count(), before);
  const old = Date.now() / 1000 - 11 * 60; utimesSync(lock, old, old);
  const spent = runIndex({ all: true }, { budgetMs: -1 }); assert.equal(spent.status, 'ok'); assert.equal(spent.files, 0); assert.equal(spent.pending, 2, 'a spent budget indexes nothing and says what is left');
  const r = runIndex({ all: true }); assert.equal(r.status, 'ok'); assert.equal(r.events, 2); assert.equal(r.pending, 0);
  rmSync(lock, { recursive: true, force: true });
  assert.throws(() => runIndex({ file: path.join(sb.root, sb.projectDir, S, 'work', 'x.jsonl') }), /not a transcript/);
  assert.equal(readFileSync(path.join(sb.home, 'logs', 'hooks.log'), 'utf8').includes('removed stale lock'), true);
  assert.equal(munge('C:\\Users\\Gage Bachik\\projects\\optimus'), 'C--Users-Gage-Bachik-projects-optimus');
});

test("the session's cwd is the one its main file starts with, even when an agent's file was indexed first", () => {
  const S = '55555555-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sub = subagentFile(sb, S, 'cwdagent01'), main = mainFile(sb, S), inner = path.join(sb.work, 'plugins', 'inner');
  write(sub, [user({ sessionId: S, cwd: inner, agentId: 'cwdagent01' }, 'agent working in a subfolder')]); runIndex({ file: sub });
  assert.equal(one('SELECT cwd FROM sessions WHERE session_id=?', S).cwd, inner);
  write(main, [user({ sessionId: S, cwd: sb.work }, 'main prompt'), user({ sessionId: S, cwd: inner }, 'after a cd')]); runIndex({ file: main });
  assert.equal(one('SELECT cwd FROM sessions WHERE session_id=?', S).cwd, sb.work);
  append(main, [user({ sessionId: S, cwd: inner }, 'a later chunk does not move it')]); runIndex({ file: main });
  assert.equal(one('SELECT cwd FROM sessions WHERE session_id=?', S).cwd, sb.work);
});

test('a tool_result indexed in a later run than its tool_use still gets the tool name', () => {
  const S = '44444444-aaaa-4aaa-8aaa-aaaaaaaaaaaa', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  write(f, [toolUse(b, 'Grep', { pattern: 'ocelot' }, 'toolu_late')]); runIndex({ file: f });
  const res = toolResult(b, 'toolu_late', 'src/cat.ts:3: ocelot'); append(f, [res]); runIndex({ file: f });
  assert.equal(eventsOf(res.uuid)[0].tool, 'Grep');
});

// ── review 2026-12-03 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const getRow = (e: { uuid: string }) => eventsOf(e.uuid)[0];
const census = (name: string, n = 300) => Array.from({ length: n }, (_, i) => `row ${i} of the ${name} census`).join('\n');
const phOf = (out: string, id16: string) => buildPlaceholder({ text: out, chars: out.length, lines: out.split('\n').length, id16, seen: false, headLines: 30, tailLines: 15 });

test('a result that is both harness-persisted and offloaded is stored from the saved file; without the file it is dead under the marker id', () => {
  const S = '66666666-cccc-4ccc-8ccc-cccccccccccc', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const dir = path.join(sb.root, sb.projectDir, S, 'tool-results'); mkdirSync(dir, { recursive: true });
  // What happens above Claude Code's 30,000-char Bash limit: the harness saves the whole output, the hook sees and offloads the first 30,000.
  const full = census('okapi', 2200), seen30k = full.slice(0, 30000), blob = storeBlob(seen30k, { tool: 'Bash', sessionId: S });
  assert.ok(full.length > 50000);
  const wrap = (file: string, id16: string) => `<persisted-output>\nOutput too large (${(full.length / 1024).toFixed(1)}KB). Full output saved to: ${file}\n\nPreview (first 2KB):\n${phOf(seen30k, id16).slice(0, 2000)}\n...\n</persisted-output>`;
  const saved = path.join(dir, 'okapi1.txt'); writeFileSync(saved, full);
  const both = toolResult(b, 'toolu_o1', wrap(saved, blob.id16)), noBlob = toolResult(b, 'toolu_o2', wrap(saved, 'feedfacefeedface'));
  const noFile = toolResult(b, 'toolu_o3', wrap(path.join(dir, 'gone.txt'), blob.id16)), neither = toolResult(b, 'toolu_o4', wrap(path.join(dir, 'gone.txt'), 'feedfacefeedface'));
  assert.ok(/\n…\[\d+ lines offloaded · id /.test(String(both.message.content[0].content)), 'the preview carries the offload marker');
  write(f, [both, noBlob, noFile, neither]); runIndex({ file: f });
  for (const e of [both, noBlob]) { assert.equal(getRow(e).src, 'persisted'); assert.equal(getRow(e).text, full); assert.equal(getRow(e).chars, full.length); }
  for (const [e, id] of [[noFile, blob.id16], [neither, 'feedfacefeedface']] as const) { assert.equal(getRow(e).src, 'dead'); assert.equal(getRow(e).blob_id, id); assert.ok(getRow(e).text.startsWith('<persisted-output>')); }
});

test('a blob stored after the run listed blobs/ is still found: the listing is refreshed on a miss', async () => {
  const fs = await import('node:fs'), { syncBuiltinESMExports } = await import('node:module');
  const SA = '77777777-dddd-4ddd-8ddd-dddddddddd0a', SB = '77777777-dddd-4ddd-8ddd-dddddddddd0b', fa = mainFile(sb, SA), fb = mainFile(sb, SB);
  const outA = census('tapir'), blobA = storeBlob(outA, { tool: 'Bash', sessionId: SA }), outB = census('quoll');
  const resA = toolResult({ sessionId: SA, cwd: sb.work }, 'toolu_a', phOf(outA, blobA.id16));
  const idB = createHash('sha256').update(outB, 'utf8').digest('hex'), resB = toolResult({ sessionId: SB, cwd: sb.work }, 'toolu_b', phOf(outB, idB.slice(0, 16)));
  write(fa, [resA]); write(fb, [user({ sessionId: SB, cwd: sb.work }, 'session b begins')]);
  const old = Date.now() / 1000 - 3600; utimesSync(fa, old, old); // no budget: oldest first, so A (and the one listing) comes before B
  // The live session offloads while the run is under way: B's blob and transcript line land when the run opens B's transcript.
  const realOpen = fs.default.openSync; let fired = false;
  fs.default.openSync = ((p: any, ...rest: any[]) => { if (!fired && String(p) === fb) { fired = true; storeBlob(outB, { tool: 'Bash', sessionId: SB }); append(fb, [resB]); } return (realOpen as any)(p, ...rest); }) as typeof fs.openSync;
  syncBuiltinESMExports();
  try { runIndex({ all: true }); } finally { fs.default.openSync = realOpen; syncBuiltinESMExports(); }
  assert.equal(fired, true); assert.equal(getRow(resA).src, 'blob');
  assert.equal(getRow(resB).src, 'blob', 'not dead: the blob was on disk when the line was read'); assert.equal(getRow(resB).text, outB);
});

test('a placeholder followed by a harness suffix is still the blob: the blob text is stored, then the suffix', () => {
  const S = '88888888-eeee-4eee-8eee-eeeeeeeeeeee', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const out = census('numbat'), blob = storeBlob(out, { tool: 'Bash', sessionId: S }), ph = phOf(out, blob.id16);
  const suffixes = ['\nShell cwd was reset to C:\\Users\\x\\projects\\alpha', "\n[This command modified 1 file you've previously read: src/a.ts. Call Read before editing.]", '\n\n[Showing results with pagination = limit: 200]'];
  const rows = suffixes.map((s, i) => toolResult(b, `toolu_s${i}`, ph + s));
  const glued = toolResult(b, 'toolu_s9', ph + ' and prose glued to the last line'); // not a whole-line tail: not provably this blob's placeholder
  const nl = census('wombat') + '\n', blobNl = storeBlob(nl, { tool: 'Bash', sessionId: S }), endsNl = toolResult(b, 'toolu_s8', phOf(nl, blobNl.id16) + suffixes[0]); // an output that ends with a newline
  write(f, [...rows, glued, endsNl]); runIndex({ file: f });
  rows.forEach((r, i) => { assert.equal(getRow(r).src, 'blob', suffixes[i]); assert.equal(getRow(r).blob_id, blob.id16); assert.equal(getRow(r).text, out + suffixes[i]); });
  assert.equal(getRow(glued).src, 'inline'); assert.equal(getRow(glued).blob_id, null);
  assert.equal(getRow(endsNl).src, 'blob'); assert.equal(getRow(endsNl).text, nl + suffixes[0]);
});

test('a marker-shaped line inside the kept head does not hide the real marker', () => {
  const S = '99999999-ffff-4fff-8fff-ffffffffffff', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const inner = storeBlob(census('inner', 40), { tool: 'Bash', sessionId: S });
  const withLine = (id16: string, chars: string) => { const ls = census('potoroo').split('\n'); ls[3] = `…[12 lines offloaded · id ${id16} · recall(id="${id16}", offset=0) pages the full ${chars} chars]…`; return ls.join('\n'); };
  const outAbsent = withLine('aaaaaaaaaaaaaaaa', '9,999'), outPresent = withLine(inner.id16, inner.chars.toLocaleString('en-US'));
  const blobAbsent = storeBlob(outAbsent, { tool: 'Bash', sessionId: S }), blobPresent = storeBlob(outPresent, { tool: 'Bash', sessionId: S });
  const absent = toolResult(b, 'toolu_m1', phOf(outAbsent, blobAbsent.id16)), present = toolResult(b, 'toolu_m2', phOf(outPresent, blobPresent.id16));
  // Two markers, neither blob on disk: dead under the last one, which is the placeholder's own (it follows the head).
  const gone = toolResult(b, 'toolu_m3', phOf(withLine('bbbbbbbbbbbbbbbb', '9,999'), 'cccccccccccccccc'));
  write(f, [absent, present, gone]); runIndex({ file: f });
  assert.equal(getRow(absent).src, 'blob'); assert.equal(getRow(absent).blob_id, blobAbsent.id16); assert.equal(getRow(absent).text, outAbsent);
  assert.equal(getRow(present).src, 'blob'); assert.equal(getRow(present).blob_id, blobPresent.id16); assert.equal(getRow(present).text, outPresent);
  assert.equal(getRow(gone).src, 'dead'); assert.equal(getRow(gone).blob_id, 'cccccccccccccccc');
});

test('a NUL character inside a text is stored as U+2400, so the row reads back whole', () => {
  const S = 'abababab-1212-4121-8121-121212121212', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S);
  const inline = toolResult(b, 'toolu_n1', 'before-nul\u0000after-nul inline text'), prompt = user(b, 'git ls-files -z gave a\u0000b');
  write(f, [inline, prompt]); runIndex({ file: f });
  assert.equal(getRow(inline).text, 'before-nul\u2400after-nul inline text'); assert.equal(getRow(inline).chars, 32);
  assert.equal(one<{ n: number }>('SELECT length(text) n FROM events WHERE uuid=?', inline.uuid).n, 32, 'SQL sees the whole text too');
  assert.equal(getRow(prompt).text, 'git ls-files -z gave a\u2400b');
  ftsConsistent();
});

test('the one-off repair: rows an earlier version stored as a preview, a dead placeholder or a cut text are indexed again while their sources exist', () => {
  const S = 'cdcdcdcd-3434-4343-8343-343434343434', b = { sessionId: S, cwd: sb.work }, f = mainFile(sb, S), G = 'cdcdcdcd-3434-4343-8343-343434343435', g = mainFile(sb, G);
  const out = census('bilby'), id = createHash('sha256').update(out, 'utf8').digest('hex');
  const late = toolResult(b, 'toolu_r1', phOf(out, id.slice(0, 16))), plain = user(b, 'an ordinary prompt keeps its row');
  const lost = toolResult({ sessionId: G, cwd: sb.work }, 'toolu_r2', phOf(census('dunnart'), '1111111111111111')); // its blob never comes back, and its transcript is deleted
  write(f, [late, plain]); write(g, [lost]); runIndex({ all: true });
  assert.equal(getRow(late).src, 'dead'); const plainId = getRow(plain).id, lostId = getRow(lost).id;
  storeBlob(out, { tool: 'Bash', sessionId: S }); rmSync(g);
  assert.equal(runIndex({ all: true }).events, 0, 'rows are immutable: an ordinary run changes nothing');
  { const db = openLogDb(); db.exec("DELETE FROM meta WHERE key='repair'"); db.close(); } // as a log built before the repair existed
  const r = runIndex({ all: true }); assert.ok(r.events >= 1); // also the inline rows with a marker that earlier tests left
  assert.equal(getRow(late).src, 'blob'); assert.equal(getRow(late).text, out);
  assert.equal(getRow(plain).id, plainId, 'untouched rows keep their id'); assert.equal(getRow(lost).id, lostId, 'a row whose transcript is gone is never deleted');
  assert.equal(one<{ value: string }>("SELECT value FROM meta WHERE key='repair'").value, '1'); assert.equal(runIndex({ all: true }).events, 0, 'once');
  ftsConsistent();
});
