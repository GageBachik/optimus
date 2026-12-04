import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
const { readTranscript } = await import('../../src/lib/transcript.js');
const { extractTaskState, renderTaskState } = await import('../../src/compaction/task-state.js');
const { preCompact, PRECOMPACT_STDOUT_CAP } = await import('../../src/hooks/pre-compact.js');
const { loadState } = await import('../../src/lib/session-state.js');
const fx = 'tests/fixtures/transcript-small.jsonl';
test('task-state extracts the record; bare small integers are not exact values', () => {
  const ts = extractTaskState(readTranscript(fx).entries, ['snapshot abc']);
  assert.match(ts.goalFirst, /Fix the ES backtest/); assert.match(ts.goalLatest, /Sharpe/);
  assert.ok(ts.constraints.some((c) => /must never exceed 2%/.test(c))); assert.ok(ts.decisions.some((d) => /fixed-fractional 0.5%/.test(d)));
  assert.deepEqual(ts.files.map((f) => f.path), ['/w/sizing.py']); assert.ok(ts.commands.some((c) => c.cmd.startsWith('pytest')));
  assert.equal(ts.tests[0].lastLine, '4 passed in 1.2s'); assert.deepEqual(ts.openItems, ['re-run walk-forward on NQ']);
  assert.ok(ts.errors.some((e) => /FileNotFoundError/.test(e)));
  assert.ok(ts.exactValues.some((v) => v.includes('30001'))); assert.ok(!ts.exactValues.some((v) => /\b4\b/.test(v) && !/30001|0\.5%/.test(v)));
  assert.ok(ts.exactValues.some((v) => v.includes('0.5%'))); // a % unit is followed by a non-word char, so it must not need a trailing \b
  assert.ok(renderTaskState(ts).startsWith('## Goal'));
});
test('harness user entries (skill body, task-notification, compact summary, command output) are not the goal or constraints', () => {
  const u = (text: string, extra: object = {}) => ({ type: 'user', ...extra, message: { role: 'user', content: text } });
  const ts = extractTaskState([
    u('Refactor the parser, never touch the lexer'),
    u('# Workflow authoring reference\nYou must always load this skill', { isMeta: true }),
    u('<task-notification>\n<result>Subagent says: never ship on Friday</result>', { origin: { kind: 'task-notification' } }),
    u('This session is being continued... must only use X', { isCompactSummary: true }),
    u('<local-command-stdout>Compacted, always</local-command-stdout>'),
    u('<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'),
  ] as any, []);
  assert.equal(ts.goalFirst, 'Refactor the parser, never touch the lexer'); assert.equal(ts.goalLatest, ts.goalFirst);
  assert.deepEqual(ts.constraints, ['Refactor the parser, never touch the lexer']);
  const cmd = extractTaskState([u('<command-name>/fix</command-name>\n<command-args>the flaky test</command-args>')] as any, []);
  assert.equal(cmd.goalLatest, 'the flaky test');
});
const sessionFile = (id: string, f: string) => path.join(process.env.OPTIMUS_HOME!, 'sessions', id, 'main', f);
test('v1.8: PreCompact writes the task-state record for the main agent, no snapshot blob, and returns plain text for the summariser', async () => {
  const tp = path.join(process.env.OPTIMUS_HOME!, 't.jsonl'); writeFileSync(tp, readFileSync(fx, 'utf8'));
  const r = await preCompact({ session_id: 'pc1', transcript_path: tp, cwd: '/tmp', hook_event_name: 'PreCompact', trigger: 'auto' });
  assert.ok(existsSync(sessionFile('pc1', 'task-state.json'))); assert.ok(existsSync(sessionFile('pc1', 'task-state.md')));
  const s = loadState('pc1'); assert.equal(s.snapshots.length, 0); assert.equal(s.lastSnapshotOffset, 0);
  assert.ok(!existsSync(path.join(process.env.OPTIMUS_HOME!, 'blobs')) || readdirSync(path.join(process.env.OPTIMUS_HOME!, 'blobs')).length === 0, 'the transcript is not copied into blobs/');
  // No `--session <id>`: a session continued under a new id keeps its copied history under the old one (review 2026-12-03).
  assert.match(r.rawStdout, /searchable as written \(secret-shaped values redacted\), with `[^`]+ log search "<words>"` and `log read <ref>`/); assert.ok(!r.rawStdout.includes('--session')); assert.ok(!r.rawStdout.includes('verbatim')); assert.ok(r.rawStdout.length <= PRECOMPACT_STDOUT_CAP);
  assert.ok(!r.rawStdout.includes('notes file'), 'no notes file, no notes paragraph');
  // The record is rebuilt from the whole transcript on every call.
  appendFileSync(tp, '{"type":"user","timestamp":"2026-10-16T10:02:00Z","message":{"role":"user","content":[{"type":"text","text":"next thing"}]}}\n');
  await preCompact({ session_id: 'pc1', transcript_path: tp, cwd: '/tmp', hook_event_name: 'PreCompact', trigger: 'manual' });
  assert.equal(JSON.parse(readFileSync(sessionFile('pc1', 'task-state.json'), 'utf8')).goalLatest, 'next thing');
});
test('v1.8: an agent\'s PreCompact gets the summariser note and writes nothing', async () => {
  const tp = path.join(process.env.OPTIMUS_HOME!, 't.jsonl');
  const r = await preCompact({ session_id: 'pcA', transcript_path: tp, cwd: '/tmp', hook_event_name: 'PreCompact', trigger: 'auto', agent_id: 'sub1' });
  assert.match(r.rawStdout, /log search "<words>"`/); assert.ok(!existsSync(sessionFile('pcA', 'task-state.json')));
  // An agent never gets the main session's notes.
  const { paths } = await import('../../src/lib/paths.js');
  writeFileSync(paths.notesFile(paths.projectKey('/tmp'), 'pcA'), 'MAIN-ONLY-NOTE');
  const r2 = await preCompact({ session_id: 'pcA', transcript_path: tp, cwd: '/tmp', agent_id: 'sub1' });
  assert.ok(!r2.rawStdout.includes('MAIN-ONLY-NOTE'));
});
test('v1.8: the notes file rides in the PreCompact text for the main agent, cut to fit 1,500 chars with a visible marker', async () => {
  const { paths } = await import('../../src/lib/paths.js');
  const tp = path.join(process.env.OPTIMUS_HOME!, 't.jsonl'), notes = paths.notesFile(paths.projectKey('/tmp'), 'pcN');
  writeFileSync(notes, 'Plan: bisect the flaky test.\nDead end: the cache theory (ruled out at 14:02).\n');
  const r = await preCompact({ session_id: 'pcN', transcript_path: tp, cwd: '/tmp' });
  assert.ok(r.rawStdout.includes('Dead end: the cache theory (ruled out at 14:02).')); assert.ok(r.rawStdout.includes(paths.display(notes)));
  assert.ok(r.rawStdout.includes('its first 6,000 characters are returned to the session verbatim after this compaction'), 'the restore brief caps the notes; the summariser is told what actually returns'); assert.ok(r.rawStdout.length <= PRECOMPACT_STDOUT_CAP);
  writeFileSync(notes, 'HEAD-OF-NOTES ' + 'x'.repeat(5000) + ' TAIL-OF-NOTES');
  const big = (await preCompact({ session_id: 'pcN', transcript_path: tp, cwd: '/tmp' })).rawStdout;
  assert.ok(big.length <= PRECOMPACT_STDOUT_CAP, String(big.length)); assert.ok(big.includes('HEAD-OF-NOTES')); assert.ok(!big.includes('TAIL-OF-NOTES')); assert.match(big, /\[cut here: 5,028 chars in the file\]$/);
  writeFileSync(notes, '  \n'); // a blank file is no notes
  assert.ok(!(await preCompact({ session_id: 'pcN', transcript_path: tp, cwd: '/tmp' })).rawStdout.includes('notes file'));
});
test('v1.8: a missing transcript costs the record, not the summariser note; nothing throws (compaction is never blocked)', async () => {
  const r = await preCompact({ session_id: 'pcM', transcript_path: path.join(process.env.OPTIMUS_HOME!, 'nope.jsonl'), cwd: '/tmp' });
  assert.match(r.rawStdout, /log search "<words>"`/); assert.ok(!existsSync(sessionFile('pcM', 'task-state.json')));
  assert.match(readFileSync(path.join(process.env.OPTIMUS_HOME!, 'logs', 'hooks.log'), 'utf8'), /pre-compact task state failed.*ENOENT/);
  assert.ok(!('decision' in r));
});
test('the PreCompact text carries no instruction beyond stating facts, on any input', async () => {
  const { compactInstructions } = await import('../../src/hooks/pre-compact.js');
  for (const t of [compactInstructions('s1', null), compactInstructions('s1', { path: 'C:/n.md', text: 'a note' })]) assert.doesNotMatch(t, /\b(must|always|never|do not|don't|make sure|ensure|keep|preserve|include)\b/i);
});
test('secrets in the transcript are redacted in the task-state files (DESIGN §1 rule 10)', async () => {
  const secret = 'AKIA' + 'ABCDEFGHIJKLMNOP';
  const tp = path.join(process.env.OPTIMUS_HOME!, 's.jsonl');
  writeFileSync(tp, JSON.stringify({ type: 'user', timestamp: '2026-10-16T11:00:00Z', message: { role: 'user', content: [{ type: 'text', text: `deploy with "${secret}" and never log it` }] } }) + '\n');
  await preCompact({ session_id: 'pc2', transcript_path: tp, cwd: '/tmp', hook_event_name: 'PreCompact', trigger: 'auto' });
  for (const text of [readFileSync(sessionFile('pc2', 'task-state.md'), 'utf8'), readFileSync(sessionFile('pc2', 'task-state.json'), 'utf8')]) {
    assert.ok(!text.includes(secret)); assert.ok(text.includes('[REDACTED:aws]'));
  }
});
