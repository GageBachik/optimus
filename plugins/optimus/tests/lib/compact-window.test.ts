import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
const { resolveWindow, compactPoint, parseTokenCount, describeWindow, bashTimeoutCeilingMs, linesContaining, compactBoundaries, observedCompactions, versionAtLeast, median, claudeProjectDirName } = await import('../../src/lib/compact-window.js');

// The owner's settings on 2026-12-03: a top-level number beside ten per-model "auto" entries.
const owner = { autoCompactWindow: 333000, modelSettings: { 'claude-opus-5-5': { effortLevel: 'medium', autoCompactWindow: 'auto' }, 'claude-fable-5-2': { autoCompactWindow: 'auto' } } };

test('a per-model entry replaces the top-level key for that model; "auto" is Claude Code\'s default, not the top-level number', () => {
  assert.deepEqual(resolveWindow(owner, {}, 'claude-fable-5-2'), { window: 'auto', source: 'model' });
  assert.deepEqual(resolveWindow(owner, {}, 'claude-haiku-5-5'), { window: 333000, source: 'top' }, 'a model with no entry gets the top-level key');
  assert.deepEqual(resolveWindow(owner, {}), { window: 333000, source: 'top' });
  assert.deepEqual(resolveWindow({ modelSettings: { m: { autoCompactWindow: 250000 } } }, {}, 'm'), { window: 250000, source: 'model' });
  assert.deepEqual(resolveWindow({}, {}, 'm'), { window: 'auto', source: 'default' });
  assert.deepEqual(resolveWindow(null, {}), { window: 'auto', source: 'default' });
});
test('an entry without the key, or with a value Claude Code\'s schema drops, falls through to the top-level key', () => {
  assert.deepEqual(resolveWindow({ autoCompactWindow: 400000, modelSettings: { m: { effortLevel: 'high' } } }, {}, 'm'), { window: 400000, source: 'top' });
  assert.deepEqual(resolveWindow({ autoCompactWindow: 400000, modelSettings: { m: { autoCompactWindow: 50000 } } }, {}, 'm'), { window: 400000, source: 'top' });
  assert.deepEqual(resolveWindow({ autoCompactWindow: 99999 }, {}), { window: 'auto', source: 'default' }, 'below the 100000 floor the top-level key is dropped');
  assert.deepEqual(resolveWindow({ autoCompactWindow: '400000' }, {}), { window: 'auto', source: 'default' });
});
test('a [1m] suffix names the same model on either side', () => {
  assert.equal(resolveWindow({ modelSettings: { 'claude-opus-5-5': { autoCompactWindow: 300000 } } }, {}, 'claude-opus-5-5[1m]').window, 300000);
  assert.equal(resolveWindow({ modelSettings: { 'claude-opus-5-5[1m]': { autoCompactWindow: 300000 } } }, {}, 'claude-opus-5-5').window, 300000);
});
test('CLAUDE_CODE_AUTO_COMPACT_WINDOW beats both settings keys, takes k/m suffixes, and is raised to the floor', () => {
  assert.deepEqual(resolveWindow(owner, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k' }, 'claude-fable-5-2'), { window: 200000, source: 'env' });
  assert.deepEqual(resolveWindow(owner, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1m' }), { window: 1000000, source: 'env' });
  assert.deepEqual(resolveWindow(owner, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '5000' }), { window: 100000, source: 'env' });
  assert.deepEqual(resolveWindow(owner, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: 'lots' }), { window: 333000, source: 'top' }, 'an unparseable value is ignored');
  assert.deepEqual(resolveWindow({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '250000' } }, {}), { window: 250000, source: 'env' }, 'the settings env block reaches every session');
  assert.equal(parseTokenCount('1.5m'), 1500000); assert.equal(parseTokenCount(''), null); assert.equal(parseTokenCount(undefined), null);
});
test('compactPoint is window - 33000: 333000 gave the 300K the transcripts show, 400000 gives 367000', () => {
  assert.equal(compactPoint(333000), 300000); assert.equal(compactPoint(400000), 367000);
  assert.equal(describeWindow(400000), '400K window (compacts ~367K)');
  assert.equal(describeWindow('auto'), 'auto (400K documented) window (compacts ~367K)');
});
test('bashTimeoutCeilingMs reads settings.json env; 600000 when unset, missing or not a number', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'home ')); // a home folder with a space
  assert.equal(bashTimeoutCeilingMs(home), 600000);
  mkdirSync(path.join(home, '.claude')); const f = path.join(home, '.claude', 'settings.json');
  writeFileSync(f, JSON.stringify({ env: { BASH_MAX_TIMEOUT_MS: '7200000' } })); assert.equal(bashTimeoutCeilingMs(home), 7200000);
  writeFileSync(f, JSON.stringify({ env: { BASH_MAX_TIMEOUT_MS: 'soon' } })); assert.equal(bashTimeoutCeilingMs(home), 600000);
  writeFileSync(f, '{ not json'); assert.equal(bashTimeoutCeilingMs(home), 600000);
});
test('claudeProjectDirName: every non-alphanumeric character becomes a dash', () => {
  assert.equal(claudeProjectDirName('C:\\Users\\Gage Bachik\\projects\\optimus'), 'C--Users-Gage-Bachik-projects-optimus');
  assert.equal(claudeProjectDirName('/Users/gage/my.proj_x'), '-Users-gage-my-proj-x');
});

