import path from 'node:path';
import type { HookInput } from '../lib/run-hook.js';
import { paths } from '../lib/paths.js';
import { fitBrief } from '../lib/budget.js';
import { log } from '../lib/log.js';
import { loadState, saveState } from '../lib/session-state.js';
import { loadTaskState, recallPointers } from '../compaction/task-state.js';
import { NOTES_CAP, PREAMBLE, buildRestoreBrief, predecessorOf, resolveNotes } from '../compaction/restore-brief.js';
import { openDb } from '../kb/db.js';
import { loadProjectConfig } from '../kb/project.js';
import { existsSync } from 'node:fs';
import { lastSessionSection, pendingQuestions, projectBrief } from '../kb/brief.js';
import { RUNTIME_FACTS_TITLE, freehandSelected, projectCard, runtimeFacts } from '../kb/card.js';
import { type Tier, type TierRecord, defaultModelTier, knownTier, loadTierRecord, saveTierRecord, tierFor } from '../lib/tier.js';
import { DEFAULT_LEXICON, autoRegister, autoLine, knownDomains, loadLexicon, type AutoRegistered, type Lexicon } from '../kb/auto-register.js';

/** The bank's domain lexicon for registration and the known-domain list; the built-in words when the bank is unreachable. */
function lexicon(): Lexicon {
  try { const db = openDb(); try { return loadLexicon(db); } finally { db.sql.close(); } } catch (e) { log('warn', 'bank unavailable; built-in domain lexicon', String(e)); return DEFAULT_LEXICON; }
}

const out = (additionalContext: string) => ({ hookSpecificOutput: { hookEventName: 'SessionStart' as const, additionalContext } });
/** Marker in state.briefed: the synonym questions were shown in this session (DESIGN §3.6: once per session). */
const QUESTIONS_SHOWN = 'concept-questions';

// DESIGN §3.11 / §3.6: last session (10) + project card (9); with a .kb.json the bank sections follow, and only the findings fitBrief kept in the text count as briefed.
// v1.8: the tier picks the card (kb/card.ts) and the auto-register line; the session id reaches the card for the notes path. The auto line
// comes out of the brief's own budget: joined after fitting, the two could pass 9,000 chars (DESIGN rule 5).
export function buildStartupBrief(cwd: string, sessionId = 'unknown', auto: AutoRegistered | null = null, lex: Lexicon = DEFAULT_LEXICON, tier: Tier = tierFor({})): string {
  const cfg = loadProjectConfig(cwd), line = auto ? autoLine(auto, knownDomains(lex), tier) : '';
  const text = startupText(cwd, sessionId, cfg, tier, line ? 9000 - line.length - 2 : 9000);
  return line ? `${line}\n\n${text}` : text;
}
function startupText(cwd: string, sessionId: string, cfg: ReturnType<typeof loadProjectConfig>, tier: Tier, limit: number): string {
  const projectKey = paths.projectKey(cwd);
  if (cfg) {
    try {
      const state = loadState(sessionId), db = openDb();
      try {
        const { text, findings } = projectBrief(db, cfg, state.briefed.includes(QUESTIONS_SHOWN) ? [] : pendingQuestions(db, 3), limit, new Date(), { tier, sessionId, projectKey, cwd });
        state.briefed = [...new Set([...state.briefed, QUESTIONS_SHOWN, ...findings.filter((f) => text.includes(`[${f.id}]`)).map((f) => f.id)])];
        state.domainBriefed = cfg.auto?.confidence !== 'low' ? cfg.domain : ''; // '' = a guessed domain brought no findings; the prompt hook adds them once it is settled
        saveState(sessionId, state);
        return text;
      } finally { db.sql.close(); }
    } catch (e) { log('warn', 'bank brief failed; phase-1 brief only', String(e)); }
  }
  const hint = cfg ? 'The knowledge bank did not answer (see hooks.log).' : `No .kb.json here; ${paths.kbCli()} project init --domain <d> registers this repo.`;
  const name = path.basename(cwd) || 'this project';
  if (tier === 'scaffold') {
    const card = `Project memory active for ${name}. Large tool outputs are offloaded; recall(id) reopens them exactly. ${hint}`;
    // The Freehand style names a notes file, a meter and log commands and points at this card for them (kb/card.ts freehandSelected).
    const facts = freehandSelected({ cwd }) ? [{ title: RUNTIME_FACTS_TITLE, priority: 9, items: runtimeFacts({ sessionId, projectKey, bank: !!cfg, cwd }) }] : [];
    return fitBrief(PREAMBLE, [...lastSessionSection(projectKey), { title: 'Project', priority: 9, items: [card] }, ...facts], limit).text;
  }
  // Frontier fallback: the same runtime facts as the project card; no bank line without a .kb.json (kb_write has no project to file under).
  return fitBrief(PREAMBLE, [...lastSessionSection(projectKey), { title: 'Project', priority: 9, items: [`Project memory active for ${name}. ${hint}`] },
    { title: RUNTIME_FACTS_TITLE, priority: 9, items: runtimeFacts({ sessionId, projectKey, bank: !!cfg }) }], limit).text;
}

