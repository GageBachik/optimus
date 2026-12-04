import path from 'node:path';
import type { HookInput, RawStdout } from '../lib/run-hook.js';
import { readTranscript } from '../lib/transcript.js';
import { type TaskState, extractTaskState, renderTaskState, recallPointers } from '../compaction/task-state.js';
import { NOTES_CAP, resolveNotes } from '../compaction/restore-brief.js';
import { charSafePrefix } from '../lib/budget.js';
import { loadState } from '../lib/session-state.js';
import { writeFileAtomic } from '../lib/atomic.js';
import { redactJson } from '../lib/redaction.js';
import { paths } from '../lib/paths.js';
import { log } from '../lib/log.js';

/** Claude Code cuts PreCompact stdout at 10,000 chars; this stays far below so the summariser's own instructions keep the room. */
export const PRECOMPACT_STDOUT_CAP = 1500;

/** The text PreCompact prints. Exit-0 stdout is appended to the summariser's instructions (binary 2.1.336), so it is written to the
 *  summariser as facts about what survives outside the summary: the verbatim history stays searchable on this machine, which makes exact
 *  names and strings in the summary the handles for finding it. Main agent only: the notes file, which SessionStart(compact) returns
 *  verbatim, so the summary is written knowing what the session already holds. Agents get the first paragraph alone (813 of 1,027
 *  compactions on this machine happened inside workflow agents, where v1.7's compaction hooks returned early and said nothing). */
// Review 2026-12-03: the search command carries no `--session <id>` (see historyLine in restore-brief.ts; a continued session's copied
// history is filed under its old id), and the text says what is true of the log (redacted) and of the notes (the first 6,000 chars).
export function compactInstructions(_sessionId: string, notes: { path: string; text: string } | null, cap = PRECOMPACT_STDOUT_CAP): string {
  const base = `Note from the optimus plugin about this conversation: after compaction its full pre-compaction history stays on this machine, searchable as written (secret-shaped values redacted), with \`${paths.kbCli()} log search "<words>"\` and \`log read <ref>\`. Exact names, file paths, ids and error strings that appear in the summary are therefore handles for that search.`;
  if (!notes) return base.slice(0, cap);
  const lead = `\n\nThe session keeps its own notes file (${notes.path}); its first ${NOTES_CAP.toLocaleString('en-US')} characters are returned to the session verbatim after this compaction. Its content now:\n`;
  const text = notes.text.trimEnd(), room = cap - base.length - lead.length;
  if (text.length <= room) return base + lead + text;
  if (room < 200) return base.slice(0, cap); // a long plugin path leaves no useful room; the notes still return through the restore brief
  const marker = `
[cut here: ${text.length.toLocaleString('en-US')} chars in the file]`;
  return base + lead + charSafePrefix(text, room - marker.length) + marker;
}

// DESIGN §3.4. Never returns a decision (a block would cancel compaction). v1.8: the snapshot blob is gone (pre-compaction entries stay in
// the same .jsonl and the event log indexes them, so the blob was a second copy: 225 of 256 MB in blobs/), the audit is gone, and the hook
// answers for agents too, with the summariser note only. The task-state record is still written, for the main agent only.
export async function preCompact(input: HookInput): Promise<RawStdout> {
  const sessionId = String(input.session_id ?? 'unknown'), tp = String(input.transcript_path ?? ''), main = !input.agent_id;
  if (main && tp) {
    // A failure here (transcript missing or unreadable) must not cost the summariser note: log it and go on.
    try {
      // Always rebuilt from the whole transcript, never from a previous record (DESIGN §3.4: no summary-of-summary).
      const ts: TaskState = JSON.parse(JSON.stringify(extractTaskState(readTranscript(tp, 0).entries, recallPointers(loadState(sessionId))), redactJson));
      const dir = paths.sessionDir(sessionId);
      writeFileAtomic(path.join(dir, 'task-state.md'), renderTaskState(ts));
      writeFileAtomic(path.join(dir, 'task-state.json'), JSON.stringify(ts) + '\n');
    } catch (e) { log('error', 'pre-compact task state failed', String(e)); }
  }
  let notes: ReturnType<typeof resolveNotes> = null;
  if (main) { try { notes = resolveNotes(paths.projectKey(String(input.cwd ?? '')), sessionId, tp); } catch (e) { log('warn', 'pre-compact notes not read', String(e)); } }
  const rawStdout = compactInstructions(sessionId, notes);
  log('info', 'pre-compact instructions written', { sessionId, trigger: input.trigger, agent: main ? 'main' : String(input.agent_id), notes: notes?.text.length ?? 0, chars: rawStdout.length });
  return { rawStdout };
}
export const handler = preCompact;