const boundary = (o: { trigger?: string; pre: number; precomputed?: boolean; version?: string; uuid?: string }) => JSON.stringify({ parentUuid: null, type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', uuid: o.uuid ?? 'u', compactMetadata: { trigger: o.trigger ?? 'auto', preTokens: o.pre, postTokens: 9000, ...(o.precomputed ? { precomputed: true } : {}) }, version: o.version ?? '2.1.336' });
// A tool result that quotes a boundary: in the file its quotes are escaped, so it is not a boundary.
const quoted = JSON.stringify({ type: 'user', uuid: 'q', message: { role: 'user', content: [{ type: 'tool_result', content: boundary({ pre: 1 }) }] } });

test('linesContaining finds lines last-first across chunk borders, once each, without a trailing newline', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lc-')), f = path.join(dir, 't.jsonl');
  const filler = (i: number) => JSON.stringify({ type: 'assistant', uuid: `f${i}`, text: 'x'.repeat(300 + (i % 7) * 31) });
  const lines: string[] = []; for (let i = 0; i < 400; i++) { lines.push(filler(i)); if (i % 50 === 0) lines.push(boundary({ pre: 300000 + i, uuid: `b${i}` })); if (i === 123) lines.push(quoted); }
  writeFileSync(f, lines.join('\n')); // no trailing newline
  for (const chunkBytes of [64, 1000, 4096, 1 << 22]) {
    const got = [...linesContaining(f, '"subtype":"compact_boundary"', { chunkBytes })].map((l) => JSON.parse(l).uuid);
    assert.deepEqual(got, ['b350', 'b300', 'b250', 'b200', 'b150', 'b100', 'b50', 'b0'], `chunk ${chunkBytes}`);
  }
  assert.deepEqual([...compactBoundaries(f)].map((e) => e.compactMetadata.preTokens), [300350, 300300, 300250, 300200, 300150, 300100, 300050, 300000]);
  assert.deepEqual([...linesContaining(path.join(dir, 'missing.jsonl'), 'x')], []);
  assert.deepEqual([...linesContaining(f, '"subtype":"compact_boundary"', { deadline: Date.now() - 1 })], [], 'a passed deadline stops the scan');
});
test('versionAtLeast and median', () => {
  assert.ok(versionAtLeast('2.1.336', '2.1.336')); assert.ok(versionAtLeast('2.2.0', '2.1.336')); assert.ok(versionAtLeast('2.1.1000', '2.1.336'));
  assert.ok(!versionAtLeast('2.1.332', '2.1.336')); assert.ok(!versionAtLeast(undefined, '2.1.336')); assert.ok(!versionAtLeast('dev', '2.1.336'));
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([4, 1, 3, 2]), 2.5);
});
test('observedCompactions: auto and not precomputed, main transcripts only, this Claude Code or newer, recent files, newest first', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'projects-')), p1 = path.join(root, 'C--proj-one'), p2 = path.join(root, 'C--proj-two');
  mkdirSync(path.join(p1, 's1', 'subagents'), { recursive: true }); mkdirSync(p2);
  const now = Date.now(), touch = (f: string, daysAgo: number) => utimesSync(f, new Date(now - daysAgo * 86400000), new Date(now - daysAgo * 86400000));
  const newer = path.join(p1, 's1.jsonl'), older = path.join(p2, 's2.jsonl'), stale = path.join(p2, 's3.jsonl'), agent = path.join(p1, 's1', 'subagents', 'agent-a1.jsonl');
  writeFileSync(newer, [boundary({ pre: 361000 }), boundary({ pre: 250000, precomputed: true }), boundary({ pre: 605000, trigger: 'manual' }), boundary({ pre: 300000, version: '2.1.332' }), quoted, boundary({ pre: 365000 })].join('\n') + '\n');
  writeFileSync(older, boundary({ pre: 367000 }) + '\n'); touch(older, 3);
  writeFileSync(stale, boundary({ pre: 111000 }) + '\n'); touch(stale, 30);
  writeFileSync(agent, boundary({ pre: 222000 }) + '\n');
  writeFileSync(path.join(root, 'stray.jsonl'), boundary({ pre: 999000 }) + '\n'); // not inside a project folder
  assert.deepEqual(observedCompactions(root), [365000, 361000, 367000]);
  assert.deepEqual(observedCompactions(root, { max: 2 }), [365000, 361000]);
  assert.deepEqual(observedCompactions(root, { minVersion: '2.1.300' }), [365000, 300000, 361000, 367000]);
  assert.deepEqual(observedCompactions(root, { days: 60 }), [365000, 361000, 367000, 111000]);
  assert.deepEqual(observedCompactions(path.join(root, 'nowhere')), []);
});
