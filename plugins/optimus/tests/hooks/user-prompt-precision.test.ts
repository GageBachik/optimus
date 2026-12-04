import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-')); process.env.OPTIMUS_BANK = mkdtempSync(path.join(tmpdir(), 'bank-'));
process.env.OPTIMUS_TIER = 'frontier';
const { openDb } = await import('../../src/kb/db.js');
const { installTemplate } = await import('../../src/kb/templates.js');
const { loadTemplate } = await import('../../src/kb/templates-yaml.js');
const { kbWrite } = await import('../../src/kb/write.js');
const { userPrompt } = await import('../../src/hooks/user-prompt.js');
const { stripPasted, recallBrief } = await import('../../src/kb/brief.js');
const { loadState, saveState } = await import('../../src/lib/session-state.js');
const { paths } = await import('../../src/lib/paths.js');
const { deferAsk } = await import('../../src/lib/pending-ask.js');
const { draftsFile } = await import('../../src/compaction/drafts.js');
const bank = process.env.OPTIMUS_BANK!, now = '2026-11-20T00:00:00Z';
const project = (id: string, extra: object = {}) => { const d = mkdtempSync(path.join(tmpdir(), `${id}-`)); writeFileSync(path.join(d, '.kb.json'), JSON.stringify({ project_id: id, domain: 'tooling', ...extra })); return d; };
const ctx = (r: any): string => r?.hookSpecificOutput?.additionalContext ?? '';
// Synthetic concepts and figures: nothing here is a real measurement.
const SIZING = 'Synthetic kelly sizing at 0.31 of full kelly kept the paper book above water in 41 of 50 runs';
const QUEUE = 'Synthetic queue position model moved 12% of paper fills one tick earlier';
const TAGS = ['walrus cache', 'ferret index', 'otter queue', 'badger lock', 'heron buffer', 'marten shard', 'stoat ledger', 'lynx router', 'tapir spool', 'gecko mirror'];
const HERD = ['bison gate', 'ibex ramp', 'okapi vault', 'quoll relay', 'saiga mesh', 'tahr latch', 'urial queue', 'vole cache', 'wombat pipe', 'yak shard', 'zebu ring', 'civet node', 'dingo port', 'eland bus', 'fossa lane', 'gaur tier'];
{
  const db = openDb(); installTemplate(db, loadTemplate('templates/tooling.yaml'));
  const f = (title: string, tags: string[], project = 'lab') => kbWrite(db, bank, { kind: 'finding', title, domain: 'tooling', project, tags, attrs: { state: 'observed', gate: 'local' }, evidence: [{ kind: 'path', ref: 'README.md' }] }, now);
  f(SIZING, ['kelly sizing']); f(QUEUE, ['queue position model']);
  TAGS.forEach((t, i) => f(`Synthetic ${t} trial ${i} held 9${i}% of its 40 samples`, [t], 'zoo'));
  HERD.forEach((t, i) => f(`Synthetic ${t} sample ${i} kept 6${i % 10}% of its 25 rows`, [t], 'herd'));
  f('Synthetic lone walrus measured 17 ms over 20 runs', ['walrus'], 'zoo');
  db.sql.close();
}
const cwd = project('precise');

test('stripPasted removes every pasted block, with the attribute Claude Code repeats in the closing tag, and a block cut off before its end', () => {
  assert.equal(stripPasted('before <pasted_content id="5e38">\nkelly sizing\n</pasted_content id="5e38"> after').replace(/\s+/g, ' '), 'before after');
  assert.equal(stripPasted('a <pasted_content id="1">x</pasted_content id="1"> b <pasted_content id="2">y</pasted_content id="2"> c').replace(/\s+/g, ' '), 'a b c');
  assert.equal(stripPasted('keep this <pasted_content id="9">never closed kelly sizing').trim(), 'keep this');
  assert.equal(stripPasted('no paste here'), 'no paste here');
});
test('stripPasted: a typed mention of the tag is the user\'s own text; a block that holds another block ends at its own closing tag', async () => {
  const typed = 'why does the <pasted_content> strip drop kelly sizing findings?';
  assert.equal(stripPasted(typed), typed, 'a bare tag is not a paste: real blocks carry an id');
  assert.equal(stripPasted('is <pasted_content>x</pasted_content> stripped?'), 'is <pasted_content>x</pasted_content> stripped?');
  assert.ok(ctx(await userPrompt({ session_id: 'sp1', cwd, prompt: typed })).includes(SIZING), 'so the words after it still recall');
  const nested = 'look at <pasted_content id="aa11">log line\n<pasted_content id="bb22">inner</pasted_content id="bb22">\nan essay on kelly sizing, the rest</pasted_content id="aa11"> my question about queues';
  assert.equal(stripPasted(nested).replace(/\s+/g, ' '), 'look at my question about queues');
  assert.equal(await userPrompt({ session_id: 'sp2', cwd, prompt: nested }), undefined, 'the outer paste names kelly sizing; the user did not');
});

