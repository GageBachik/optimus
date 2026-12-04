import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
const { buildRestoreBrief, readNotes, cutNotes, historyLine, PREAMBLE, NOTES_CAP } = await import('../../src/compaction/restore-brief.js');
const { RESTORE_CHECKLIST } = await import('../../src/compaction/doctrine.js');
const { paths } = await import('../../src/lib/paths.js');
const ts: any = { goalFirst: 'Fix sizing', goalLatest: 'Check Sharpe', constraints: ['must never exceed 2%'], decisions: ['Decision: fixed-fractional 0.5%'], files: [{ path: '/w/sizing.py', action: 'Edit', at: '' }], commands: [{ cmd: 'pytest tests/test_sizing.py -q', at: '' }], tests: [{ cmd: 'pytest -q', lastLine: '4 passed' }], openItems: ['re-run walk-forward on NQ'], errors: ['Error: FileNotFoundError data/es.parquet'], exactValues: ['30001'], pointers: ['recent offloaded output → recall(id="ab12")'] };
/** Words that would make an injected line an instruction to the model. */
const IMPERATIVE = /\b(must|always|never|do not|don't|make sure|ensure|keep verbatim|before you finish|record it)\b/i;

test('scaffold: the v1.7 brief string for string, minus the audit section', () => {
  const b = buildRestoreBrief(ts, { tier: 'scaffold', sessionId: 's1' });
  assert.equal(b, [PREAMBLE, '## Goal', '- First: Fix sizing', '- Latest: Check Sharpe', '## Open items', '- re-run walk-forward on NQ', '## Constraints', '- must never exceed 2%', '## Decisions', '- Decision: fixed-fractional 0.5%',
    '## Files', '- /w/sizing.py (Edit)', '## Exact values', '- 30001', '## Tests', '- pytest -q → 4 passed', '## Errors', '- Error: FileNotFoundError data/es.parquet', '## Pointers', '- recent offloaded output → recall(id="ab12")'].join('\n') + '\n\n' + RESTORE_CHECKLIST);
  assert.ok(!b.includes('log search'));
});

test('frontier: Goal, Open items, Files and one History line; no encoded sections, no checklist, no instruction', () => {
  const b = buildRestoreBrief(ts, { tier: 'frontier', sessionId: 'sess-42' });
  assert.deepEqual(b.split('\n').filter((l) => l.startsWith('## ')), ['## Goal', '## Open items', '## Files', '## History']);
  assert.ok(b.startsWith(PREAMBLE)); assert.ok(b.includes('- First: Fix sizing')); assert.ok(b.includes('- /w/sizing.py (Edit)'));
  assert.ok(b.endsWith(`## History\n- ${historyLine('sess-42')}`)); assert.match(b, /log search "<words>" covers this project's sessions; log read <ref> opens a hit with its surroundings\.$/);
  // Review 2026-12-03: a session continued under a new id has its copied history filed under the old id, so `--session <current id>`
  // returned 0 hits for everything before the continuation; and the log is redacted, so it is not "verbatim".
  assert.ok(!b.includes('--session')); assert.ok(!historyLine('sess-42').includes('verbatim')); assert.ok(historyLine('sess-42').includes('searchable as written (secret-shaped values are stored redacted)'));
  // A session with no notes yet is still told where its notes file is, so the path survives the compaction (frontier only: scaffold is v1.7).
  const np = buildRestoreBrief(ts, { tier: 'frontier', sessionId: 'sess-42', notesPath: 'C:/state/notes/sess-42.md' });
  assert.ok(np.startsWith(`${PREAMBLE}\n\nNotes file of this session, empty so far: \`C:/state/notes/sess-42.md\`.\n## Goal`), np.slice(0, 400));
  assert.equal(buildRestoreBrief(ts, { tier: 'scaffold', sessionId: 'sess-42', notesPath: 'C:/x.md' }), buildRestoreBrief(ts, { tier: 'scaffold', sessionId: 'sess-42' }));
  assert.ok(!buildRestoreBrief(ts, { tier: 'frontier', notes: { path: 'C:/x.md', text: 'n' }, notesPath: 'C:/x.md' }).includes('empty so far'));
  for (const gone of ['Constraints', 'Decisions', 'Exact values', 'Tests', 'Errors', 'Pointers', 'Omitted by compaction', 'KEEP VERBATIM', '30001', 'FileNotFoundError']) assert.ok(!b.includes(gone), gone);
  assert.doesNotMatch(b.replace(PREAMBLE, ''), IMPERATIVE);
  assert.equal(buildRestoreBrief(ts, { sessionId: 'sess-42' }), b, 'no tier given = frontier (an unknown model is the session default)');
});

test('notes lead the brief on both tiers, verbatim, with their own end line; 6,000 chars at most with a visible marker', () => {
  const file = paths.notesFile('proj', 'sess-n'); assert.equal(readNotes('proj', 'sess-n'), null, 'no file');
  writeFileSync(file, ' \n'); assert.equal(readNotes('proj', 'sess-n'), null, 'blank file');
  const text = '# Plan\n- bisect `a..b`\n\n## Goal\nnot the section below\n  indented line: "x" → 12.5%\n';
  writeFileSync(file, text); const notes = readNotes('proj', 'sess-n')!; assert.equal(notes.text, text); assert.equal(notes.path, paths.display(file));
  for (const tier of ['frontier', 'scaffold'] as const) {
    const b = buildRestoreBrief(ts, { tier, sessionId: 'sess-n', notes });
    assert.ok(b.startsWith(`${PREAMBLE}\n\n## Your notes\n(verbatim from ${notes.path})\n${text.trimEnd()}\n--- end of notes ---\n## Goal\n- First: Fix sizing`), b.slice(0, 500));
  }
  const big = { path: notes.path, text: 'N'.repeat(NOTES_CAP) + 'OVERFLOW' + 'z'.repeat(20000) };
  const cut = cutNotes(big, NOTES_CAP); assert.ok(cut.startsWith('N'.repeat(NOTES_CAP) + '\n[notes cut: the first 6,000 of 26,008 chars; the whole file is ')); assert.ok(!cut.includes('OVERFLOW'));
  for (const tier of ['frontier', 'scaffold'] as const) {
    const b = buildRestoreBrief(ts, { tier, sessionId: 'sess-n', notes: big });
    assert.ok(b.length <= 9000, `${tier} ${b.length}`); assert.ok(b.includes('[notes cut: the first 6,000 of 26,008 chars')); assert.ok(b.includes('- First: Fix sizing'), 'the goal survives a full notes file');
  }
});

test('under 9,000 chars with everything at its largest; the History line is never the part that is trimmed', () => {
  const huge: any = { ...ts, goalFirst: 'g'.repeat(600), goalLatest: 'h'.repeat(600), openItems: Array.from({ length: 20 }, (_, i) => `open ${i} ${'o'.repeat(150)}`), files: Array.from({ length: 40 }, (_, i) => ({ path: `/w/${'d'.repeat(200)}/${i}.ts`, action: 'Edit', at: '' })) };
  const b = buildRestoreBrief(huge, { tier: 'frontier', sessionId: 'sess-big', notes: { path: 'C:/n.md', text: 'n'.repeat(9000) } });
  assert.ok(b.length <= 9000, String(b.length)); assert.ok(b.endsWith(historyLine('sess-big'))); assert.match(b, /\[\d+ items omitted\]/);
});

test('no task-state record: frontier still returns the notes and the History line; scaffold the v1.7 line with its pointers', () => {
  const f = buildRestoreBrief(null, { tier: 'frontier', sessionId: 's9', notes: { path: 'C:/n.md', text: 'where I was' } });
  assert.ok(f.includes('where I was')); assert.ok(f.endsWith(historyLine('s9'))); assert.ok(!f.includes('## Goal'));
  assert.equal(buildRestoreBrief(null, { tier: 'scaffold', pointers: ['recent offloaded output → recall(id="ab")'] }), 'Context was compacted. No task-state record was found for this session.\n## Pointers\n- recent offloaded output → recall(id="ab")');
});
