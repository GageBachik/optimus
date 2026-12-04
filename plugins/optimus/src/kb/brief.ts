import path from 'node:path';
// Never import write.ts, concepts.ts or export.ts here: they reach `yaml`, which the hook bundle refuses (esbuild guard).
import type { Db } from './db.js';
import type { ProjectConfig } from './project.js';
import { normalizeName, tokens } from './normalize.js';
import { type Candidate, type Ranked, findingsAboutIn, findingsByTitlePhrase, findingsIn, loadCandidates, rankCandidates, rankFindings } from './rank.js';
import { comparisonSections } from './compare.js';
import { fitBrief, type Section } from '../lib/budget.js';
import { readJson } from '../lib/atomic.js';
import { paths } from '../lib/paths.js';
import type { SessionState } from '../lib/session-state.js';
import type { LastSession } from '../compaction/task-state.js';
import { PREAMBLE } from '../compaction/restore-brief.js';
import { type CardContext, projectCard } from './card.js';
import { tierFor } from '../lib/tier.js';

/** Findings per brief before fitBrief trims; ~200 chars a line. */
// v1.4: six at startup and five per prompt. Twenty filled the 9,000-character cap and were never read (two live sessions, zero citations).
const TOP_FINDINGS = 6, RECALL_FINDINGS = 5;
const MEMORY_TITLES = 40;
/** kb_write's evidence origins (write.ts `Evidence.kind`); any other origin was written by an importer (DESIGN §4.10), i.e. is an imported memory. */
const WRITE_ORIGINS = ['commit', 'path', 'transcript', 'url'];

/** DESIGN §3.11 layer 1: where the last session in this project left off (priority 10); nothing when no record exists. */
export function lastSessionSection(projectKey: string): Section[] {
  const last = readJson<LastSession>(path.join(paths.projectDir(projectKey), 'last-session.json'));
  if (!last) return [];
  const t = last.taskState;
  // v1.6: no draft-review line — the session records its own findings (the Stop hook asks once per turn when it did not); the draft file is a log.
  return [{ title: 'Last session in this project', priority: 10, items: [
    `When: ${last.at} (session ${last.sessionId}, in ${last.cwd})`, `Goal: ${t.goalFirst}`, `Latest: ${t.goalLatest}`,
    ...t.openItems.map((o) => `Open: ${o}`), ...t.decisions, ...t.files.map((f) => `${f.path} (${f.action})`), ...t.pointers,
  ] }];
}

/** DESIGN §4.7: the open synonym questions, one line each with the accept/reject commands; the startup brief shows at most 3, `kb concepts review` all. */
export function pendingQuestions(db: Db, max = 3): string[] {
  const rows = db.sql.prepare(`SELECT p.id, a.title AS at, b.title AS bt FROM pending_merge p JOIN note a ON a.id=p.a JOIN note b ON b.id=p.b
    WHERE p.resolved IS NULL ORDER BY p.score DESC, p.created_at, p.id LIMIT ?`).all(max) as { id: string; at: string; bt: string }[];
  return rows.map((r) => `Merge "${r.at}" into "${r.bt}"? ${paths.kbCli()} concepts accept ${r.id} | ${paths.kbCli()} concepts reject ${r.id}`);
}

