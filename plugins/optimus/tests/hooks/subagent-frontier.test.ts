import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-')); process.env.OPTIMUS_BANK = mkdtempSync(path.join(tmpdir(), 'bank-'));
process.env.OPTIMUS_TIER = 'frontier';
const { openDb } = await import('../../src/kb/db.js');
const { kbWrite } = await import('../../src/kb/write.js');
const { subagentStart } = await import('../../src/hooks/subagent-start.js');
const { paths } = await import('../../src/lib/paths.js');
const cwd = mkdtempSync(path.join(tmpdir(), 'proj-')); writeFileSync(path.join(cwd, '.kb.json'), JSON.stringify({ project_id: 'es', domain: 'trading' }));

test('frontier subagent brief: project, domain, what the bank tools and kb_write do, the log search; 600 chars at most; no findings, no instruction', async () => {
  const db = openDb(); const f = kbWrite(db, process.env.OPTIMUS_BANK!, { kind: 'finding', title: 'fixed-fractional beat fixed lot', domain: 'trading', project: 'es', attrs: { state: 'observed' }, evidence: [{ kind: 'commit', ref: 'abc' }] }, '2026-10-19T00:00:00Z'); db.sql.close();
  const r: any = await subagentStart({ session_id: 's', agent_id: 'a1', agent_type: 'general-purpose', cwd });
  const t = r.hookSpecificOutput.additionalContext as string;
  assert.equal(r.hookSpecificOutput.hookEventName, 'SubagentStart'); assert.ok(t.length <= 600, String(t.length));
  assert.ok(t.includes('project es, domain trading')); assert.ok(t.includes('kb_find, kb_brief and kb_compare read the knowledge bank'));
  assert.ok(t.includes("kb_write stores a finding in the synced bank; nothing else in this agent's transcript leaves this machine, though the transcript itself is searchable here afterwards"));
  assert.ok(t.endsWith(`${paths.kbCli()} log search "<words>".`));
  assert.ok(!t.includes(f.id), 'no findings list'); assert.ok(!t.includes('Findings that apply'));
  assert.doesNotMatch(t, /\b(must|always|never|do not|don't|before you finish|record it|keep your|summarize)\b/i); assert.ok(!t.includes('orchestrator will not'));
});
test('frontier subagent brief without a .kb.json names the folder and no domain', async () => {
  const r: any = await subagentStart({ session_id: 's', agent_id: 'a2', cwd: '/w/genibook' });
  const t = r.hookSpecificOutput.additionalContext as string; assert.ok(t.includes('project genibook.')); assert.ok(!t.includes('domain')); assert.ok(t.length <= 600);
});
