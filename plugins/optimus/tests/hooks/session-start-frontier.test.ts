import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-')); process.env.OPTIMUS_BANK = mkdtempSync(path.join(tmpdir(), 'bank-'));
process.env.OPTIMUS_TIER = 'frontier';
// The card reads the Bash ceiling from Claude Code's settings.json; point it at a temp directory so the owner's real file is never read.
const claudeDir = mkdtempSync(path.join(tmpdir(), 'claude-')); process.env.CLAUDE_CONFIG_DIR = claudeDir;
const { sessionStart, buildStartupBrief } = await import('../../src/hooks/session-start.js');
const { projectCard, runtimeFacts, bashTimeoutMinutes, RUNTIME_FACTS_TITLE } = await import('../../src/kb/card.js');
const { autoLine, decisionLine } = await import('../../src/kb/auto-register.js');
const { openDb } = await import('../../src/kb/db.js');
const { projectBrief } = await import('../../src/kb/brief.js');
const { historyLine } = await import('../../src/compaction/restore-brief.js');
const { paths } = await import('../../src/lib/paths.js');
/** Words that would make an injected line an instruction to the model. */
const IMPERATIVE = /\b(must|always|never|do not|don't|make sure|ensure|before you finish|record it|decide now|say so|keep your)\b/i;
const SESSION = '41574e94-0147-4212-9631-8c1334f21fe7'; // a real session id's length: the notes path is part of the card's size
const proj = mkdtempSync(path.join(tmpdir(), 'proj-')); writeFileSync(path.join(proj, '.kb.json'), JSON.stringify({ project_id: 'es', domain: 'trading', target: { environment: 'IBKR', subject: 'ES futures' }, facets: { risk: 'vol-target' } }));
const cfg = { project_id: 'es', domain: 'trading', target: { environment: 'IBKR', subject: 'ES futures' }, facets: { risk: 'vol-target' } };
const render = (sections: { title: string; items: string[] }[]) => sections.map((s) => `## ${s.title}\n${s.items.map((i) => `- ${i}`).join('\n')}`).join('\n');

test('frontier project card: project line, then the runtime facts in order (log, bank, notes, meter, offload), descriptive, measured', () => {
  const sections = projectCard(cfg, { tier: 'frontier', sessionId: SESSION, projectKey: 'es' }), text = render(sections);
  assert.deepEqual(sections.map((s) => s.title), ['Project es', RUNTIME_FACTS_TITLE]);
  assert.equal(sections[0].items[0], 'Domain trading; target IBKR × ES futures; facets risk=vol-target.');
  assert.deepEqual(sections[1].items.map((i) => i.split(':')[0]), ['Log', 'Bank', 'Notes', 'Meter', 'Offload']);
  const kb = paths.kbCli(), notes = paths.display(paths.notesFile('es', SESSION));
  assert.ok(text.includes(`\`${kb} log search "<words>"\``)); assert.ok(text.includes('`log read <ref>`')); assert.ok(text.includes('`log sql "<select>"`')); assert.ok(text.includes('`log schema` lists the tables'));
  assert.ok(text.includes('kb_write stores a finding in the bank, the only copy that syncs to the other machines')); assert.ok(text.includes(`\`${notes}\`: the first 6,000 chars written there return verbatim after a compaction`), 'the restore brief caps the notes at NOTES_CAP; the card says so');
  // Review 2026-12-03: each line says what the code delivers. The log stores redacted text; `meter` names this session (the newest
  // transcript of the folder may be another session's); `#optimus:full` cannot lift Claude Code's own 30,000-char Bash limit.
  assert.ok(text.includes('searchable as written, secret-shaped values aside (stored as [REDACTED:kind])')); assert.ok(!text.includes('searchable verbatim'));
  assert.ok(text.includes(`\`meter --session ${SESSION}\``));
  assert.ok(text.includes('`#optimus:full` anywhere in a command skips that, and the output arrives as Claude Code delivers it (whole up to its 30,000-char Bash limit; past that, a preview and a file path)')); assert.ok(!text.includes('keeps it whole'));
  assert.ok(text.includes('#optimus:full')); assert.ok(!notes.includes('\\'), 'forward slashes');
  assert.doesNotMatch(text, IMPERATIVE); assert.ok(!text.includes('record it as you go')); assert.ok(!text.includes('recall(id)'));
  // Target 900 chars. The two machine paths (the kb command, the notes file: ~170 chars on this machine) are not the card's to shorten.
  const plain = render(projectCard({ project_id: 'es', domain: 'trading' }, { tier: 'frontier', sessionId: SESSION, projectKey: 'es' }));
  assert.ok(plain.length - kb.length - notes.length - SESSION.length <= 1000, `fixed text ${plain.length - kb.length - notes.length - SESSION.length}`); assert.ok(plain.length <= 1300, `card ${plain.length}`);
  console.log(`frontier card: ${plain.length} chars (${plain.length - kb.length - notes.length} without the two paths); with target and facets ${text.length}`);
});
test('kb_brief has no session id: the card carries no notes line; the tier defaults from OPTIMUS_TIER', () => {
  const db = openDb(); try {
    const t = projectBrief(db, cfg, []).text;
    assert.ok(t.includes(`## ${RUNTIME_FACTS_TITLE}`)); assert.ok(!t.includes('- Notes:')); assert.ok(t.includes('## Project es\n- Domain trading'));
    assert.ok(projectBrief(db, cfg, [], 9000, new Date(), { tier: 'scaffold' }).text.includes('record it as you go'), 'an explicit tier wins');
  } finally { db.sql.close(); }
});
test('scaffold project card is the v1.7 card, string for string', () => {
  const s = projectCard({ project_id: 'es', domain: 'trading' }, { tier: 'scaffold', sessionId: SESSION });
  assert.deepEqual(s, [{ title: 'Project es', priority: 9, items: ['Domain trading. Large tool outputs are offloaded; recall(id) reopens them exactly. kb_brief({ project: "es" }) re-reads this brief; kb_find searches the bank. When you measure a number or learn why something failed, record it as you go: kb_write({ kind: "finding", title: "<one claim with the number>", domain: "trading", project: "es", tags: ["<2-3 concept words>"], attrs: { state: "observed" }, evidence: [{ kind: "path", ref: "<file>" }] }).'] }]);
});
test('the timeout line appears only when settings.json env raises the Bash ceiling above 600,000 ms', () => {
  const settings = path.join(claudeDir, 'settings.json');
  assert.equal(bashTimeoutMinutes(), null, 'no settings file');
  writeFileSync(settings, '{ not json'); assert.equal(bashTimeoutMinutes(), null);
  writeFileSync(settings, JSON.stringify({ env: { BASH_MAX_TIMEOUT_MS: '600000' } })); assert.equal(bashTimeoutMinutes(), null, 'the default ceiling is not news');
  assert.ok(!runtimeFacts({ sessionId: SESSION, projectKey: 'es' }).some((l) => /timeout/.test(l)));
  writeFileSync(settings, JSON.stringify({ env: { BASH_MAX_TIMEOUT_MS: '7200000' } })); assert.equal(bashTimeoutMinutes(), 120);
  assert.equal(runtimeFacts({ sessionId: SESSION, projectKey: 'es' }).at(-1), 'A Bash call may set its timeout up to 120 minutes.');
  writeFileSync(settings, '{}');
});
test('frontier startup with a .kb.json: the card with this session\'s notes path, under 9,000 chars', async () => {
  const r: any = await sessionStart({ session_id: SESSION, source: 'startup', cwd: proj });
  const t = r.hookSpecificOutput.additionalContext as string;
  assert.ok(t.includes('## Project es\n- Domain trading; target IBKR × ES futures; facets risk=vol-target.')); assert.ok(t.includes(`## ${RUNTIME_FACTS_TITLE}`));
  assert.ok(t.includes(paths.display(paths.notesFile('es', SESSION)))); assert.ok(!t.includes('record it as you go')); assert.ok(t.length <= 9000);
});
test('frontier startup with no .kb.json: the runtime facts without the bank line', async () => {
  const r: any = await sessionStart({ session_id: 'fy', source: 'startup', cwd: '/w/nokb' });
  const t = r.hookSpecificOutput.additionalContext as string;
  assert.ok(t.includes('Project memory active for nokb. No .kb.json here;')); assert.ok(t.includes('- Log: every session on this machine')); assert.ok(!t.includes('- Bank:')); assert.ok(t.includes('- Notes: `'));
  assert.ok(t.length <= 1500, String(t.length));
});
test('frontier compact: notes first, then Goal / Open items / Files / History; no notes file, no notes section', async () => {
  const dir = path.join(process.env.OPTIMUS_HOME!, 'sessions', 'fx', 'main'); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'task-state.json'), JSON.stringify({ goalFirst: 'build it', goalLatest: 'test it', constraints: ['must never push'], decisions: ['Decision: use sqlite'], files: [{ path: '/w/a.ts', action: 'Edit', at: '' }], commands: [], tests: [], openItems: ['ship'], errors: ['Error: boom'], exactValues: ['30001'], pointers: [] }));
  writeFileSync(path.join(dir, 'audit.json'), JSON.stringify({ missing: ['ship'] })); // left by an older version: never read
  const c: any = await sessionStart({ session_id: 'fx', source: 'compact', cwd: proj });
  const t = c.hookSpecificOutput.additionalContext as string;
  assert.deepEqual(t.split('\n').filter((l) => l.startsWith('## ')), ['## Goal', '## Open items', '## Files', '## History']);
  assert.ok(t.endsWith(historyLine('fx'))); assert.ok(!t.includes('must never push')); assert.ok(!t.includes('Omitted'));
  writeFileSync(paths.notesFile('es', 'fx'), 'Next: rerun the bisect from commit abc1234.\n');
  const n: any = await sessionStart({ session_id: 'fx', source: 'compact', cwd: proj });
  const tn = n.hookSpecificOutput.additionalContext as string;
  assert.ok(tn.indexOf('## Your notes') > 0 && tn.indexOf('## Your notes') < tn.indexOf('## Goal')); assert.ok(tn.includes('Next: rerun the bisect from commit abc1234.\n--- end of notes ---')); assert.ok(tn.length <= 9000);
  assert.equal(await sessionStart({ session_id: 'fx', source: 'compact', cwd: proj, agent_id: 'a1' }), undefined, 'main agent only');
});
test('the SessionStart model field picks the tier when nothing forces it', async () => {
  delete process.env.OPTIMUS_TIER;
  try {
    const son: any = await sessionStart({ session_id: 'fx', source: 'compact', cwd: proj, model: 'claude-sonnet-5-5' });
    assert.ok(son.hookSpecificOutput.additionalContext.includes('KEEP VERBATIM')); assert.ok(son.hookSpecificOutput.additionalContext.includes('## Your notes'), 'notes on every tier');
    const opus: any = await sessionStart({ session_id: 'fx', source: 'compact', cwd: proj, model: 'claude-opus-5-5' });
    assert.ok(!opus.hookSpecificOutput.additionalContext.includes('KEEP VERBATIM'));
  } finally { process.env.OPTIMUS_TIER = 'frontier'; }
});
test('SessionEnd deletes sessions/<id>/ and leaves the notes file', async () => {
  const { handler: end } = await import('../../src/hooks/session-end.js');
  const notes = paths.notesFile('es', 'fx'); assert.ok(existsSync(notes));
  await end({ session_id: 'fx', cwd: proj });
  assert.ok(!existsSync(path.join(process.env.OPTIMUS_HOME!, 'sessions', 'fx'))); assert.ok(existsSync(notes));
});
test('auto-register lines: frontier states facts; the default and scaffold are the v1.7 strings', () => {
  const a = { file: 'x/.kb.json', project_id: 'odds', domain: 'tooling', confidence: 'low' as const, reason: 'empty folder' }, known = ['ios', 'solana', 'trading', 'tooling'];
  const f = autoLine(a, known, 'frontier');
  assert.ok(f.startsWith('This folder was registered in the knowledge bank automatically: project `odds`, domain `tooling` (low confidence: empty folder).'));
  assert.ok(f.includes(`\`${paths.kbCli()} project init --domain <d>\` changes the domain and \`domain new\` creates one; the known domains are ios, solana, trading, tooling.`)); assert.doesNotMatch(f, IMPERATIVE); assert.ok(!f.includes('commit it'));
  const hi = autoLine({ ...a, confidence: 'high', reason: 'Swift files' }, known, 'frontier'); assert.ok(!hi.includes('project init')); assert.ok(hi.endsWith('The registration is the file `.kb.json` in this folder.'));
  assert.equal(autoLine(a, known), autoLine(a, known, 'scaffold')); assert.match(autoLine(a, known), /If the work turns out to be ios, solana, trading, run `.+ project init --domain <d>` here and say so; the first prompt usually settles it on its own\. The file is `\.kb\.json`; commit it when you commit\.$/);
  const d = { file: 'x/.kb.json', project_id: 'odds', domain: 'tooling', known };
  const df = decisionLine(d, 'frontier');
  assert.ok(df.includes('filed under `tooling` in the knowledge bank at low confidence')); assert.ok(df.includes('project init --domain <d>` run here changes the domain; the known domains are ios, solana, trading, tooling.'));
  assert.ok(df.includes('domain new <name> --facets a,b,c --gates g1,g2,g3 --keywords w1,w2,w3 --environment <where it runs> --subject <what it acts on>` creates a domain')); assert.ok(df.includes('kb_brief({ project: "odds" })'));
  assert.doesNotMatch(df, IMPERATIVE); assert.ok(!df.includes('AskUserQuestion')); assert.ok(df.length < decisionLine(d).length / 2 + 2 * paths.kbCli().length, `${df.length} vs ${decisionLine(d).length}`);
  assert.equal(decisionLine(d), decisionLine(d, 'scaffold')); assert.match(decisionLine(d), /^This folder was filed under `tooling` by a guess \(low confidence\) and this prompt did not settle it\. Decide now from the prompt alone/);
});
test('a first-startup brief with the auto line stays under 9,000 chars in total', () => {
  const a = { file: 'x/.kb.json', project_id: 'es', domain: 'trading', confidence: 'low' as const, reason: 'r'.repeat(300) };
  const dir = paths.projectDir('es');
  writeFileSync(path.join(dir, 'last-session.json'), JSON.stringify({ at: '2026-10-16T18:40:00Z', sessionId: 'old', cwd: proj, taskState: { goalFirst: 'g', goalLatest: 'l', constraints: [], decisions: Array.from({ length: 12 }, (_, i) => `Decision ${i} ${'d'.repeat(230)}`), files: Array.from({ length: 40 }, (_, i) => ({ path: `/w/${'p'.repeat(180)}/${i}.ts`, action: 'Edit', at: '' })), commands: [], tests: [], openItems: [], errors: [], exactValues: [], pointers: [] } }));
  for (const tier of ['frontier', 'scaffold'] as const) { const t = buildStartupBrief(proj, 'cap1', a, undefined, tier); assert.ok(t.length <= 9000, `${tier} ${t.length}`); assert.ok(t.startsWith('This folder was registered')); }
});