/** DESIGN §4.6 partial credit made visible: which target axis or facet of the asking project differs from the finding's, and (§4.8) the pending transfer into it. */
function fitNotes(f: Candidate, cfg: ProjectConfig): string[] {
  const out: string[] = [], theirs = (xs: string[]) => [...new Set(xs)].join('/');
  for (const axis of ['environment', 'subject'] as const) {
    const want = cfg.target?.[axis], have = f.target[axis];
    if (want && have.length && !have.some((x) => normalizeName(x) === normalizeName(want))) out.push(`your ${axis} differs: ${want} vs ${theirs(have)}`);
  }
  for (const [k, v] of Object.entries(cfg.facets ?? {})) { const have = f.facets[k]; if (have && !have.includes(v)) out.push(`your ${k} differs: ${v} vs ${theirs(have)}`); }
  for (const p of f.proposals) if (p.project === cfg.project_id) out.push(`transfer ${p.state}: ${paths.kbCli()} transfer ${p.id} confirm|refute`);
  return out;
}
/** DESIGN §3.6: one line per finding, ending with its id and evidence pointer; given the asking project's config, the fit notes follow. */
export function findingLine(f: Candidate & { demoted?: boolean }, cfg?: ProjectConfig): string {
  const a = f.attrs;
  const meta = [a.state?.[0] ?? 'unverified', a.gate?.[0] && `gate ${a.gate[0]}`, a.valid_from?.[0] ?? f.updated_at.slice(0, 10), f.project && `project ${f.project}`, cfg?.domain && f.domain && f.domain !== cfg.domain && `domain ${f.domain}`, f.demoted && `expired ${a.valid_to?.[0]}`].filter(Boolean).join(', ');
  const notes = cfg ? fitNotes(f, cfg) : [];
  return `${f.title} (${meta}) [${f.id}] evidence: ${f.evidence.join('; ') || 'none'}${notes.length ? ` — ${notes.join('; ')}` : ''}`;
}

export type ProjectBrief = { text: string; findings: Ranked[] };
/** DESIGN §3.6 startup brief: last session (10) → project card (9) → synonym questions (8) → top findings (7) → comparison blocks (6, §4.9) →
 *  imported memories (1). The memories section leads with the kb_find call so fitBrief, which trims from the end, drops titles before it. */
// v1.8: `card` carries the tier and the session id to the project card (card.ts). A caller with no hook input (kb_brief over MCP) leaves it
// out: the tier is then config.tier / OPTIMUS_TIER, else frontier, and the card has no notes line.
export function projectBrief(db: Db, cfg: ProjectConfig, questions: string[], limit = 9000, today = new Date(), card: CardContext = {}): ProjectBrief {
  const findings = rankFindings(db, cfg, TOP_FINDINGS, today);
  const memories = (db.sql.prepare(`SELECT n.title FROM note n WHERE n.kind='evidence' AND n.project=? AND n.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM attr a WHERE a.note_id=n.id AND a.key='origin' AND a.value IN (${WRITE_ORIGINS.map(() => '?').join(',')}))
    ORDER BY n.updated_at DESC, n.id LIMIT ?`).all(cfg.project_id, ...WRITE_ORIGINS, MEMORY_TITLES) as { title: string }[]).map((m) => m.title);
  const sections: Section[] = [
    ...lastSessionSection(cfg.project_id), ...projectCard(cfg, { ...card, tier: card.tier ?? tierFor({}) }),
    { title: 'Pending concept questions', priority: 8, items: questions.slice(0, 3) },
    { title: 'Relevant findings', priority: 7, items: findings.map((f) => findingLine(f, cfg)) },
    // v1.5: the comparison tables themselves stay out of the start-up brief — five of them, all 0DTE and LEAPS metrics from another
    // project, filled an investment-strategy brief to its 9,000-character cap for a question about buying an index fund. One line says
    // which comparisons exist; kb_compare returns a table on demand.
    { title: 'Comparisons available', priority: 6, items: comparisonPointer(db, cfg) },
    { title: 'Imported memories for this project', priority: 1, items: memories.length ? [`kb_find({ project: "${cfg.project_id}", kind: "evidence", text: "…" }) opens any of them`, ...memories] : [] },
  ];
  return { text: fitBrief(PREAMBLE, sections, limit).text, findings };
}
export const buildProjectBrief = (db: Db, cfg: ProjectConfig, questions: string[], limit = 9000): string => projectBrief(db, cfg, questions, limit).text;

/** The concepts that have a facet comparison for this project's facet keys, as one line naming the call that returns the table. */
function comparisonPointer(db: Db, cfg: ProjectConfig): string[] {
  const names = [...new Set(comparisonSections(db, cfg).map((s) => s.title.replace(/^Comparison: /, '').replace(/ by [^ ]+$/, '')))];
  return names.length ? [`kb_compare({ concept: "<name>" }) compares approaches by facet (${Object.keys(cfg.facets ?? {}).join(', ')}) for: ${names.join(', ')}`] : [];
}

