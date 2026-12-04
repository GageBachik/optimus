import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-'));
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(path.join(tmpdir(), 'cc-')); // never the real settings.json: a selected Freehand style adds runtime facts to the scaffold card
process.env.OPTIMUS_TIER = 'scaffold'; // this file asserts the v1.7 strings and the blocking Stop; the frontier tier has its own test files
const { sessionStart } = await import('../../src/hooks/session-start.js');
test('resume/fork/subagent → nothing; compact → restore brief from task-state.json; startup → short card', async () => {
  assert.equal(await sessionStart({ session_id: 'x', source: 'resume', cwd: '/w/proj' }), undefined);
  assert.equal(await sessionStart({ session_id: 'x', source: 'fork', cwd: '/w/proj' }), undefined);
  assert.equal(await sessionStart({ session_id: 'x', source: 'compact', cwd: '/w/proj', agent_id: 'a1' }), undefined);
  const dir = path.join(process.env.OPTIMUS_HOME!, 'sessions', 'x', 'main'); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'task-state.json'), JSON.stringify({ goalFirst: 'build it', goalLatest: 'test it', constraints: [], decisions: [], files: [], commands: [], tests: [], openItems: ['ship'], errors: [], exactValues: [], pointers: [] }));
  const c: any = await sessionStart({ session_id: 'x', source: 'compact', cwd: '/w/proj' });
  assert.equal(c.hookSpecificOutput.hookEventName, 'SessionStart'); assert.ok(c.hookSpecificOutput.additionalContext.includes('build it')); assert.ok(c.hookSpecificOutput.additionalContext.length <= 9000);
  const s: any = await sessionStart({ session_id: 'y', source: 'startup', cwd: '/w/proj' }); assert.ok(s.hookSpecificOutput.additionalContext.includes('proj')); assert.ok(s.hookSpecificOutput.additionalContext.length < 500, 'short card (the runnable kb path is ~70 chars of it)');
});
test('startup in a project with a last-session record shows where it left off, with no command (DESIGN §3.11)', async () => {
  const { paths } = await import('../../src/lib/paths.js');
  const dir = paths.projectDir(paths.projectKey('/w/proj2'));
  writeFileSync(path.join(dir, 'last-session.json'), JSON.stringify({ at: '2026-10-16T18:40:00Z', sessionId: 'old', cwd: '/w/proj2', taskState: { goalFirst: 'wire the offload hook', goalLatest: 'fix the tail test', constraints: [], decisions: ['Decision: threshold 20000'], files: [{ path: '/w/proj2/src/offload.ts', action: 'Edit', at: '' }], commands: [], tests: [], openItems: ['run the live test'], errors: [], exactValues: [], pointers: [] } }));
  const s: any = await sessionStart({ session_id: 'z', source: 'startup', cwd: '/w/proj2' });
  const t = s.hookSpecificOutput.additionalContext; assert.ok(t.includes('Last session in this project')); assert.ok(t.includes('2026-10-16')); assert.ok(t.includes('run the live test')); assert.ok(t.includes('offload.ts')); assert.ok(t.length <= 9000);
});
test('v1.8: a stale audit.json from an older version is never read; the scaffold restore brief is the v1.7 one without the audit section', async () => {
  const dir = path.join(process.env.OPTIMUS_HOME!, 'sessions', 'x', 'main');
  writeFileSync(path.join(dir, 'audit.json'), JSON.stringify({ missing: ['ship'], present: [] }));
  const c: any = await sessionStart({ session_id: 'x', source: 'compact', cwd: '/w/proj' });
  const t = c.hookSpecificOutput.additionalContext as string;
  assert.ok(!t.includes('Omitted by compaction')); assert.ok(t.includes('## Open items\n- ship')); assert.ok(t.includes('KEEP VERBATIM'), 'scaffold keeps the checklist');
  assert.ok(!t.includes('## Your notes'), 'no notes file, no notes section');
});
test('scaffold compact with no task-state record and no transcript: the v1.7 line', async () => {
  const c: any = await sessionStart({ session_id: 'none', source: 'compact', cwd: '/w/proj' });
  assert.equal(c.hookSpecificOutput.additionalContext, 'Context was compacted. No task-state record was found for this session.');
});