// Review 2026-12-03. Claude Code 2.1.336 sends no `model` on an interactive startup and UserPromptSubmit never carries one, so until the
// first assistant entry is in the transcript the tier is a guess. These run with no forced tier, which is how a real session runs.
const { userPrompt } = await import('../../src/hooks/user-prompt.js');
const { preCompact } = await import('../../src/hooks/pre-compact.js');
const { knownTier, defaultModelTier, tierFor, loadTierRecord } = await import('../../src/lib/tier.js');
const { readFileSync, appendFileSync } = await import('node:fs');
const ctxOf = (r: any): string => r?.hookSpecificOutput?.additionalContext ?? '';
const unforced = async (fn: () => Promise<void>) => { const was = process.env.OPTIMUS_TIER, wasModel = process.env.ANTHROPIC_MODEL; delete process.env.OPTIMUS_TIER; delete process.env.ANTHROPIC_MODEL; try { await fn(); } finally { process.env.OPTIMUS_TIER = was; if (wasModel !== undefined) process.env.ANTHROPIC_MODEL = wasModel; writeFileSync(path.join(claudeDir, 'settings.json'), '{}'); } };
const lowProject = (id: string) => { const d = mkdtempSync(path.join(tmpdir(), `${id}-`)); writeFileSync(path.join(d, '.kb.json'), JSON.stringify({ project_id: id, domain: 'tooling', auto: { registered: '2026-12-01', confidence: 'low', reason: 'empty folder' } })); return d; };
const userLine = (text: string) => JSON.stringify({ type: 'user', uuid: `u-${text.length}`, message: { role: 'user', content: text }, timestamp: '2026-12-03T10:00:00.000Z' }) + '\n';
const asstLine = (model: string) => JSON.stringify({ type: 'assistant', uuid: `a-${model}`, message: { model, role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, timestamp: '2026-12-03T10:00:05.000Z' }) + '\n';
// A project of its own: an earlier test leaves `es` a last-session record that fills the whole brief.
const proj2 = mkdtempSync(path.join(tmpdir(), 'proj2-')); writeFileSync(path.join(proj2, '.kb.json'), JSON.stringify({ project_id: 'es2', domain: 'trading' }));
const PROMPT = 'please tidy the wording of the opening paragraph and then tell me which of the two closing sentences reads better to you today';

test('a Sonnet session whose startup sent no model: the first prompt does not spend the folder\'s decision, and the first prompt that knows the model gets the v1.7 card once', async () => {
  await unforced(async () => {
    const d = lowProject('tg'), tp = path.join(mkdtempSync(path.join(tmpdir(), 'tr-')), 's.jsonl'), SID = 'tier-guess-sonnet';
    const kbJson = () => JSON.parse(readFileSync(path.join(d, '.kb.json'), 'utf8'));
    const start = ctxOf(await sessionStart({ session_id: SID, source: 'startup', cwd: d, transcript_path: tp }));
    assert.ok(start.includes(`## ${RUNTIME_FACTS_TITLE}`) && !start.includes('record it as you go'), 'nothing says which model: the frontier card, as before');
    assert.deepEqual(loadTierRecord(SID), { shown: 'frontier', guessed: true });
    writeFileSync(tp, userLine(PROMPT)); // what the transcript holds when the first UserPromptSubmit fires
    assert.equal(knownTier({ session_id: SID, transcript_path: tp }), null);
    const p1 = ctxOf(await userPrompt({ session_id: SID, cwd: d, transcript_path: tp, prompt: PROMPT }));
    assert.ok(!p1.includes('filed under'), 'no decision line on a guess: it was the frontier wording, for a Sonnet session\n' + p1);
    assert.equal(kbJson().auto.decided, undefined, 'and the once-per-folder mark is not spent');
    appendFileSync(tp, asstLine('claude-sonnet-5-5'));
    assert.equal(knownTier({ session_id: SID, transcript_path: tp }), 'scaffold');
    const p2 = ctxOf(await userPrompt({ session_id: SID, cwd: d, transcript_path: tp, prompt: PROMPT }));
    assert.ok(p2.startsWith('This folder was filed under `tooling` by a guess (low confidence) and this prompt did not settle it. Decide now from the prompt alone'), 'the v1.7 decision line, now that the tier is known\n' + p2);
    assert.ok(kbJson().auto.decided);
    assert.ok(p2.includes('The start-up brief was written before this session\'s model was known; the project card for this model:\n## Project tg\n- Domain tooling. Large tool outputs are offloaded; recall(id) reopens them exactly.'), p2);
    assert.ok(p2.includes('record it as you go: kb_write({ kind: "finding"') && !p2.includes(RUNTIME_FACTS_TITLE)); assert.ok(p2.length <= 9000);
    assert.deepEqual(loadTierRecord(SID), { shown: 'scaffold', guessed: false, tier: 'scaffold' });
    const p3 = ctxOf(await userPrompt({ session_id: SID, cwd: d, transcript_path: tp, prompt: PROMPT }));
    assert.ok(!p3.includes('record it as you go') && !p3.includes('filed under'), 'both once');
    // No .kb.json: the prompt hook says nothing but the correction.
    const bare = mkdtempSync(path.join(tmpdir(), 'bare-')), SID2 = 'tier-guess-bare';
    await sessionStart({ session_id: SID2, source: 'startup', cwd: bare });
    const b = ctxOf(await userPrompt({ session_id: SID2, cwd: bare, transcript_path: tp, prompt: 'hello' }));
    assert.ok(b.includes('## Project\n- Project memory active for') && b.includes('Large tool outputs are offloaded; recall(id) reopens them exactly. No .kb.json here;') && !b.includes(RUNTIME_FACTS_TITLE), b);
    assert.equal(await userPrompt({ session_id: SID2, cwd: bare, transcript_path: tp, prompt: 'hello' }), undefined);
  });
});
test('a frontier session whose startup sent no model: the guess was right, nothing is re-issued, and the decision line comes in frontier wording', async () => {
  await unforced(async () => {
    const d = lowProject('tf'), tp = path.join(mkdtempSync(path.join(tmpdir(), 'tr-')), 's.jsonl'), SID = 'tier-guess-opus';
    await sessionStart({ session_id: SID, source: 'startup', cwd: d, transcript_path: tp });
    writeFileSync(tp, userLine(PROMPT) + asstLine('claude-opus-5-5'));
    const p = ctxOf(await userPrompt({ session_id: SID, cwd: d, transcript_path: tp, prompt: PROMPT }));
    assert.ok(p.includes('filed under `tooling` in the knowledge bank at low confidence') && !p.includes('start-up brief was written before'), p);
    assert.equal(loadTierRecord(SID).guessed, false);
    // A model in the hook input is knowledge, not a guess.
    await sessionStart({ session_id: 'tier-known', source: 'startup', cwd: d, model: 'claude-sonnet-5-5' });
    assert.deepEqual(loadTierRecord('tier-known'), { tier: 'scaffold', shown: 'scaffold', guessed: false });
  });
});
test('with no model anywhere the startup tier follows the configured default model (ANTHROPIC_MODEL, then settings.json), else frontier', async () => {
  await unforced(async () => {
    const settings = path.join(claudeDir, 'settings.json');
    writeFileSync(settings, '{}'); assert.equal(defaultModelTier(), null); assert.equal(tierFor({}), 'frontier');
    writeFileSync(settings, JSON.stringify({ model: 'sonnet' })); assert.equal(defaultModelTier(), 'scaffold');
    const t = ctxOf(await sessionStart({ session_id: 'dm1', source: 'startup', cwd: proj2 }));
    assert.ok(t.includes('record it as you go') && !t.includes(RUNTIME_FACTS_TITLE), 'a machine whose default model is Sonnet starts on the v1.7 card');
    assert.deepEqual(loadTierRecord('dm1'), { shown: 'scaffold', guessed: true }, 'still a guess: --model can override the setting');
    writeFileSync(settings, JSON.stringify({ model: 'opus[1m]' })); assert.equal(defaultModelTier(), 'frontier');
    writeFileSync(settings, JSON.stringify({ model: 'default' })); assert.equal(defaultModelTier(), null);
    process.env.ANTHROPIC_MODEL = 'claude-haiku-5-5'; assert.equal(defaultModelTier(), 'scaffold'); delete process.env.ANTHROPIC_MODEL;
  });
});
test('a session continued under a new id (fork) gets its notes: copied to the new id\'s file, one line naming it, and returned at the next compaction', async () => {
  const OLD = 'aaaa1111-0000-4000-8000-000000000001', NEW = 'bbbb2222-0000-4000-8000-000000000002', LATE = 'cccc3333-0000-4000-8000-000000000003';
  const dir = mkdtempSync(path.join(tmpdir(), 'tr-')), derived = (id: string, from: string, via: string) => JSON.stringify({ type: 'derived-from', v: 1, sessionId: id, sessions: [{ type: 'claude_code_session', id: from, via }] }) + '\n';
  const tpNew = path.join(dir, `${NEW}.jsonl`); writeFileSync(tpNew, userLine('copied history') + derived(NEW, OLD, 'fork'));
  const NOTE = 'Plan: bisect from abc1234.\nDead end: the cache theory.\n';
  writeFileSync(paths.notesFile('es', OLD), NOTE);
  const line = ctxOf(await sessionStart({ session_id: NEW, source: 'fork', cwd: proj, transcript_path: tpNew }));
  const newFile = paths.notesFile('es', NEW);
  assert.equal(line, `This session continues session aaaa1111 under a new id, and the notes file goes by session id: this session's is \`${paths.display(newFile)}\`. The notes written under the earlier id (${NOTE.length} chars) were copied into it. The first 6,000 chars of that file return verbatim after a compaction.`);
  assert.doesNotMatch(line, IMPERATIVE); assert.equal(readFileSync(newFile, 'utf8'), NOTE);
  const restored = ctxOf(await sessionStart({ session_id: NEW, source: 'compact', cwd: proj, transcript_path: tpNew }));
  assert.ok(restored.includes(`## Your notes\n(verbatim from ${paths.display(newFile)})\nPlan: bisect from abc1234.`), restored);
  assert.equal(await sessionStart({ session_id: NEW, source: 'resume', cwd: proj, transcript_path: tpNew }), undefined, 'once the file exists, a resume injects nothing');
  // An ordinary resume keeps its id: its derived-from record names itself, and nothing is injected.
  const tpOld = path.join(dir, `${OLD}.jsonl`); writeFileSync(tpOld, derived(OLD, OLD, 'resume'));
  assert.equal(await sessionStart({ session_id: OLD, source: 'resume', cwd: proj, transcript_path: tpOld }), undefined);
  assert.equal(await sessionStart({ session_id: 'never-forked', source: 'resume', cwd: proj, transcript_path: tpOld }), undefined);
  // A fork whose SessionStart found no record yet (or ran before this version): PreCompact and the restore brief still find the notes.
  const tpLate = path.join(dir, `${LATE}.jsonl`); writeFileSync(tpLate, derived(LATE, OLD, 'fork'));
  const pre = await preCompact({ session_id: LATE, transcript_path: tpLate, cwd: proj });
  assert.ok(pre.rawStdout.includes('Dead end: the cache theory.') && pre.rawStdout.includes(paths.display(paths.notesFile('es', LATE))), pre.rawStdout);
  // No notes under the old id: the frontier tier is told the new path (its card named the old one); the scaffold tier was never told of notes.
  const EMPTY = 'dddd4444-0000-4000-8000-000000000004', tpE = path.join(dir, `${EMPTY}.jsonl`); writeFileSync(tpE, derived(EMPTY, 'eeee5555-0000-4000-8000-000000000005', 'fork'));
  await unforced(async () => { assert.equal(await sessionStart({ session_id: EMPTY, source: 'fork', cwd: proj, transcript_path: tpE, model: 'claude-sonnet-5-5' }), undefined); });
  const e = ctxOf(await sessionStart({ session_id: EMPTY, source: 'fork', cwd: proj, transcript_path: tpE }));
  assert.ok(e.includes(paths.display(paths.notesFile('es', EMPTY))) && !e.includes('were copied'), e);
  const c = ctxOf(await sessionStart({ session_id: EMPTY, source: 'compact', cwd: proj, transcript_path: tpE }));
  assert.ok(c.includes(`Notes file of this session, empty so far: \`${paths.display(paths.notesFile('es', EMPTY))}\`.`), 'the path survives a compaction even with nothing written');
});
test('Freehand selected on the scaffold tier: the v1.7 card is followed by the runtime facts the style refers to; not selected, the card is the v1.7 card alone', async () => {
  const settings = path.join(claudeDir, 'settings.json'), plain = { project_id: 'es', domain: 'trading' };
  const v17 = projectCard(plain, { tier: 'scaffold', sessionId: SESSION });
  await unforced(async () => {
    writeFileSync(settings, JSON.stringify({ outputStyle: 'optimus:Freehand' }));
    const s = projectCard(plain, { tier: 'scaffold', sessionId: SESSION });
    assert.deepEqual(s.map((x) => x.title), ['Project es', RUNTIME_FACTS_TITLE]); assert.deepEqual(s[0], v17[0], 'the v1.7 section is untouched');
    assert.ok(s[1].items.some((i) => i.startsWith('Notes: `')) && s[1].items.some((i) => i.startsWith('Meter: `meter --session')) && s[1].items.some((i) => i.includes('log search "<words>"')));
    const t = ctxOf(await sessionStart({ session_id: 'fh1', source: 'startup', cwd: proj2, model: 'claude-sonnet-5-5' }));
    assert.ok(t.includes('record it as you go') && t.includes(`## ${RUNTIME_FACTS_TITLE}`) && t.includes(paths.display(paths.notesFile('es2', 'fh1'))), t);
    const bare = ctxOf(await sessionStart({ session_id: 'fh2', source: 'startup', cwd: '/w/nokb2', model: 'claude-sonnet-5-5' }));
    assert.ok(bare.includes('recall(id) reopens them exactly.') && bare.includes('- Notes: `') && !bare.includes('- Bank:'), bare);
    // A project-level setting overrides the user's, as Claude Code layers them.
    const pd = mkdtempSync(path.join(tmpdir(), 'proj-style-')); mkdirSync(path.join(pd, '.claude')); writeFileSync(path.join(pd, '.claude', 'settings.json'), JSON.stringify({ outputStyle: 'default' }));
    assert.equal(projectCard(plain, { tier: 'scaffold', sessionId: SESSION, cwd: pd }).length, 1);
    writeFileSync(settings, '{}');
    assert.deepEqual(projectCard(plain, { tier: 'scaffold', sessionId: SESSION }), v17);
    const off = ctxOf(await sessionStart({ session_id: 'fh3', source: 'startup', cwd: proj2, model: 'claude-sonnet-5-5' }));
    assert.ok(off.includes('record it as you go') && !off.includes(RUNTIME_FACTS_TITLE));
  });
});