/** v1.5: the domain's top findings, injected by the prompt hook the first time a prompt runs under a domain that is no longer a guess
 *  (settled by the prompt, `kb project init`, or `kb domain new`): the start-up brief withholds them while the domain is only guessed.
 *  v1.8: fitted to the caller's remaining budget, and only the findings whose line survived the fit are marked briefed (before, an item
 *  fitBrief dropped was marked anyway and never offered again in the session). */
export function domainFindingsBrief(db: Db, cfg: ProjectConfig, state: SessionState, withPreamble: boolean, today = new Date(), limit = 9000): string | null {
  const findings = rankFindings(db, cfg, TOP_FINDINGS, today).filter((f) => !state.briefed.includes(f.id));
  if (!findings.length) return null;
  const text = fitBrief(withPreamble ? PREAMBLE : '', [{ title: `Relevant findings for ${cfg.domain}`, priority: 7, items: findings.map((f) => findingLine(f, cfg)) }], limit).text;
  const shown = shownIn(text, findings); if (!shown.length) return null; // no whole finding fits: nothing injected, nothing marked
  state.briefed.push(...shown);
  return text;
}
/** The ids whose finding line is whole in a fitted brief: findingLine writes `[<id>]` after the title, and a line fitBrief dropped, or cut
 *  before its id, does not carry it. */
const shownIn = (text: string, findings: { id: string }[]): string[] => findings.filter((f) => text.includes(`[${f.id}]`)).map((f) => f.id);

// v1.8 recall precision. Measured on the owner's bank (3,371 aliases, 2,903 concepts): a prompt carrying a 31,678-character pasted essay
// hit 290 aliases (271 concepts), the heading that named them was 3,914 characters before any finding, and the five findings shown were
// whatever ranked highest for the project, not for the prompt. Three rules follow, one for each part of that failure.
/** 1. Pasted text is not the user's own words. Claude Code wraps a paste as `<pasted_content id="…">…</pasted_content id="…">` (the closing
 *  tag repeats the attribute); a block cut off before its closing tag runs to the end of the prompt. */
// Review 2026-12-03: the opening tag has an id and the closing tag repeats THAT id. The first pattern took a bare tag and any closing tag:
// a typed "why does the <pasted_content> strip drop kelly sizing?" lost everything after the tag, and a paste holding another block
// (a pasted transcript) ended at the inner closing tag, leaving the rest of the paste to be matched as the user's words. Real blocks
// always carry the id. A block cut off before its closing tag still runs to the end of the prompt, when its opening tag has an id.
const PASTED_RE = /<pasted_content\s+id="([^"]+)"[^>]*>[\s\S]*?<\/pasted_content\s+id="\1"\s*>/gi, PASTED_OPEN_RE = /<pasted_content\s+id="[^"]+"[^>]*>[\s\S]*$/i;
export const stripPasted = (prompt: string): string => prompt.replace(PASTED_RE, ' ').replace(PASTED_OPEN_RE, ' ');
/** The prompt's stemmed tokens in reading order (`tokens()` sorts and dedupes, so it is applied one whitespace-separated word at a time). */
const orderedTokens = (text: string): string[] => text.split(/\s+/).flatMap((w) => tokens(w));
/** 2. Adjacency. Where an alias occurs in the prompt: a single-token alias at its first occurrence; a multi-token alias where all its
 *  tokens fall within (alias length + 1) consecutive prompt tokens, in any order (name_norm is sorted, so the alias's own word order is
 *  not known). Before, the tokens could be anywhere: 233 of the essay's 290 hits were multi-token aliases whose
 *  words were scattered across the text. Stopwords are gone from both sides, so "sizing of the risk" still matches "risk sizing". */
/** As the [first, last] token positions the alias covers; null when it does not occur. */
function aliasSpan(alias: string[], pos: Map<string, number[]>): [number, number] | null {
  const lists = alias.map((t) => pos.get(t)); if (!alias.length || lists.some((l) => !l)) return null;
  const k = alias.length; if (k === 1) return [lists[0]![0], lists[0]![0]];
  const ev = lists.flatMap((l, i) => l!.map((p) => [p, i] as const)).sort((a, b) => a[0] - b[0]);
  const count = new Array<number>(k).fill(0); let have = 0, lo = 0;
  for (let hi = 0; hi < ev.length; hi++) { // smallest span that holds every alias token, by two pointers over the tokens' positions
    if (count[ev[hi][1]]++ === 0) have++;
    while (ev[hi][0] - ev[lo][0] > k) { if (--count[ev[lo][1]] === 0) have--; lo++; }
    if (have === k) return [ev[lo][0], ev[hi][0]];
  }
  return null;
}
/** 3. The paste rule. Above MAX_CONCEPTS distinct concepts the heading and the five findings no longer answer "the prompt's topic", so a
 *  line says how many were named. Review 2026-12-03, measured on 558 typed prompts against the owner's bank: the first version returned
 *  that line INSTEAD of findings, and it fired on 8 of 116 typed prompts of 200-500 chars and 17 of 47 of 500-1,000 (v1.7 gave each five
 *  findings). So: a one-word alias inside a matched longer alias is not a second concept (vwap in "vwap bands"), only concepts with a
 *  finding this agent has not seen are counted, up to NOTICE_ONLY the findings are still shown (those of the concepts named first) with
 *  the line after them, and only above it (typed prompts reached 9-15; the pasted essay 68) is the line all there is. The rule is the
 *  same on both tiers: it replaces v1.7 behaviour on the scaffold tier too, by design of v1.8's recall precision. */
const MAX_CONCEPTS = 8, OVERFLOW_NAMES = 6, NOTICE_ONLY = 24;
/** The heading names at most this many concepts, projects and phrases: a heading is not an item, so fitBrief cannot trim it. */
const MAX_HEADING_NAMES = 8;
const shortName = (s: string) => (s.length <= 60 ? s : s.slice(0, 59) + '…');

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `overflow`: the text is the paste rule's one-line notice, not findings (the caller does not cache it as the session's last brief). */
export type Recall = { text: string; overflow: boolean };
/** DESIGN §3.6 recall brief: findings about the concepts the prompt names (alias table, matched as stemmed tokens, a multi-token alias
 *  only where its tokens are adjacent) or recorded in the projects it names, minus the ids this agent was already briefed on; null when
 *  nothing is new. Pasted blocks are removed first. Fitted to `limit` (the caller's remaining share of the 9,000-character hook output);
 *  marks the ids actually shown on `state`; the caller saves it. */