test('a concept named only inside a pasted block is not recalled; the same words typed by the user are', async () => {
  const pasted = `read this and tell me what you think\n<pasted_content id="5e38">\nAn essay that mentions kelly sizing and the queue position model at length.\n</pasted_content id="5e38">`;
  assert.equal(await userPrompt({ session_id: 'p1', cwd, prompt: pasted }), undefined, 'the paste names both concepts; the user named neither');
  const t = ctx(await userPrompt({ session_id: 'p1', cwd, prompt: 'what did we learn about kelly sizing?' }));
  assert.ok(t.includes(SIZING) && t.includes('Knowledge bank on kelly sizing'), t);
});

test('a multi-token alias matches only where its tokens are adjacent (alias length + 1 prompt tokens, any order); scattered words do not', async () => {
  const scattered = 'the kelly criterion came up in a long talk about many other unrelated things before anyone asked about position sizing';
  assert.equal(await userPrompt({ session_id: 'a1', cwd, prompt: scattered }), undefined, '"kelly" and "sizing" eleven tokens apart are not "kelly sizing"');
  assert.ok(ctx(await userPrompt({ session_id: 'a2', cwd, prompt: 'is the sizing by kelly still right?' })).includes(SIZING), 'reversed, a stopword between: still adjacent');
  assert.ok(ctx(await userPrompt({ session_id: 'a3', cwd, prompt: 'kelly fractional sizing please' })).includes(SIZING), 'one foreign token inside the window (2 + 1) is allowed');
  assert.equal(await userPrompt({ session_id: 'a4', cwd, prompt: 'kelly was right about fractional bet sizing' }), undefined, 'two foreign tokens between is outside the window');
  assert.ok(ctx(await userPrompt({ session_id: 'a5', cwd, prompt: 'how good is the model of queue position here' })).includes(QUEUE), 'three tokens, any order');
  assert.equal(await userPrompt({ session_id: 'a6', cwd, prompt: 'the queue was long and my position in the new pricing model is unclear' }), undefined, 'three tokens spread over a sentence');
});

