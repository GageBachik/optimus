import type { HookInput } from '../lib/run-hook.js';
import { log } from '../lib/log.js';
import { knownTier } from '../lib/tier.js';
import { tierCorrection } from './session-start.js';
import { paths } from '../lib/paths.js';
import { charSafePrefix } from '../lib/budget.js';
import { takePendingAsk } from '../lib/pending-ask.js';
import { loadState, saveState } from '../lib/session-state.js';
import { openDb, type Db } from '../kb/db.js';
import { loadProjectConfig } from '../kb/project.js';
import { domainFindingsBrief, recallBrief, stripPasted } from '../kb/brief.js';
import { DEFAULT_LEXICON, decisionLine, loadLexicon, needsDecision, settleFromPrompt, settledLine } from '../kb/auto-register.js';

// DESIGN §3.1 UserPromptSubmit: recall brief for the concepts and projects the prompt names that this agent has not been briefed on;
// if the bank query throws, the last successful brief cached in state.json is injected instead. Nothing without a .kb.json.
// v1.5: the domain lexicon comes from the bank's templates (built-in words when the bank is unreachable); a low-confidence folder whose
// first substantive prompt did not settle it gets the domain decision line, once per folder (the mark is in .kb.json); the first prompt
// under a domain that is no longer a guess carries that domain's top findings, which the start-up brief withheld.
// Claude Code fires UserPromptSubmit for text the harness itself injects as a user turn: background-task notices, slash-command records,
// local command output, system reminders. None is a prompt: on 2026-10-20 a Workflow completion notice settled a trading folder to
// "tooling" because its text said "scripts" and "agents", and such notices briefed, settled and spent the once-per-folder decision for hours.
const HARNESS_RE = /^\s*(?:<task-notification>|<command-name>|<local-command-stdout>|<local-command-caveat>|<system-reminder>|\[SYSTEM NOTIFICATION)/;
// v1.8: Claude Code replaces a hook's output above 10,000 characters with a file path and a 2,000-character preview (reproduced
// 2026-10-16), and the head line (up to ~1.9K), the recall brief and the domain findings were each fitted to 9,000 on their own. Now the
// output is one budget: each part is fitted to what the parts before it left, in the order head, recall, domain findings, deferred ask,
// and the joined text is measured once more at the end.
const LIMIT = 9000, SEP = '\n\n';
export async function userPrompt(input: HookInput) {
  const typed = String(input.prompt ?? ''), cwd = String(input.cwd ?? '');
  if (!typed.trim() || HARNESS_RE.test(typed)) return undefined;
  // Review 2026-12-03: UserPromptSubmit carries no model and the first prompt arrives before any assistant entry exists, so tierFor's
  // fallback handed a Sonnet session the frontier decision line and spent the once-per-folder mark on it. `known` is null until a model
  // has actually been read; the decision waits for it, and the first prompt that has it corrects a start-up brief written on a guess.
  const known = input.agent_id ? null : knownTier(input);
  let correction = '';
  if (known) { try { correction = tierCorrection(cwd, String(input.session_id ?? 'unknown'), known, LIMIT); } catch (e) { log('warn', 'tier correction failed', String(e)); } }
  const ctx = (text: string) => ({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit' as const, additionalContext: text } });
  if (!loadProjectConfig(cwd)) return correction ? ctx(correction) : undefined; // no .kb.json: the bank is not opened at all
  // v1.8: a pasted block is someone else's text. An essay pasted into a tooling project matched 271 bank concepts, and its vocabulary
  // could as easily have settled a low-confidence folder's domain; the domain lexicon and the recall see the user's own words only.
  const prompt = stripPasted(typed);
  let db: Db | null = null, lex = DEFAULT_LEXICON;
  try { db = openDb(); lex = loadLexicon(db); } catch (e) { log('warn', 'bank unavailable; built-in domain lexicon', String(e)); }
  let head = '';
  if (!input.agent_id) {
    try { const s = settleFromPrompt(cwd, prompt, lex); if (s) head = settledLine(s); else if (known) { const d = needsDecision(cwd, prompt, lex); if (d) head = decisionLine(d, known); } }
    catch (e) { log('warn', 'settle from prompt failed', String(e)); }
  }
  const cfg = loadProjectConfig(cwd); // re-read: a settle may have rewritten the domain, and the brief is for the settled one
  if (!cfg) { db?.sql.close(); return undefined; }
  const sessionId = String(input.session_id ?? 'unknown'), agentId = input.agent_id ? String(input.agent_id) : 'main';
  const state = loadState(sessionId, agentId);
  const parts: string[] = []; let left = LIMIT;
  const add = (s: string) => { parts.push(s); left -= s.length + SEP.length; };
  if (head) add(head);
  if (correction) add(correction);
  let text: string | null = null;
  try {
    if (!db) throw new Error('bank unavailable');
    const recall = recallBrief(db, cfg, prompt, state, new Date(), left);
    if (recall) { add(recall.text); if (!recall.overflow) text = recall.text; }
    // Only in a session that had a start-up brief (domainBriefed set there): a resumed session's transcript already carries its context.
    if (!input.agent_id && cfg.auto?.confidence !== 'low' && state.domainBriefed !== undefined && state.domainBriefed !== cfg.domain) {
      const extra = domainFindingsBrief(db, cfg, state, !text, new Date(), left); state.domainBriefed = cfg.domain;
      if (extra) { add(extra); text = text ? `${text}${SEP}${extra}` : extra; log('info', 'domain findings briefed', { project: cfg.project_id, domain: cfg.domain }); }
    }
    if (text) state.lastBrief = text;
    try { saveState(sessionId, state, agentId); } catch (e) { log('warn', 'session state not saved', String(e)); }
  } catch (e) { log('warn', 'recall brief failed; injecting the cached brief', String(e)); if (state.lastBrief) add(state.lastBrief); } finally { db?.sql.close(); }
  // The deferred ask (DESIGN §3.14): what a frontier-tier Stop parked instead of forcing a turn, shown once to the main agent of whichever
  // session in the project gets the next typed prompt. It needs no bank, so a bank failure above does not hold it back.
  if (!input.agent_id) {
    try { const ask = takePendingAsk(paths.projectKey(cwd), cfg, left); if (ask) { add(ask); log('info', 'deferred ask shown', { project: cfg.project_id }); } }
    catch (e) { log('warn', 'deferred ask failed', String(e)); }
  }
  let out = parts.join(SEP).trim();
  // The final measure. The parts are fitted, so this only fires for a cached brief beside a long head line; it must never be skipped.
  if (out.length > LIMIT) { log('warn', 'prompt hook output over the cap; cut', { chars: out.length }); out = `${charSafePrefix(out, LIMIT - 20)}\n[brief truncated]`; }
  return out ? ctx(out) : undefined;
}
export const handler = userPrompt;