export function recallBrief(db: Db, cfg: ProjectConfig, rawPrompt: string, state: SessionState, today = new Date(), limit = 9000): Recall | null {
  const prompt = stripPasted(rawPrompt);
  const seq = orderedTokens(prompt); if (!seq.length) return null;
  const pos = new Map<string, number[]>(); seq.forEach((t, i) => { const l = pos.get(t); if (l) l.push(i); else pos.set(t, [i]); });
  const aliases = db.sql.prepare('SELECT a.name_norm, a.concept_id, n.title FROM alias a JOIN note n ON n.id=a.concept_id AND n.deleted_at IS NULL').all() as { name_norm: string; concept_id: string; title: string }[];
  // In the order the prompt names them, so "the first six" and "at most eight" keep what the user said first, not the alias table's row order.
  const spans = aliases.map((a) => { const toks = a.name_norm ? a.name_norm.split('-') : []; return { ...a, toks, span: aliasSpan(toks, pos) }; }).filter((a) => a.span);
  const multi = spans.filter((a) => a.toks.length > 1).map((a) => ({ concept: a.concept_id, span: a.span! }));
  // A one-word alias counts where the word stands on its own: at its first position outside every longer alias of another concept.
  const hits = spans.map((a) => {
    if (a.toks.length > 1) return { ...a, at: a.span![0] };
    const free = pos.get(a.toks[0])!.find((p) => !multi.some((m) => m.concept !== a.concept_id && p >= m.span[0] && p <= m.span[1]));
    return { ...a, at: free ?? -1 };
  }).filter((a) => a.at >= 0).sort((a, b) => a.at - b.at || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  let concepts = new Map<string, string>(); for (const h of hits) if (!concepts.has(h.concept_id)) concepts.set(h.concept_id, h.title);
  const unseen = (ids: string[]) => ids.filter((id) => !state.briefed.includes(id));
  let notice = '';
  if (concepts.size > NOTICE_ONLY) {
    // Far above what a typed prompt reaches: one line, no findings, nothing marked as briefed (a later prompt that names one of these
    // concepts still gets its findings), and nothing at all when no named concept has a finding this agent has not seen.
    if (!unseen(findingsAboutIn(db, [...concepts.keys()], cfg.domain)).length) return null;
    const text = `${concepts.size} bank concepts appear in this prompt (${[...concepts.values()].slice(0, OVERFLOW_NAMES).map(shortName).join(', ')}, …); kb_find({ concept: "<name>" }) or kb_compare opens any.`;
    return text.length <= limit ? { text, overflow: true } : null;
  }
  if (concepts.size > MAX_CONCEPTS) {
    const live = [...concepts].filter(([id]) => unseen(findingsAboutIn(db, [id], cfg.domain)).length);
    if (live.length > MAX_CONCEPTS) {
      notice = `${live.length} bank concepts with findings appear in this prompt; the findings above are for the first ${MAX_CONCEPTS} named, and kb_find({ concept: "<name>" }) or kb_compare opens the others (${live.slice(MAX_CONCEPTS, MAX_CONCEPTS + OVERFLOW_NAMES).map(([, t]) => shortName(t)).join(', ')}${live.length > MAX_CONCEPTS + OVERFLOW_NAMES ? ', …' : ''}).`;
      concepts = new Map(live.slice(0, MAX_CONCEPTS));
    } else if (live.length) concepts = new Map(live);
  }
  if (notice) limit -= notice.length + 1;
  // v1.5: a path in the prompt names folders, not projects ("/Users/<you>/projects/x" matched import-era projects named after the home
  // folder and "projects" on every prompt); only projects with findings count, and never the asking project itself.
  const prose = prompt.replace(/\S*[\\/]\S+/g, ' '); // either separator: a Windows path (C:, Users, projects, poker, sim.py) names folders too (audit 2026-10-24)
  const projects = (db.sql.prepare("SELECT DISTINCT project FROM note WHERE kind='finding' AND project IS NOT NULL AND deleted_at IS NULL").all() as { project: string }[])
    .map((r) => r.project).filter((p) => p !== cfg.project_id && new RegExp(`\\b${escapeRe(p)}\\b`, 'i').test(prose));
  const byTitle = findingsByTitlePhrase(db, prompt, cfg.domain); // v1.5: untagged findings, by a two-word phrase of the prompt in their title
  // A phrase that is a matched concept's own name is already in the heading; naming it twice spends two of the eight places on one thing.
  const named = new Set(hits.map((h) => h.name_norm));
  const names = [...new Set([...concepts.values(), ...projects, ...byTitle.phrases.filter((p) => !named.has(normalizeName(p))).map((p) => `"${p}"`)])];
  if (!names.length) return null;
  const fresh = [...new Set([...findingsAboutIn(db, [...concepts.keys()], cfg.domain), ...findingsIn(db, projects), ...byTitle.ids])].filter((id) => !state.briefed.includes(id));
  if (!fresh.length) return null;
  // 2026-10-25: the own domain's findings take the slots first, other domains' fill what is left, and findingLine names a foreign domain.
  const all = rankCandidates(db, loadCandidates(db, fresh), cfg, today);
  const ranked = [...all.filter((r) => r.domain === cfg.domain), ...all.filter((r) => r.domain !== cfg.domain)].slice(0, RECALL_FINDINGS);
  const heading = `Knowledge bank on ${names.slice(0, MAX_HEADING_NAMES).map(shortName).join(', ')}${names.length > MAX_HEADING_NAMES ? ', …' : ''}`;
  const text = fitBrief(PREAMBLE, [{ title: heading, priority: 7, items: ranked.map((f) => findingLine(f, cfg)) }], limit).text;
  const shown = shownIn(text, ranked); if (!shown.length) return null; // no whole finding fits the remaining budget: nothing injected, nothing marked
  state.briefed.push(...shown);
  return { text: notice ? `${text}\n${notice}` : text, overflow: false };
}
export const buildRecallBrief = (db: Db, cfg: ProjectConfig, prompt: string, state: SessionState, today = new Date(), limit = 9000): string | null => recallBrief(db, cfg, prompt, state, today, limit)?.text ?? null;
