import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
process.env.OPTIMUS_BANK = mkdtempSync(path.join(tmpdir(), 'bank-')); // not a git repo: stop's kb sync spawn stays a no-op, and the real bank is never touched
delete process.env.OPTIMUS_TIER; // the tier comes from the transcript's model here, as it does in a live session
process.env.OPTIMUS_DEVICE = 'test-device';
const { handler: stop } = await import('../../src/hooks/stop.js');
const { userPrompt } = await import('../../src/hooks/user-prompt.js');
const { paths } = await import('../../src/lib/paths.js');
const { deferAsk, stopAskMode } = await import('../../src/lib/pending-ask.js');
const { draftsFile, buildDrafts, transcriptRef } = await import('../../src/compaction/drafts.js');
const FRONTIER = 'claude-fable-5-2', SCAFFOLD = 'claude-sonnet-5-5';
const u = (t: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: t } });
const a = (t: string, model: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: [{ type: 'text', text: t }], usage: { input_tokens: 2, cache_read_input_tokens: 1000 } } });
const tool = (name: string, model: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: [{ type: 'tool_use', id: 't1', name, input: {} }] } });
const project = (id: string) => { const d = mkdtempSync(path.join(tmpdir(), `${id}-`)); writeFileSync(path.join(d, '.kb.json'), JSON.stringify({ project_id: id, domain: 'tooling' })); return d; };
const pending = (cwd: string) => { const f = paths.pendingAskFile(paths.projectKey(cwd)); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; };
const hooksLog = () => readFileSync(path.join(process.env.OPTIMUS_HOME!, 'logs', 'hooks.log'), 'utf8');
const setAsk = (v: 'auto' | 'block' | 'defer' | 'off') => paths.saveConfig({ stopAsk: v });
// Synthetic statements: none of these numbers was measured.
const S1 = 'Synthetic loop takes 1878 ms wall-clock over 30 runs on the test box.', S2 = 'Synthetic cache hit rate reached 96.4% over 30 runs on the test box.';
const strip = (s: string) => s.replace(/\.$/, '');

test('frontier model, stopAsk auto: Stop forces no turn; the turn\'s candidates are parked for the project\'s next prompt', async () => {
  const cwd = project('defer1'), tp = path.join(cwd, 'transcript.jsonl');
  writeFileSync(tp, [u('time the loop'), a(S1, FRONTIER)].join('\n') + '\n');
  assert.equal(await stop({ session_id: 'd1', cwd, transcript_path: tp }), undefined, 'no decision: the turn ends');
  const p = pending(cwd); assert.equal(p.sessionId, 'd1'); assert.deepEqual(p.candidates, [strip(S1)]); assert.match(p.at, /^\d{4}-\d\d-\d\dT/);
  assert.match(hooksLog(), /"msg":"stop: turn judged".*"project":"defer1".*"asked":false.*"mode":"defer"/);
  assert.equal(await stop({ session_id: 'd1', cwd, transcript_path: tp }), undefined);
  assert.deepEqual(pending(cwd).candidates, [strip(S1)], 'a statement already in the draft log is not parked twice');
  // The next turn states something new: merged into the waiting file, newest first; another session of the project then gets both.
  writeFileSync(tp, [u('and the cache?'), a(S2, FRONTIER)].join('\n') + '\n', { flag: 'a' });
  await stop({ session_id: 'd1', cwd, transcript_path: tp });
  assert.deepEqual(pending(cwd).candidates, [strip(S2), strip(S1)]);
  const r: any = await userPrompt({ session_id: 'd2', cwd, prompt: 'thanks, next question' });
  const t: string = r.hookSpecificOutput.additionalContext;
  assert.ok(t.startsWith('## Stated last turn, not in the bank\n') && t.includes(`- ${strip(S2)}\n- ${strip(S1)}`), t);
  assert.equal(pending(cwd), null);
});

test('frontier, defer: a turn that called kb_write, or a continued stop, parks nothing', async () => {
  const cwd = project('defer2'), tp = path.join(cwd, 'transcript.jsonl');
  writeFileSync(tp, [u('time the loop'), a(S1, FRONTIER), tool('mcp__plugin_optimus_optimus__kb_write', FRONTIER)].join('\n') + '\n');
  assert.equal(await stop({ session_id: 'w1', cwd, transcript_path: tp }), undefined); assert.equal(pending(cwd), null, 'the turn recorded its own finding');
  writeFileSync(tp, [u('and the cache?'), a(S2, FRONTIER)].join('\n') + '\n', { flag: 'a' });
  assert.equal(await stop({ session_id: 'w1', cwd, transcript_path: tp, stop_hook_active: true }), undefined); assert.equal(pending(cwd), null);
});

test('scaffold model, stopAsk auto: v1.7\'s block, string for string, and nothing is parked', async () => {
  const cwd = project('block1'), tp = path.join(cwd, 'transcript.jsonl');
  writeFileSync(tp, [u('time the loop'), a(S1, SCAFFOLD)].join('\n') + '\n');
  const r: any = await stop({ session_id: 'b1', cwd, transcript_path: tp });
  assert.equal(r?.decision, 'block');
  assert.equal(r.reason, `Optimus: before finishing, record what this turn established. For each candidate below that is a durable, reusable result (a measurement, the cause of a failure, a limit that was hit), call kb_write({ kind: "finding", title: "<one claim with the number>", domain: "tooling", project: "block1", tags: ["<2-3 concept words a future prompt would use>"], attrs: { state: "observed" }, evidence: [{ kind: "path", ref: "<file>" }] }). Skip narration, definitions, dated prices and advice. Then finish; this request is not repeated for these statements.\n- ${strip(S1)}`);
  assert.equal(pending(cwd), null);
  assert.match(hooksLog(), /"msg":"stop: turn judged".*"project":"block1".*"asked":true.*"mode":"block"/);
});