test('the paste rule: far more concepts than a typed prompt names (over 24) gets one line naming the first 6 and no findings, and marks nothing as briefed', async () => {
  const many = `compare ${[...TAGS, ...HERD].join(', then ')} for me`;
  const t = ctx(await userPrompt({ session_id: 'o1', cwd, prompt: many }));
  assert.equal(t, `26 bank concepts appear in this prompt (${TAGS.slice(0, 6).join(', ')}, …); kb_find({ concept: "<name>" }) or kb_compare opens any.`);
  assert.deepEqual(loadState('o1').briefed, [], 'nothing marked');
  assert.equal(loadState('o1').lastBrief, undefined, 'the notice is not cached as the last brief');
  const next = ctx(await userPrompt({ session_id: 'o1', cwd, prompt: 'what about the walrus cache alone?' }));
  assert.ok(next.includes('Synthetic walrus cache trial 0'), 'a later prompt naming one of them still gets its finding\n' + next);
  const eight = ctx(await userPrompt({ session_id: 'o2', cwd, prompt: `compare ${TAGS.slice(0, 8).join(', then ')} for me` }));
  assert.ok(eight.includes(`## Knowledge bank on ${TAGS.slice(0, 8).join(', ')}\n`), 'exactly 8 is a recall brief with no notice, and the heading names them in prompt order\n' + eight);
  assert.equal((eight.match(/^- /gm) ?? []).length, 5, 'five findings per prompt'); assert.ok(!eight.includes('bank concepts'));
  // Every finding of every named concept already shown to this agent: nothing is new, so nothing is said (the line used to come every time).
  const db = openDb(); const s = loadState('o3'); s.briefed = (db.sql.prepare("SELECT id FROM note WHERE kind='finding'").all() as { id: string }[]).map((r) => r.id); saveState('o3', s); db.sql.close();
  assert.equal(await userPrompt({ session_id: 'o3', cwd, prompt: many }), undefined);
});
test('a detailed typed prompt (9-24 concepts) still gets its five findings, for the concepts named first, with the count after them', async () => {
  // Review 2026-12-03: 8 of 116 typed prompts of 200-500 chars named more than 8 concepts on the owner's bank and got the line alone.
  const typed = `we changed the ${TAGS[0]} last week and since then the ${TAGS[1]} is slower, the ${TAGS[2]} backs up and the ${TAGS[3]} is held longer; does the ${TAGS[4]} or the ${TAGS[5]} explain it, or is it the ${TAGS[6]}, the ${TAGS[7]}, the ${TAGS[8]} or the ${TAGS[9]}?`;
  const t = ctx(await userPrompt({ session_id: 't1', cwd, prompt: typed }));
  assert.ok(t.includes(`## Knowledge bank on ${TAGS.slice(0, 8).join(', ')}\n`), t);
  assert.equal((t.match(/^- Synthetic/gm) ?? []).length, 5, 'five findings, as in v1.7');
  assert.ok(t.endsWith(`10 bank concepts with findings appear in this prompt; the findings above are for the first 8 named, and kb_find({ concept: "<name>" }) or kb_compare opens the others (${TAGS[8]}, ${TAGS[9]}).`), t);
  assert.ok(!/Synthetic (tapir spool|gecko mirror)/.test(t), 'the findings are those of the first eight');
  assert.equal(loadState('t1').briefed.length, 5); assert.ok(loadState('t1').lastBrief, 'a brief with findings is cached as the last brief');
  // A concept counts when it has a finding this agent has not seen: after the five above, five of the ten are left, so no notice.
  const again = ctx(await userPrompt({ session_id: 't1', cwd, prompt: typed }));
  assert.equal((again.match(/^- Synthetic/gm) ?? []).length, 5); assert.ok(!again.includes('bank concepts'), again);
  assert.equal(await userPrompt({ session_id: 't1', cwd, prompt: typed }), undefined, 'and then nothing is new');
});
test('a one-word alias inside a matched longer alias is not a second concept', async () => {
  // "walrus" is a concept of its own; in "walrus cache" it is part of that name (vwap in "vwap bands" on the owner's bank).
  const eight = ctx(await userPrompt({ session_id: 'n1', cwd, prompt: `compare ${TAGS.slice(0, 8).join(', then ')} for me` }));
  assert.ok(eight.includes(`## Knowledge bank on ${TAGS.slice(0, 8).join(', ')}\n`) && !eight.includes('bank concepts'), eight);
  const own = ctx(await userPrompt({ session_id: 'n2', cwd, prompt: 'is the walrus cache related to what we know about the walrus on its own?' }));
  assert.ok(own.includes('## Knowledge bank on walrus cache, walrus\n') && own.includes('Synthetic lone walrus'), 'named on its own elsewhere in the prompt, it counts\n' + own);
});

test('the heading names at most 8 concepts, projects and phrases', () => {
  const db = openDb();
  try {
    // 8 concepts (the cap for findings) plus a named project: 9 names, 8 shown.
    const state = loadState('h1');
    const r = recallBrief(db, { project_id: 'precise', domain: 'tooling' }, `compare ${TAGS.slice(0, 8).join(', then ')} with the lab project`, state)!;
    const heading = r.text.split('\n').find((l: string) => l.startsWith('## Knowledge bank on '))!;
    assert.equal(heading, `## Knowledge bank on ${TAGS.slice(0, 8).join(', ')}, …`);
  } finally { db.sql.close(); }
});

test('a finding fitBrief had no room for is not marked briefed, so a later prompt still offers it', () => {
  const db = openDb();
  try {
    const state = loadState('fit1'), cfg = { project_id: 'precise', domain: 'tooling' }, prompt = `compare ${TAGS.slice(0, 5).join(', then ')}`;
    const small = recallBrief(db, cfg, prompt, state, new Date(), 700)!;
    assert.ok(small.text.length <= 700); const shown = (small.text.match(/^- /gm) ?? []).length; assert.ok(shown >= 1 && shown < 5, small.text);
    assert.equal(state.briefed.length, shown, 'only the lines that survived the fit are marked');
    const rest = recallBrief(db, cfg, prompt, state)!; assert.equal((rest.text.match(/^- /gm) ?? []).length, 5 - shown, 'the rest come with the next prompt');
    assert.equal(recallBrief(db, cfg, prompt, loadState('fit2'), new Date(), 120), null, 'no room for one whole finding: nothing injected');
    assert.deepEqual(loadState('fit2').briefed, []);
  } finally { db.sql.close(); }
});

