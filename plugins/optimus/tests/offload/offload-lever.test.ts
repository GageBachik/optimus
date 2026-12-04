import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
const { offload, FULL_OUTPUT_MARKER } = await import('../../src/offload/offload.js');
const { paths } = await import('../../src/lib/paths.js');
const { buildPlaceholder } = await import('../../src/offload/placeholder.js');
const out = Array.from({ length: 600 }, (_, i) => `line ${i} ${'y'.repeat(44)}`).join('\n'); // ~31K chars
const input = (tool: string, command: string, resp: unknown, extra: object = {}) => ({ hook_event_name: 'PostToolUse', session_id: 's-lever', tool_name: tool, tool_input: { command }, tool_response: resp, ...extra } as any);
const logLines = () => { const f = path.join(paths.logsDir(), 'hooks.log'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
const blobCount = () => readdirSync(paths.blobsDir()).filter((f) => f.length === 64).length;

test('#optimus:full anywhere in a Bash or PowerShell command keeps the output whole: no placeholder, no blob', () => {
  assert.equal(FULL_OUTPUT_MARKER, '#optimus:full');
  assert.equal(offload(input('Bash', 'cat big.log #optimus:full', { stdout: out, stderr: '', interrupted: false })), undefined);
  assert.equal(offload(input('PowerShell', 'Get-Content big.log  #optimus:full', { stdout: out, stderr: '', interrupted: false })), undefined);
  assert.equal(offload(input('Bash', '#optimus:full\nnpm test', { stdout: out, stderr: '', interrupted: false })), undefined);
  assert.equal(blobCount(), 0);
  const skipped = logLines().filter((l) => l.msg === 'offload skipped: #optimus:full');
  assert.equal(skipped.length, 3); assert.deepEqual(skipped[0].data, { tool: 'Bash', chars: out.length });
});
test('the marker is a shell lever only, is literal, and costs nothing below the threshold', () => {
  assert.ok(offload(input('Bash', 'cat big.log # optimus:full', { stdout: out, stderr: '', interrupted: false })), 'a near miss is offloaded as before');
  assert.ok(offload(input('Grep', '#optimus:full', { output: out + '\nx' })), 'another tool that happens to carry a command field');
  const n = logLines().length; assert.equal(offload(input('Bash', 'echo hi #optimus:full', { stdout: 'hi', stderr: '', interrupted: false })), undefined);
  assert.equal(logLines().length, n, 'a small output writes no log line');
});
test('every offload writes one `offload` log line with tool, chars and id16; the placeholder text is unchanged', () => {
  const text = out + '\nlogged';
  const before = logLines().filter((l) => l.msg === 'offload').length;
  const u = offload(input('Bash', 'cat other.log', { stdout: text, stderr: '', interrupted: false }, { session_id: 's-log' }))!.hookSpecificOutput.updatedToolOutput as any;
  const mine = logLines().filter((l) => l.msg === 'offload'); assert.equal(mine.length, before + 1);
  const data = mine.at(-1).data; assert.equal(mine.at(-1).level, 'info');
  assert.deepEqual(Object.keys(data), ['tool', 'chars', 'id16']); assert.equal(data.tool, 'Bash'); assert.equal(data.chars, text.length); assert.match(data.id16, /^[0-9a-f]{16}$/);
  assert.equal(u.stdout, buildPlaceholder({ text, chars: text.length, lines: text.split('\n').length, id16: data.id16, seen: false, headLines: 30, tailLines: 15 }));
  assert.equal(u.stdout.split('\n')[30], `…[556 lines offloaded · id ${data.id16} · recall(id="${data.id16}", offset=0) pages the full ${text.length.toLocaleString('en-US')} chars]…`);
  offload(input('Bash', 'cat other.log', { stdout: text, stderr: '', interrupted: false }, { session_id: 's-log' })); // the "same output" pointer is an offload too
  assert.equal(logLines().filter((l) => l.msg === 'offload').length, before + 2);
});
test('saveConfig merges the offload and log objects key by key (a shallow merge replaced the whole object)', () => {
  paths.saveConfig({ offload: { thresholdChars: 50000, headLines: 10 }, log: { retainDays: 90 }, deviceId: 'd1' });
  paths.saveConfig({ offload: { tailLines: 5 } }); paths.saveConfig({ log: {} }); paths.saveConfig({ bankDir: '/b' });
  assert.deepEqual(paths.config(), { offload: { thresholdChars: 50000, headLines: 10, tailLines: 5 }, log: { retainDays: 90 }, deviceId: 'd1', bankDir: '/b' });
  paths.saveConfig({ offload: { thresholdChars: 12000 } }); assert.deepEqual(paths.config().offload, { thresholdChars: 12000, headLines: 10, tailLines: 5 });
  assert.equal(offload(input('Bash', 'x', { stdout: out.slice(0, 11000), stderr: '', interrupted: false })), undefined, 'the saved threshold is the one offload reads');
});