test('config.stopAsk forces a mode on either tier: block on a frontier model, defer on a scaffold one, off asks nothing and parks nothing (the draft log is still written)', async () => {
  try {
    setAsk('block');
    const c1 = project('force1'), t1 = path.join(c1, 'transcript.jsonl'); writeFileSync(t1, [u('go'), a(S1, FRONTIER)].join('\n') + '\n');
    assert.equal(((await stop({ session_id: 'f1', cwd: c1, transcript_path: t1 })) as any)?.decision, 'block'); assert.equal(pending(c1), null);
    setAsk('defer');
    const c2 = project('force2'), t2 = path.join(c2, 'transcript.jsonl'); writeFileSync(t2, [u('go'), a(S1, SCAFFOLD)].join('\n') + '\n');
    assert.equal(await stop({ session_id: 'f2', cwd: c2, transcript_path: t2 }), undefined); assert.deepEqual(pending(c2).candidates, [strip(S1)]);
    setAsk('off');
    const c3 = project('force3'), t3 = path.join(c3, 'transcript.jsonl'); writeFileSync(t3, [u('go'), a(S1, SCAFFOLD)].join('\n') + '\n');
    assert.equal(await stop({ session_id: 'f3', cwd: c3, transcript_path: t3 }), undefined); assert.equal(pending(c3), null);
    assert.equal(JSON.parse(readFileSync(draftsFile(paths.projectKey(c3)), 'utf8')).records.length, 1);
    assert.match(hooksLog(), /"project":"force3".*"asked":false.*"mode":"off"/);
    setAsk('auto');
    assert.equal(stopAskMode({ model: FRONTIER }), 'defer'); assert.equal(stopAskMode({ model: SCAFFOLD }), 'block'); assert.equal(stopAskMode({}), 'defer', 'an unknown model is the frontier tier');
    process.env.OPTIMUS_TIER = 'scaffold'; assert.equal(stopAskMode({ model: FRONTIER }), 'block', 'a forced tier decides auto');
  } finally { delete process.env.OPTIMUS_TIER; setAsk('auto'); }
});

test('the pending file holds at most 12 candidates, newest first, one per sentence whatever its punctuation or case', () => {
  const key = 'cap-project';
  deferAsk(key, 's1', Array.from({ length: 8 }, (_, i) => `Synthetic old result ${i} measured ${i}0 ms over 30 runs`), '2026-11-20T00:00:00.000Z');
  const n = deferAsk(key, 's2', [...Array.from({ length: 8 }, (_, i) => `Synthetic new result ${i} measured ${i}5 ms over 30 runs`), 'SYNTHETIC old result 0 measured 00 ms over 30 runs!'], '2026-11-21T00:00:00.000Z');
  const p = JSON.parse(readFileSync(paths.pendingAskFile(key), 'utf8'));
  assert.equal(n, 12); assert.equal(p.candidates.length, 12); assert.equal(p.sessionId, 's2'); assert.equal(p.at, '2026-11-21T00:00:00.000Z');
  assert.equal(p.candidates[0], 'Synthetic new result 0 measured 05 ms over 30 runs');
  assert.equal(p.candidates.filter((c: string) => /old result 0 /i.test(c)).length, 1, 'deduped by draftKey');
  assert.equal(deferAsk('empty-project', 's', []), 0); assert.ok(!existsSync(paths.pendingAskFile('empty-project')));
});

test('a draft\'s transcript evidence is log:<device>/<session>, never the machine-local path of the .jsonl', async () => {
  const cwd = project('ev1'), tp = path.join(cwd, 'transcript.jsonl');
  writeFileSync(tp, [u('time the loop'), a(S1, FRONTIER)].join('\n') + '\n');
  await stop({ session_id: 'sess-ev', cwd, transcript_path: tp });
  const raw = readFileSync(draftsFile(paths.projectKey(cwd)), 'utf8'), rec = JSON.parse(raw).records[0];
  assert.deepEqual(rec.evidence[0], { kind: 'transcript', ref: 'log:test-device/sess-ev' });
  assert.ok(!raw.includes('transcript.jsonl'), 'no path in the file that kb_write would sync');
  assert.equal(transcriptRef('abc'), 'log:test-device/abc');
  // A caller with no session id (SubagentStop today) gets it from Claude Code's transcript layout, with either separator.
  const ts: any = { files: [], exactValues: [S1] };
  const sub = path.join(cwd, '11111111-2222-3333-4444-555555555555', 'subagents', 'agent-a1.jsonl');
  const { mkdirSync } = await import('node:fs'); mkdirSync(path.dirname(sub), { recursive: true }); writeFileSync(sub, '');
  assert.equal(buildDrafts({ project_id: 'ev1', domain: 'tooling' }, ts, sub).records[0].evidence[0].ref, 'log:test-device/11111111-2222-3333-4444-555555555555');
  const main = path.join(cwd, '99999999-2222-3333-4444-555555555555.jsonl'); writeFileSync(main, '');
  assert.equal(buildDrafts({ project_id: 'ev1', domain: 'tooling' }, ts, main).records[0].evidence[0].ref, 'log:test-device/99999999-2222-3333-4444-555555555555');
  assert.deepEqual(buildDrafts({ project_id: 'ev1', domain: 'tooling' }, ts, '').records[0].evidence, [], 'no transcript: no transcript evidence, as before');
});