test('pasted text does not settle a guessed domain; the same words typed do', async () => {
  { const db = openDb(); installTemplate(db, loadTemplate('templates/trading.yaml')); db.sql.close(); }
  const low = { auto: { registered: '2026-11-20', confidence: 'low', reason: 'empty folder' } };
  const words = 'backtest the momentum strategy and report sharpe and drawdown for the futures portfolio';
  const d1 = project('guess1', low);
  await userPrompt({ session_id: 's1', cwd: d1, prompt: `summarise <pasted_content id="a1">${words}</pasted_content id="a1">` });
  const c1 = JSON.parse(readFileSync(path.join(d1, '.kb.json'), 'utf8'));
  assert.equal(c1.domain, 'tooling'); assert.equal(c1.auto.confidence, 'low'); assert.equal(c1.auto.decided, undefined, 'nor does a paste spend the once-per-folder decision line');
  const d2 = project('guess2', low);
  await userPrompt({ session_id: 's2', cwd: d2, prompt: words });
  assert.equal(JSON.parse(readFileSync(path.join(d2, '.kb.json'), 'utf8')).domain, 'trading', 'control: the typed words settle it');
});

test('head line + recall + domain findings + deferred ask are one budget: the joined output stays under 9,000 characters and what did not fit is not lost', async () => {
  const long = (i: number) => `Synthetic emu ledger run ${i} ${'kept its padded synthetic title going '.repeat(47)}for 7${i}% of 30 samples`;
  { const db = openDb();
    for (let i = 0; i < 5; i++) kbWrite(db, bank, { kind: 'finding', title: long(i), domain: 'tooling', project: 'emu', tags: ['emu ledger'], attrs: { state: 'observed', gate: 'local' }, evidence: [{ kind: 'path', ref: 'README.md' }] }, now);
    db.sql.close(); }
  // A low-confidence folder (the ~1.9K decision line), a concept with five ~1.5K findings, and a parked ask.
  const d = project('budget', { auto: { registered: '2026-11-20', confidence: 'low', reason: 'empty folder' } });
  const key = paths.projectKey(d);
  deferAsk(key, 'earlier', ['Synthetic parked candidate one measured 41 ms over 30 runs', 'Synthetic parked candidate two measured 17% over 30 runs']);
  const r1 = ctx(await userPrompt({ session_id: 'b1', cwd: d, prompt: 'please look at the emu ledger again and say which of the five runs is the one we should keep going with' }));
  assert.ok(r1.length <= 9000, `joined output is ${r1.length} chars`);
  assert.ok(r1.length > 6000, 'the test is live: the parts together are near the cap');
  const shown1 = [0, 1, 2, 3, 4].filter((i) => r1.includes(`Synthetic emu ledger run ${i} `));
  assert.ok(shown1.length >= 1 && shown1.length < 5, `some findings fit, not all (${shown1.length})`);
  assert.ok(r1.includes('emu ledger'));
  const r2 = ctx(await userPrompt({ session_id: 'b1', cwd: d, prompt: 'and the emu ledger once more' }));
  assert.ok(r2.length <= 9000);
  const shown2 = [0, 1, 2, 3, 4].filter((i) => r2.includes(`Synthetic emu ledger run ${i} `));
  assert.ok(shown2.length >= 1 && shown2.every((i) => !shown1.includes(i)), 'the findings the first prompt had no room for come with the second');
  const both = r1 + r2;
  assert.equal((both.match(/## Stated last turn, not in the bank/g) ?? []).length, 1, 'the parked ask is shown exactly once, whichever prompt had the room');
  assert.ok(both.includes('- Synthetic parked candidate one measured 41 ms over 30 runs'));
  assert.ok(!existsSync(paths.pendingAskFile(key)));
});

test('the first prompt under a settled domain still carries the domain findings, after the recall brief, and the pair shares one preamble', async () => {
  const d = project('settled'); const s = loadState('d1'); s.domainBriefed = ''; saveState('d1', s);
  const t = ctx(await userPrompt({ session_id: 'd1', cwd: d, prompt: 'what did we learn about kelly sizing?' }));
  assert.ok(t.indexOf('## Knowledge bank on kelly sizing') < t.indexOf('## Relevant findings for tooling'), t);
  assert.ok(t.indexOf('## Knowledge bank on kelly sizing') > 0, 'the preamble leads');
  assert.ok(t.length <= 9000);
  assert.equal(loadState('d1').domainBriefed, 'tooling');
});

test('deferred ask: the next typed prompt of the main agent gets the candidates once, descriptively; agents, harness notices and other projects do not', async () => {
  const d = project('ask1'), key = paths.projectKey(d);
  deferAsk(key, 'sess-a', ['Synthetic loop takes 1878 ms wall-clock over 30 runs', 'Synthetic cache hit rate reached 96.4% over 30 runs']);
  assert.equal(await userPrompt({ session_id: 'k1', cwd: d, prompt: 'hello there', agent_id: 'a1' }), undefined, 'a subagent prompt is not shown the ask');
  assert.equal(await userPrompt({ session_id: 'k1', cwd: d, prompt: '<task-notification>done</task-notification>' }), undefined, 'nor is a harness notice');
  assert.equal(await userPrompt({ session_id: 'k1', cwd: project('ask-other'), prompt: 'hello there' }), undefined, 'nor another project');
  assert.ok(existsSync(paths.pendingAskFile(key)));
  const t = ctx(await userPrompt({ session_id: 'k2', cwd: d, prompt: 'hello there' })); // another session of the same project
  assert.equal(t, [
    '## Stated last turn, not in the bank',
    'The bank is the only copy of a result that reaches the other machines; kb_write({ kind: "finding", … domain: "tooling", project: "ask1" }) stores one. Candidates the plugin\'s filter picked from the last turn:',
    '- Synthetic loop takes 1878 ms wall-clock over 30 runs', '- Synthetic cache hit rate reached 96.4% over 30 runs',
  ].join('\n'));
  assert.doesNotMatch(t, /\b(?:must|always|never|before you finish|do not|record (?:it|what))\b/i, 'descriptive: no imperative addressed to the model');
  assert.ok(!existsSync(paths.pendingAskFile(key)), 'the file is deleted when shown');
  assert.equal(await userPrompt({ session_id: 'k2', cwd: d, prompt: 'hello again' }), undefined, 'shown once');
});

test('deferred ask: a candidate whose draft record has been written since is dropped; when none remain nothing is injected and the file goes', async () => {
  const d = project('ask2'), key = paths.projectKey(d);
  const a = 'Synthetic loop takes 1878 ms wall-clock over 30 runs', b = 'Synthetic cache hit rate reached 96.4% over 30 runs';
  const rec = (title: string, written?: string) => ({ kind: 'finding', title, body: '', attrs: {}, evidence: [], ...(written ? { written } : {}) });
  deferAsk(key, 'sess-a', [a, b]);
  writeFileSync(draftsFile(key), JSON.stringify({ defaults: { domain: 'tooling', project: 'ask2' }, records: [rec(a, 'f_01written'), rec(b)] }));
  const t = ctx(await userPrompt({ session_id: 'w1', cwd: d, prompt: 'hello there' }));
  assert.ok(t.includes(`- ${b}`) && !t.includes(a), t);
  deferAsk(key, 'sess-a', [a]);
  assert.equal(await userPrompt({ session_id: 'w1', cwd: d, prompt: 'hello there' }), undefined);
  assert.ok(!existsSync(paths.pendingAskFile(key)));
  writeFileSync(paths.pendingAskFile(key), '{not json');
  assert.equal(await userPrompt({ session_id: 'w1', cwd: d, prompt: 'hello there' }), undefined, 'an unreadable file is discarded, not thrown on');
  assert.ok(!existsSync(paths.pendingAskFile(key)));
});

test('a prompt that is only a paste still delivers the deferred ask and recalls nothing', async () => {
  const d = project('ask3'), key = paths.projectKey(d);
  deferAsk(key, 'sess-a', ['Synthetic loop takes 1878 ms wall-clock over 30 runs']);
  const t = ctx(await userPrompt({ session_id: 'po', cwd: d, prompt: '<pasted_content id="1">kelly sizing and the queue position model</pasted_content id="1">' }));
  assert.ok(t.startsWith('## Stated last turn, not in the bank') && !t.includes('Knowledge bank on'), t);
});
