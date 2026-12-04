import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
const root = mkdtempSync(path.join(tmpdir(), 'projects-')); process.env.OPTIMUS_CLAUDE_PROJECTS = root;
const { meterLine, runMeter, currentTranscript, transcriptOfSession, lastUsage, firstTimestamp } = await import('../../src/lib/meter.js');
const { claudeProjectDirName } = await import('../../src/lib/compact-window.js');

const head = [{ type: 'last-prompt', sessionId: 's' }, { type: 'mode', mode: 'normal', sessionId: 's' }].map((e) => JSON.stringify(e)); // Claude Code's opening entries carry no timestamp
const user = (ts: string, text = 'go') => JSON.stringify({ type: 'user', uuid: `u${ts}`, message: { role: 'user', content: text }, timestamp: ts });
const asst = (ts: string, usage: object | null, model = 'claude-fable-5-2') => JSON.stringify({ type: 'assistant', uuid: `a${ts}`, message: { model, role: 'assistant', content: [{ type: 'text', text: 'ok' }], ...(usage ? { usage } : {}) }, timestamp: ts });
const boundary = (ts: string) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: `b${ts}`, compactMetadata: { trigger: 'auto', preTokens: 366000 }, timestamp: ts, version: '2.1.336' });
const usage = (input: number, read: number, created: number, output = 0) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: created, output_tokens: output });
const write = (name: string, lines: string[], dir = mkdtempSync(path.join(tmpdir(), 'tr-'))) => { const f = path.join(dir, name); writeFileSync(f, lines.join('\n') + '\n'); return f; };
const settings400 = { autoCompactWindow: 400000 };

