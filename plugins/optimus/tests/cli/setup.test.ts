import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
const { setup, defaultDeviceId, applySettings, effectiveWindowLines, FREEHAND_STYLE } = await import('../../src/cli/setup.js');
const homeWith = (settings: unknown) => { const home = mkdtempSync(path.join(tmpdir(), 'home ')); mkdirSync(path.join(home, '.claude')); if (settings !== undefined) writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(settings)); return home; };
const settingsOf = (home: string) => JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
const backups = (home: string) => readdirSync(path.join(home, '.claude')).filter((f) => f.startsWith('settings.json.bak-')).length;
const run = (home: string, opts: object = {}) => { const lines: string[] = []; setup(home, { device: 'x', print: (l: string) => lines.push(l), ...opts }); return lines; };
test('setup writes autoCompactWindow with a backup and persists deviceId', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'home-')); mkdirSync(path.join(home, '.claude'));
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark' }));
  setup(home, { device: 'Mac Mini.local', print: () => {} });
  const s = JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.equal(s.autoCompactWindow, 400000); assert.equal(s.theme, 'dark');
  assert.ok(readdirSync(path.join(home, '.claude')).some((f) => f.startsWith('settings.json.bak-')));
  assert.equal(JSON.parse(readFileSync(path.join(process.env.OPTIMUS_HOME!, 'config.json'), 'utf8')).deviceId, 'mac-mini');
  assert.equal(defaultDeviceId('Gages-MacBook-Pro.local'), 'gages-macbook-pro');
});
test('kb doctor prints no ExperimentalWarning from the FTS5 probe', async () => {
  const { spawnSync } = await import('node:child_process');
  const home = mkdtempSync(path.join(tmpdir(), 'home-'));
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', '..', 'dist', 'kb.js'), 'doctor'], { encoding: 'utf8', env: { ...process.env, HOME: home, OPTIMUS_HOME: path.join(home, '.pm') } });
  assert.match(r.stdout, /PASS\s+sqlite-fts5/); assert.doesNotMatch(r.stderr, /ExperimentalWarning/);
});

test('setup --append-claude-md appends LF text even from a CRLF checkout (Windows, core.autocrlf=true)', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'home-')); mkdirSync(path.join(home, '.claude')); writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# mine\n');
  setup(home, { device: 'x', appendClaudeMd: true, print: () => {} });
  const t = readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8');
  assert.ok(t.includes('## Compaction instructions (optimus)')); assert.ok(!t.includes('\r'), 'no CR in the appended block');
});

