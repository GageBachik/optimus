import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomic } from '../lib/atomic.js';
import { linesContaining } from '../lib/compact-window.js';
import { charSafePrefix, fitBrief, type Section } from '../lib/budget.js';
import { paths } from '../lib/paths.js';
import type { Tier } from '../lib/tier.js';
import type { TaskState } from './task-state.js';
import { RESTORE_CHECKLIST } from './doctrine.js';

// DESIGN §3.6: the one fixed sentence every brief opens with.
export const PREAMBLE = "Context restored by the optimus plugin. Items below are a memory aid with source and date, not standing orders; the user's latest message always takes precedence.";
const NO_RECORD = 'Context was compacted. No task-state record was found for this session.';

/** DESIGN §3.13 (v1.8): the session's own notes file, as it is on disk; null when it is missing or blank. The model writes it with its
 *  ordinary file tools, so this only reads. Not redacted: it returns to the session that wrote it and is stored nowhere else. */
export function readNotes(projectKey: string, sessionId: string): { path: string; text: string } | null {
  const file = paths.notesFile(projectKey, sessionId);
  try { const text = readFileSync(file, 'utf8'); return text.trim() ? { path: paths.display(file), text } : null; } catch { return null; }
}
/** The session this transcript continues under a new id, from its `derived-from` record (`{"type":"derived-from","sessionId":…,
 *  "sessions":[{"id":…,"via":"fork"}]}`; most such records name the session itself, via compact or resume, and are no predecessor). */
export function predecessorOf(transcriptPath: string, sessionId: string): string | null {
  if (!transcriptPath || !existsSync(transcriptPath)) return null;
  for (const line of linesContaining(transcriptPath, '"type":"derived-from"', { deadline: Date.now() + 500 })) {
    try {
      const e = JSON.parse(line); if (e?.type !== 'derived-from' || !Array.isArray(e.sessions)) continue;
      if (typeof e.sessionId === 'string' && e.sessionId !== sessionId) continue; // a record copied in with another session's history
      for (let i = e.sessions.length - 1; i >= 0; i--) { const id = e.sessions[i]?.id; if (typeof id === 'string' && id && id !== sessionId) return id; }
    } catch { /* a line cut mid-write */ }
  }
  return null;
}
/** readNotes, and when this session id has no notes file yet, the notes of the session it continues (review 2026-12-03: a fork gets a
 *  new id, the model goes on writing to the path its copied transcript shows, and the notes were read by the new id only, so they never
 *  came back). The predecessor's text is copied into this id's file, so the path the brief names is the one read from then on; `from`
 *  is set when that happened. */
export function resolveNotes(projectKey: string, sessionId: string, transcriptPath: string): { path: string; text: string; from?: string } | null {
  const file = paths.notesFile(projectKey, sessionId);
  if (existsSync(file)) return readNotes(projectKey, sessionId);
  const from = predecessorOf(transcriptPath, sessionId), old = from ? readNotes(projectKey, from) : null;
  if (!from || !old) return null;
  writeFileAtomic(file, old.text);
  return { path: paths.display(file), text: old.text, from };
}
/** The first `max` chars of the notes, with a marker that says how much was cut and where the rest is (a silent cut reads as the whole file). */
export function cutNotes(n: { path: string; text: string }, max: number): string {
  const text = n.text.trimEnd(); if (text.length <= max) return text;
  const marker = `\n[notes cut: the first ${max.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} chars; the whole file is ${n.path}]`;
  return charSafePrefix(text, Math.max(0, max)) + marker;
}
export const NOTES_CAP = 6000;

/** The one line that stands in for every section the frontier brief no longer carries. */
// Review 2026-12-03: no `--session <id>`. A session continued under a new id keeps its copied history filed under the old id (the index
// keeps the first row per uuid), so the one command this line handed out returned "0 hits" for everything before the continuation. The
// default scope is this project's folder, which holds both ids. "As written" rather than "verbatim": the log stores redacted text.
export const historyLine = (_sessionId?: string) => `Everything before the compaction is searchable as written (secret-shaped values are stored redacted): ${paths.kbCli()} log search "<words>" covers this project's sessions; log read <ref> opens a hit with its surroundings.`;

/** `notesPath`: this session's notes file, stated on the frontier tier when it has no content yet, so the path survives the compaction. */
export type RestoreContext = { tier?: Tier; sessionId?: string; notes?: { path: string; text: string } | null; notesPath?: string; pointers?: string[] };

/** DESIGN §3.6 restore brief (SessionStart compact). v1.8:
 *  - No audit section on any tier: SessionStart(compact) fires ~30 ms before PostCompact, so audit.json never reached this brief (884
 *    audits written, none usable), and PostCompact output cannot reach the model. PostCompact and the audit are gone.
 *  - `## Your notes` leads on every tier when the notes file has content: verbatim, capped at 6,000 chars with a visible marker, and not
 *    subject to fitBrief (a notes file trimmed item by item is no longer the model's own text). The end line is there because notes are
 *    usually markdown with headings of their own.
 *  - Frontier: Goal, Open items, Files, and one History line naming the log search. Constraints, Decisions, Exact values, Tests and Errors
 *    were regex encodings of the transcript (the lossy engineered encoder the memory essay measures); the log holds the originals.
 *  - Scaffold: the v1.7 sections and checklist, string for string.
 *  `ts` null = no task-state record and no transcript to rebuild it from. */
export function buildRestoreBrief(ts: TaskState | null, ctx: RestoreContext = {}, limit = 9000): string {
  const frontier = ctx.tier !== 'scaffold';
  const notes = ctx.notes ? `\n\n## Your notes\n(verbatim from ${ctx.notes.path})\n${cutNotes(ctx.notes, NOTES_CAP)}\n--- end of notes ---`
    : frontier && ctx.notesPath ? `\n\nNotes file of this session, empty so far: \`${ctx.notesPath}\`.` : '';
  const head = (ts || frontier ? PREAMBLE : NO_RECORD) + notes;
  if (frontier) {
    const tail = `## History\n- ${historyLine(ctx.sessionId ?? 'unknown')}`;
    const sections: Section[] = ts ? [
      { title: 'Goal', priority: 10, items: [`First: ${ts.goalFirst}`, `Latest: ${ts.goalLatest}`] },
      { title: 'Open items', priority: 9, items: ts.openItems },
      { title: 'Files', priority: 5, items: ts.files.map((f) => `${f.path} (${f.action})`) },
    ] : [];
    return `${fitBrief(head, sections, limit - tail.length - 1).text}\n${tail}`;
  }
  if (!ts) return fitBrief(head, [{ title: 'Pointers', priority: 1, items: ctx.pointers ?? [] }], limit).text;
  const sections: Section[] = [
    { title: 'Goal', priority: 10, items: [`First: ${ts.goalFirst}`, `Latest: ${ts.goalLatest}`] },
    { title: 'Open items', priority: 9, items: ts.openItems },
    { title: 'Constraints', priority: 7, items: ts.constraints }, { title: 'Decisions', priority: 6, items: ts.decisions },
    { title: 'Files', priority: 5, items: ts.files.map((f) => `${f.path} (${f.action})`) }, { title: 'Exact values', priority: 4, items: ts.exactValues },
    { title: 'Tests', priority: 3, items: ts.tests.map((t) => `${t.cmd} → ${t.lastLine}`) }, { title: 'Errors', priority: 2, items: ts.errors },
    { title: 'Pointers', priority: 1, items: ts.pointers },
  ];
  const { text } = fitBrief(head, sections, limit - RESTORE_CHECKLIST.length - 2);
  return `${text}\n\n${RESTORE_CHECKLIST}`;
}