test('meterLine: context is input + cache read + cache creation + output of the last assistant entry, against the window in force for its model', () => {
  const f = write('s.jsonl', [...head, user('2026-12-03T10:00:00.000Z'), asst('2026-12-03T10:00:05.000Z', usage(2, 100000, 50000, 900)), boundary('2026-12-03T11:00:00.000Z'), boundary('2026-12-03T12:00:00.000Z'), boundary('2026-12-03T12:30:00.000Z'),
    asst('2026-12-03T13:11:00.000Z', usage(12, 200000, 11688, 300)), user('2026-12-03T13:12:30.000Z', 'a tool result')]);
  // The response is part of what the next request carries: compactMetadata.preTokens equalled the four-term sum exactly in 34 of 203 real
  // compactions and the three-term sum in none (218146 + 295 = 218441). After a long answer the difference is the distance to compaction.
  const long = write('s.jsonl', [user('2026-12-03T10:00:00.000Z'), asst('2026-12-03T10:05:00.000Z', usage(10, 330000, 9990, 25000))]);
  assert.match(meterLine(long, settings400, {}), /^context 365K of 400K window \(compacts ~367K\) · /);
  assert.equal(meterLine(f, settings400, {}), 'context 212K of 400K window (compacts ~367K) · this session: 3 compactions · 3h12m · model claude-fable-5-2');
  assert.equal(meterLine(f, { autoCompactWindow: 333000, modelSettings: { 'claude-fable-5-2': { autoCompactWindow: 'auto' } } }, {}), 'context 212K of auto (400K documented) window (compacts ~367K) · this session: 3 compactions · 3h12m · model claude-fable-5-2');
  assert.match(meterLine(f, settings400, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k' }), /^context 212K of 200K window \(compacts ~167K\) · /);
});
test('meterLine: a synthetic API-error record and an entry without usage are not the last turn; one compaction is singular; under an hour reads in minutes', () => {
  const f = write('s.jsonl', [user('2026-12-03T10:00:00.000Z'), asst('2026-12-03T10:01:00.000Z', usage(1, 80000, 999)), boundary('2026-12-03T10:20:00.000Z'), asst('2026-12-03T10:40:00.000Z', usage(0, 0, 0), '<synthetic>'), asst('2026-12-03T10:42:10.000Z', null)]);
  assert.equal(meterLine(f, {}, {}), 'context 81K of auto (400K documented) window (compacts ~367K) · this session: 1 compaction · 42m · model claude-fable-5-2');
});
test('meterLine reads the tail and the head, not the file: a 6 MB transcript with one 1.5 MB line after the last turn', () => {
  const big = user('2026-12-03T10:00:01.000Z', 'p'.repeat(200000)); // the first timestamp sits behind a long first prompt
  const lines = [...head, big]; for (let i = 0; i < 4000; i++) lines.push(asst(`2026-12-03T11:${String(i % 60).padStart(2, '0')}:00.000Z`, usage(1, 100000 + i, 0)) + ' '.repeat(1000));
  lines.push(asst('2026-12-03T14:05:01.000Z', usage(5, 250000, 5000)), user('2026-12-03T14:05:02.000Z', 'r\u2028'.repeat(500000))); // raw U+2028 inside a line is not a line end
  const f = write('s.jsonl', lines);
  assert.equal(firstTimestamp(f), '2026-12-03T10:00:01.000Z');
  assert.equal(lastUsage(f).usage?.cache_read_input_tokens, 250000);
  const t = Date.now(); assert.equal(meterLine(f, settings400, {}), 'context 255K of 400K window (compacts ~367K) · this session: 0 compactions · 4h05m · model claude-fable-5-2');
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
});
test('meterLine: no turn yet, an empty file and a missing file each say so instead of throwing', () => {
  assert.equal(meterLine(write('s.jsonl', [...head, user('2026-12-03T10:00:00.000Z')]), settings400, {}), 'context unknown (no assistant turn with usage yet) of 400K window (compacts ~367K) · this session: 0 compactions · 0m');
  const dir = mkdtempSync(path.join(tmpdir(), 'tr-')), empty = path.join(dir, 'e.jsonl'); writeFileSync(empty, '');
  assert.match(meterLine(empty, settings400, {}), /^context unknown /);
  assert.match(meterLine(path.join(dir, 'gone.jsonl'), settings400, {}), /^no transcript at /);
});
test('runMeter: the newest main transcript of the working directory\'s project, from a subfolder too; --session picks one; no transcript is exit 1', () => {
  // realpath: on macOS tmpdir() is /var/…, a link to /private/var/…, and process.cwd() after chdir reports the resolved path.
  const proj = realpathSync(mkdtempSync(path.join(tmpdir(), 'my proj-'))), sub = path.join(proj, 'src', 'deep'); mkdirSync(sub, { recursive: true });
  const pd = path.join(root, claudeProjectDirName(path.resolve(proj))); mkdirSync(path.join(pd, 'new-session', 'subagents'), { recursive: true });
  const old = write('old-session.jsonl', [user('2026-12-01T10:00:00.000Z'), asst('2026-12-01T10:30:00.000Z', usage(0, 50000, 0), 'claude-haiku-5-5')], pd);
  const cur = write('new-session.jsonl', [user('2026-12-03T10:00:00.000Z'), asst('2026-12-03T10:10:00.000Z', usage(0, 120000, 0))], pd);
  write('agent-a1.jsonl', [asst('2026-12-03T10:11:00.000Z', usage(0, 999000, 0))], path.join(pd, 'new-session', 'subagents')); // newer, but not a main transcript
  utimesSync(old, new Date(Date.now() - 86400000), new Date(Date.now() - 86400000));
  assert.equal(currentTranscript(proj, root), cur); assert.equal(currentTranscript(sub, root), cur, 'a shell that cd\'d into a subfolder belongs to the session above it');
  assert.equal(transcriptOfSession('old-session', root), old); assert.equal(transcriptOfSession('../x', root), null); assert.equal(transcriptOfSession('nope', root), null);
  const home = mkdtempSync(path.join(tmpdir(), 'home-')); const run = (argv: string[], cwd = proj) => { const was = process.cwd(); let out = '', err = ''; process.chdir(cwd); try { const code = runMeter(argv, { out: (s) => { out += s; }, err: (s) => { err += s; } }, home); return { code, out, err }; } finally { process.chdir(was); } };
  delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete process.env.CLAUDE_CODE_SESSION_ID;
  // The folder lookup is a guess (two sessions may be open in one folder), so the line names the session it picked.
  assert.deepEqual(run([], sub), { code: 0, out: 'context 120K of auto (400K documented) window (compacts ~367K) · this session: 0 compactions · 10m · model claude-fable-5-2 · session new-sess (the newest transcript of this folder; --session <id> names another)\n', err: '' });
  // The session's own id, which Claude Code puts in the environment of a Bash call, wins over the newest file: session A asking while
  // session B streams in the same folder was told B's context size.
  process.env.CLAUDE_CODE_SESSION_ID = 'old-session';
  try {
    assert.match(run([], sub).out, /^context 50K of .* · 30m · model claude-haiku-5-5\n$/);
    assert.match(run([], mkdtempSync(path.join(tmpdir(), 'cd-away-'))).out, /model claude-haiku-5-5\n$/, 'whatever the shell has cd\'d to');
    assert.match(run(['--session', 'new-session']).out, /^context 120K /, 'an explicit --session still wins');
    process.env.CLAUDE_CODE_SESSION_ID = 'not-a-known-session'; assert.match(run([], sub).out, /^context 120K .* · session new-sess \(/, 'an id with no transcript falls back to the folder');
  } finally { delete process.env.CLAUDE_CODE_SESSION_ID; }
  assert.match(run(['--session', 'old-session']).out, /^context 50K of .* · 30m · model claude-haiku-5-5\n$/);
  assert.match(run(['--transcript', old]).out, /model claude-haiku-5-5/);
  const none = run(['--session', 'nope']); assert.equal(none.code, 1); assert.match(none.err, /no transcript for session nope/);
  const elsewhere = run([], mkdtempSync(path.join(tmpdir(), 'other-'))); assert.equal(elsewhere.code, 1); assert.match(elsewhere.err, /pass --session <id>/);
  assert.equal(run(['--session']).code, 2); assert.equal(run(['--help']).code, 0);
});