// The owner's settings on 2026-12-03: top-level 333000 beside per-model "auto" entries, which replace it for those models.
const owner = () => ({ theme: 'dark', autoCompactWindow: 333000, modelSettings: { 'claude-opus-5-5': { effortLevel: 'medium', autoCompactWindow: 'auto' }, 'claude-fable-5-2': { autoCompactWindow: 'auto' } } });
test('setup leaves per-model "auto" alone, raises the top-level key, and prints the window in force per model', () => {
  const home = homeWith(owner()), lines = run(home), s = settingsOf(home);
  assert.equal(s.autoCompactWindow, 400000); assert.deepEqual(s.modelSettings, owner().modelSettings); assert.equal(s.theme, 'dark');
  const text = lines.join('\n');
  assert.match(text, /compaction window in force:\n  claude-opus-5-5: auto \(400K documented\) window \(compacts ~367K\)\n  claude-fable-5-2: auto \(400K documented\) window \(compacts ~367K\)\n  every other model: 400K window \(compacts ~367K\)/);
  assert.match(text, /kb setup --pin/);
});
test('setup raises a per-model number that is an older optimus value, and reports any other number without changing it', () => {
  const home = homeWith({ autoCompactWindow: 400000, modelSettings: { a: { autoCompactWindow: 333000 }, b: { autoCompactWindow: 200000 }, c: { autoCompactWindow: 250000 }, d: { autoCompactWindow: 400000 }, e: { effortLevel: 'high' }, f: 'odd' } });
  const lines = run(home), s = settingsOf(home);
  assert.deepEqual(s.modelSettings, { a: { autoCompactWindow: 400000 }, b: { autoCompactWindow: 400000 }, c: { autoCompactWindow: 250000 }, d: { autoCompactWindow: 400000 }, e: { effortLevel: 'high' }, f: 'odd' });
  assert.ok(lines.some((l) => /modelSettings\.a\.autoCompactWindow: 333000 -> 400000 \(333000 was an older optimus value\).*backup written/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /modelSettings\.b\.autoCompactWindow: 200000 -> 400000/.test(l)));
  assert.ok(lines.some((l) => /modelSettings\.c\.autoCompactWindow: 250000 is your own value, left as it is/.test(l)));
  assert.ok(lines.includes('  c: 250K window (compacts ~217K)'), lines.join('\n'));
});
test('setup --pin writes 400000 into every per-model entry', () => {
  const home = homeWith({ ...owner(), modelSettings: { ...owner().modelSettings, mine: { autoCompactWindow: 250000 }, bare: { effortLevel: 'low' } } });
  const lines = run(home, { pin: true }), s = settingsOf(home);
  for (const m of ['claude-opus-5-5', 'claude-fable-5-2', 'mine', 'bare']) assert.equal(s.modelSettings[m].autoCompactWindow, 400000, m);
  assert.equal(s.modelSettings['claude-opus-5-5'].effortLevel, 'medium');
  assert.ok(lines.some((l) => l.includes('modelSettings.claude-fable-5-2.autoCompactWindow: "auto" -> 400000 (--pin)')));
  assert.ok(lines.includes('  claude-fable-5-2: 400K window (compacts ~367K)')); assert.ok(!lines.some((l) => l.includes('kb setup --pin')));
});
test('setup writes env.BASH_MAX_TIMEOUT_MS two hours as a string, keeps other env keys, never overwrites a value, and --no-timeouts skips it', () => {
  const fresh = homeWith({ env: { FOO: '1' } }); const l1 = run(fresh);
  assert.deepEqual(settingsOf(fresh).env, { FOO: '1', BASH_MAX_TIMEOUT_MS: '7200000' }); assert.ok(l1.some((l) => l.includes('set env.BASH_MAX_TIMEOUT_MS: "7200000"') && l.includes('120 minutes')));
  const own = homeWith({ env: { BASH_MAX_TIMEOUT_MS: '900000' } }); const l2 = run(own);
  assert.equal(settingsOf(own).env.BASH_MAX_TIMEOUT_MS, '900000'); assert.ok(l2.some((l) => l.includes('env.BASH_MAX_TIMEOUT_MS already "900000", left as it is')));
  const skip = homeWith({}); run(skip, { noTimeouts: true }); assert.equal(settingsOf(skip).env, undefined);
  const none = homeWith(undefined); run(none); assert.equal(settingsOf(none).env.BASH_MAX_TIMEOUT_MS, '7200000'); // no settings.json yet
});
test('a second setup changes nothing: no rewrite, no second backup', () => {
  const home = homeWith(owner()); run(home); assert.equal(backups(home), 1);
  const before = readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'); const lines = run(home);
  assert.equal(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'), before); assert.equal(backups(home), 1);
  assert.ok(lines.some((l) => l.startsWith('autoCompactWindow already 400000 in '))); assert.ok(!lines.some((l) => l.includes('backup written')));
});
test('the output style is never set by default; --style writes the name Claude Code gives a plugin style', () => {
  const home = homeWith({ outputStyle: 'Explanatory' }); const l1 = run(home);
  assert.equal(settingsOf(home).outputStyle, 'Explanatory'); assert.ok(l1.some((l) => l.includes('off by default')));
  const l2 = run(home, { style: true });
  assert.equal(FREEHAND_STYLE, 'optimus:Freehand'); assert.equal(settingsOf(home).outputStyle, 'optimus:Freehand'); assert.ok(l2.some((l) => l.includes('set outputStyle: "optimus:Freehand" (was "Explanatory")')));
  // A style is a setting for every model; the person turning it on is told what that means for a Sonnet or Haiku session.
  assert.ok(l2.some((l) => l.includes('applies to every session on every model') && l.includes('written for frontier models')), l2.join('\n'));
  assert.ok(!l1.some((l) => l.includes('applies to every session on every model')));
});
test('applySettings is pure bookkeeping: changed lines only for edits; the env override shows in the effective lines', () => {
  const s: any = { autoCompactWindow: 400000, env: { BASH_MAX_TIMEOUT_MS: '7200000' } };
  assert.deepEqual(applySettings(s).changed, []); assert.equal(applySettings(s).info.length, 2);
  assert.deepEqual(effectiveWindowLines(s, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k' }), ['  every model: 200K window (compacts ~167K) from CLAUDE_CODE_AUTO_COMPACT_WINDOW, which overrides the settings']);
  assert.deepEqual(applySettings({ env: 'x' }).info.filter((l) => l.includes('env')), ['env is not an object, BASH_MAX_TIMEOUT_MS not written']);
});
test('output-styles/freehand.md: Freehand by name, replaces the coding instructions, is not forced, describes and does not rule', () => {
  const text = readFileSync(path.join(import.meta.dirname, '..', '..', 'output-styles', 'freehand.md'), 'utf8').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text); assert.ok(m, 'frontmatter');
  const fm = Object.fromEntries(m![1].split('\n').map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
  assert.equal(fm.name, 'Freehand'); assert.equal(fm['keep-coding-instructions'], 'false'); assert.ok(fm.description.length > 20);
  // Not forced: Sonnet 5.5 did 6.7 points better WITH the harness in the Freehand paper, and a forced style cannot be per model.
  assert.deepEqual(Object.keys(fm).sort(), ['description', 'keep-coding-instructions', 'name']);
  const body = m![2], words = body.trim().split(/\s+/).length;
  assert.ok(words >= 150 && words <= 300, `${words} words`);
  // Review 2026-12-03: the style states what the code delivers. The log is redacted and capped per event; the notes return up to
  // NOTES_CAP; `#optimus:full` leaves Claude Code's own Bash limit in force.
  assert.ok(!body.includes('searchable verbatim')); assert.ok(body.includes('secret-shaped values are stored as `[REDACTED:kind]`, and one event keeps up to 2,000,000 characters'));
  assert.ok(body.includes('its first 6,000 characters come back word for word after a compaction')); assert.ok(!body.includes('keeps it whole'));
  assert.ok(body.includes('whole up to its Bash limit, 30,000 characters by default; past that, a preview and a file path'));
  assert.doesNotMatch(body, /\b(must|always|never|do not|don't|should|IMPORTANT)\b/i);
  for (const fact of ['timeout', 'compaction', 'log search', 'Notes', 'meter', '#optimus:full', 'yours to decide']) assert.ok(body.includes(fact), fact);
});
