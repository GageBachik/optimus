import { existsSync, readFileSync, rmSync } from 'node:fs';
import { paths } from './paths.js';
import { writeFileAtomic } from './atomic.js';
import { tierFor } from './tier.js';
import type { HookInput } from './run-hook.js';
import { draftKey, writtenDraftKeys } from '../compaction/drafts.js';

// DESIGN §3.14 (v1.8), the deferred ask. A Stop hook cannot add text without forcing another turn (`additionalContext` on Stop "continues
// the conversation"), and the v1.6 ask forced one in 326 of 1,330 turns. On the frontier tier the turn's candidates are parked in the
// project's folder instead, and the next prompt the user types there carries them once, as a description of what exists. The owner's v1.6
// ruling stands: the session records its own findings and no person runs `kb write`; only the moment of the ask moves.
export type PendingAsk = { at: string; sessionId: string; candidates: string[] };
export type StopAskMode = 'block' | 'defer' | 'off';
/** Twelve: one turn offers at most eight, so a second session's turn in the same project adds to the list without growing it unbounded. */
const MAX_PENDING = 12;

/** `config.stopAsk`: block | defer | off force one; auto (or unset, or anything else) is defer on the frontier tier and block on scaffold,
 *  where the forced turn is v1.7's behaviour and stays. */
export function stopAskMode(input: HookInput): StopAskMode {
  const m = paths.config().stopAsk;
  return m === 'block' || m === 'defer' || m === 'off' ? m : tierFor(input) === 'frontier' ? 'defer' : 'block';
}

function read(projectKey: string): PendingAsk | null {
  try {
    const p = JSON.parse(readFileSync(paths.pendingAskFile(projectKey), 'utf8')) as PendingAsk;
    return p && Array.isArray(p.candidates) ? { at: String(p.at ?? ''), sessionId: String(p.sessionId ?? ''), candidates: p.candidates.filter((c): c is string => typeof c === 'string' && !!c.trim()) } : null;
  } catch { return null; }
}
const dedupe = (xs: string[]): string[] => { const seen = new Set<string>(); return xs.filter((x) => { const k = draftKey(x); if (seen.has(k)) return false; seen.add(k); return true; }); };

/** Stop, defer mode: parks the turn's candidates for the project's next prompt. Merged with what is already waiting (another turn, or
 *  another session in the same project), newest first, the same sentence once (draftKey), at most twelve. Returns how many now wait. */
export function deferAsk(projectKey: string, sessionId: string, candidates: string[], at = new Date().toISOString()): number {
  const all = dedupe([...candidates, ...(read(projectKey)?.candidates ?? [])]).slice(0, MAX_PENDING);
  if (!all.length) return 0;
  writeFileAtomic(paths.pendingAskFile(projectKey), JSON.stringify({ at, sessionId, candidates: all } satisfies PendingAsk) + '\n');
  return all.length;
}

/** UserPromptSubmit (main agent, any session of the project): the waiting candidates as one descriptive section, shown once: the file is
 *  deleted when the section is returned. A candidate whose draft record has been written to the bank since is dropped. Null, with the file
 *  left for the next prompt, when not even one candidate fits `limit` (the caller's remaining share of the 9,000-character hook output);
 *  candidates that do not fit beside the first are let go (they stay in the project's draft log). */
export function takePendingAsk(projectKey: string, cfg: { domain: string; project_id: string }, limit = 9000): string | null {
  const file = paths.pendingAskFile(projectKey); if (!existsSync(file)) return null;
  const written = writtenDraftKeys(projectKey);
  const lines = dedupe(read(projectKey)?.candidates ?? []).filter((c) => !written.has(draftKey(c))).map((c) => `- ${c}`);
  if (!lines.length) { rmSync(file, { force: true }); return null; } // unreadable, empty, or everything has been recorded since
  // Descriptive, not an instruction: what the bank is, the call that stores a result, and what the list is. Whether any candidate is worth
  // storing is the session's judgment (the filter is a regex over sentences with numbers in them).
  const head = `## Stated last turn, not in the bank\nThe bank is the only copy of a result that reaches the other machines; kb_write({ kind: "finding", … domain: "${cfg.domain}", project: "${cfg.project_id}" }) stores one. Candidates the plugin's filter picked from the last turn:`;
  const text = () => [head, ...lines].join('\n');
  while (lines.length && text().length > limit) lines.pop();
  if (!lines.length) return null;
  rmSync(file, { force: true });
  return text();
}