// DESIGN §3.1: main agent only. resume and fork inject nothing: the transcript already carries the context and re-injecting breaks the cache.
// v1.8 compact: the notes file leads the restore brief; no audit.json is read (SessionStart(compact) fires ~30 ms before PostCompact, so it
// never held this compaction's audit).
export async function sessionStart(input: HookInput) {
  if (input.agent_id) return undefined;
  const source = String(input.source ?? ''), sessionId = String(input.session_id ?? 'unknown'), cwd = String(input.cwd ?? '');
  if (source === 'startup' || source === 'clear') {
    let auto: AutoRegistered | null = null; const lex = lexicon();
    try { auto = autoRegister(cwd, undefined, lex); } catch (e) { log('warn', 'auto-register failed', String(e)); }
    // Review 2026-12-03: Claude Code 2.1.336 sends no `model` on an interactive startup or /clear and the transcript does not exist yet, so
    // the tier here is usually a guess (the configured default model, else frontier). The guess is recorded with what the brief showed;
    // the first prompt hook that reads a real model from the transcript puts the other tier's card in front of the session once
    // (tierCorrection, called from user-prompt.ts).
    const known = knownTier(input), tier = known ?? defaultModelTier() ?? 'frontier';
    saveTierRecord(sessionId, { ...(known ? { tier: known } : {}), shown: tier, guessed: !known, ...(auto && !known ? { auto } : {}) } as TierRecord);
    return out(buildStartupBrief(cwd, sessionId, auto, lex, tier));
  }
  const tp = String(input.transcript_path ?? '');
  if (source === 'resume' || source === 'fork') return continuedNotesLine(cwd, sessionId, tp, tierFor(input));
  if (source !== 'compact') return undefined;
  const ts = loadTaskState(sessionId, tp), projectKey = paths.projectKey(cwd);
  let notes: ReturnType<typeof resolveNotes> = null;
  try { notes = resolveNotes(projectKey, sessionId, tp); } catch (e) { log('warn', 'notes not read', String(e)); }
  return out(buildRestoreBrief(ts, { tier: tierFor(input), sessionId, notes, notesPath: paths.display(paths.notesFile(projectKey, sessionId)), pointers: ts ? [] : recallPointers(loadState(sessionId)) }));
}
/** Resume and fork inject nothing when the session keeps its id (the transcript already carries the context). A continuation under a NEW
 *  id (fork/branch: 4 of 89 main sessions in 7 weeks, and they compact repeatedly afterwards) is the exception: the copied transcript
 *  still shows the notes path of the old id, and notes are read by the current id, so the notes silently stopped returning. The
 *  predecessor's notes are copied to this id's file and one line names the new path. Scaffold-tier sessions were never told of a notes
 *  file, so there the line appears only when the predecessor wrote one. */
function continuedNotesLine(cwd: string, sessionId: string, transcriptPath: string, tier: Tier) {
  try {
    const projectKey = paths.projectKey(cwd), file = paths.notesFile(projectKey, sessionId);
    if (existsSync(file)) return undefined;
    const from = predecessorOf(transcriptPath, sessionId); if (!from) return undefined;
    const notes = resolveNotes(projectKey, sessionId, transcriptPath);
    if (!notes && tier !== 'frontier') return undefined;
    log('info', 'notes path for a continued session', { sessionId, from, copied: !!notes });
    return out(`This session continues session ${from.slice(0, 8)} under a new id, and the notes file goes by session id: this session's is \`${paths.display(file)}\`.${notes ? ` The notes written under the earlier id (${notes.text.length.toLocaleString('en-US')} chars) were copied into it.` : ''} The first ${NOTES_CAP.toLocaleString('en-US')} chars of that file return verbatim after a compaction.`);
  } catch (e) { log('warn', 'continued-session notes line failed', String(e)); return undefined; }
}

const renderSections = (sections: { title: string; items: string[] }[]) => sections.map((s) => `## ${s.title}\n${s.items.map((i) => `- ${i}`).join('\n')}`).join('\n');
/** The project card for `tier`, for a session whose start-up brief was written for the other tier before its model was known; '' when
 *  the brief was not a guess or guessed right, or when the text does not fit `limit` (it is then tried again on the next prompt). Once
 *  per session: the record is settled as soon as the card is returned. The auto-register line of a folder registered at that start-up is
 *  repeated in the tier's own wording. */
export function tierCorrection(cwd: string, sessionId: string, tier: Tier, limit: number, lex: Lexicon = DEFAULT_LEXICON): string {
  const rec = loadTierRecord(sessionId) as TierRecord & { auto?: AutoRegistered };
  if (rec.tier !== tier) saveTierRecord(sessionId, { tier });
  if (!rec.guessed || !rec.shown) return '';
  if (rec.shown === tier) { saveTierRecord(sessionId, { guessed: false }); return ''; }
  const cfg = loadProjectConfig(cwd), projectKey = paths.projectKey(cwd), name = path.basename(cwd) || 'this project';
  const hint = `No .kb.json here; ${paths.kbCli()} project init --domain <d> registers this repo.`;
  const sections = cfg ? projectCard(cfg, { tier, sessionId, projectKey, cwd })
    : tier === 'scaffold' ? [{ title: 'Project', items: [`Project memory active for ${name}. Large tool outputs are offloaded; recall(id) reopens them exactly. ${hint}`] }]
    : [{ title: 'Project', items: [`Project memory active for ${name}. ${hint}`] }, { title: RUNTIME_FACTS_TITLE, items: runtimeFacts({ sessionId, projectKey, bank: false, cwd }) }];
  const line = rec.auto ? `${autoLine(rec.auto, knownDomains(lex), tier)}\n\n` : '';
  const text = `${line}The start-up brief was written before this session's model was known; the project card for this model:\n${renderSections(sections)}`;
  if (text.length > limit) return '';
  saveTierRecord(sessionId, { shown: tier, guessed: false });
  log('info', 'project card re-issued for the session tier', { sessionId, tier });
  return text;
}
export const handler = sessionStart;
