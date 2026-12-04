import os from 'node:os';
import path from 'node:path';
import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { canonical } from './paths.js';
import { claudeProjectDirName, claudeProjectsRoot, compactBoundaries, describeWindow, kTokens, readSettings, resolveWindow } from './compact-window.js';

/** v1.8: the meter. Freehand's runtime appends context size, cost and elapsed time after every turn; here it is a command
 *  the session runs when it wants the numbers (`kb meter`), because both design critics rejected a per-prompt line and a tool-output
 *  footer: an injected line every turn is one more thing the model did not ask for. Nothing in this file writes anything.
 *  A transcript is read from both ends, never whole (they reach 140 MB), except for the byte search that counts compactions. */
type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number };
/** Complete lines of the last `bytes` of a file (the first, possibly cut, line is dropped unless the read began at byte 0), and whether that was the whole file. */
function tailLines(file: string, bytes: number): { lines: string[]; whole: boolean } {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, n = Math.min(size, bytes), buf = Buffer.alloc(n); let got = 0; while (got < n) { const r = readSync(fd, buf, got, n - got, size - n + got); if (r <= 0) break; got += r; }
    const text = buf.subarray(0, got); const from = n === size ? 0 : text.indexOf(0x0a) + 1; // split on the newline BYTE: a raw U+2028 inside a line is not a line end
    return { lines: n === size || from > 0 ? text.subarray(from).toString('utf8').split('\n') : [], whole: n === size };
  } finally { closeSync(fd); }
}
function headLines(file: string, bytes: number): { lines: string[]; whole: boolean } {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, n = Math.min(size, bytes), buf = Buffer.alloc(n); let got = 0; while (got < n) { const r = readSync(fd, buf, got, n - got, got); if (r <= 0) break; got += r; }
    const text = buf.subarray(0, got), last = n === size ? got : text.lastIndexOf(0x0a);
    return { lines: last > 0 ? text.subarray(0, last).toString('utf8').split('\n') : [], whole: n === size };
  } finally { closeSync(fd); }
}
const parse = (line: string): any => { try { return JSON.parse(line); } catch { return null; } };
/** The last assistant entry that carries `usage`, and the newest timestamp, from the tail. The tail grows (256 KB, 4 MB, 64 MB) only when
 *  it holds no such entry: one tool result can be a 1.75M-char line. `<synthetic>` is an API-error record with zeroed usage, not a turn. */
export function lastUsage(file: string): { usage: Usage | null; model: string | null; lastTs: string | null } {
  let newest: string | null = null;
  for (const bytes of [262144, 4 * 1048576, 64 * 1048576]) {
    let read: { lines: string[]; whole: boolean }; try { read = tailLines(file, bytes); } catch { break; }
    const { lines, whole } = read; let lastTs: string | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]; if (!l) continue;
      if (lastTs === null) { const m = /"timestamp":"([^"]+)"/.exec(l.length > 4096 ? l.slice(0, 2048) + l.slice(-2048) : l); if (m) lastTs = m[1]; }
      if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
      const e = parse(l); const u = e?.message?.usage, model = e?.message?.model;
      if (e?.type === 'assistant' && u && typeof u === 'object' && typeof model === 'string' && model !== '<synthetic>') return { usage: u, model, lastTs: lastTs ?? e.timestamp ?? null };
    }
    newest = lastTs; if (whole) break;
  }
  return { usage: null, model: null, lastTs: newest };
}
/** The first timestamp in the file: its opening entries (`last-prompt`, `mode`, `permission-mode`…) carry none, and the first that does may sit behind a long first prompt. */
export function firstTimestamp(file: string): string | null {
  for (const bytes of [65536, 1048576, 16 * 1048576]) {
    let read: { lines: string[]; whole: boolean }; try { read = headLines(file, bytes); } catch { break; }
    const { lines, whole } = read;
    for (const l of lines) { if (!l.includes('"timestamp"')) continue; const t = parse(l)?.timestamp; if (typeof t === 'string') return t; }
    if (whole) break;
  }
  return null;
}
const elapsed = (ms: number): string => { const min = Math.max(0, Math.floor(ms / 60000)), h = Math.floor(min / 60); return h ? `${h}h${String(min % 60).padStart(2, '0')}m` : `${min}m`; };
/** `context 212K of 400K window (compacts ~367K) · this session: 3 compactions · 3h12m · model claude-fable-5-2`.
 *  Context is what the next request will carry: the input, cache-read and cache-creation tokens of the last assistant entry plus that
 *  response's output tokens. That four-term sum is the one `compactMetadata.preTokens` matches (exactly in 34 of 203 real compactions,
 *  the three-term sum in none, 2026-12-03); without the output the meter read 20-34K low just before real compactions. Elapsed runs from the first timestamped entry to the newest one, so the line is the same whenever it
 *  is printed for the same transcript; in a live session the newest entry is seconds old. The window is the one in force for that entry's model. */
export function meterLine(transcriptPath: string, settings: any, env: Record<string, string | undefined> = {}): string {
  if (!transcriptPath || !existsSync(transcriptPath)) return `no transcript at ${transcriptPath || '(none)'}`;
  const last = lastUsage(transcriptPath);
  let compactions = 0; for (const _ of compactBoundaries(transcriptPath)) compactions++;
  const first = firstTimestamp(transcriptPath), t0 = first ? Date.parse(first) : NaN, t1 = last.lastTs ? Date.parse(last.lastTs) : NaN;
  const session = `this session: ${compactions} compaction${compactions === 1 ? '' : 's'}${Number.isFinite(t0) && Number.isFinite(t1) ? ` · ${elapsed(t1 - t0)}` : ''}`;
  if (!last.usage || !last.model) return `context unknown (no assistant turn with usage yet) of ${describeWindow(resolveWindow(settings, env).window)} · ${session}`;
  const u = last.usage, context = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
  return `context ${kTokens(context)} of ${describeWindow(resolveWindow(settings, env, last.model).window)} · ${session} · model ${last.model}`;
}

/** The newest main transcript (`<project>/<session>.jsonl`; agent transcripts sit one level down and are not candidates) for a working
 *  directory. A shell that has `cd`'d into a subfolder still belongs to the session opened above it, so parents are tried in turn; each
 *  folder is tried as spelled and as it is on disk (a launcher may hand over `GAGEBA~1` for `Gage Bachik`). */
export function currentTranscript(cwd: string, root: string): string | null {
  const seen = new Set<string>();
  for (const base of [path.resolve(cwd), canonical(cwd)]) {
    for (let dir = base, i = 0; i < 12; i++) {
      const pd = path.join(root, claudeProjectDirName(dir));
      if (!seen.has(pd)) {
        seen.add(pd);
        let best: { file: string; mtime: number } | null = null;
        try { for (const n of readdirSync(pd)) { if (!n.endsWith('.jsonl')) continue; const f = path.join(pd, n), st = statSync(f); if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { file: f, mtime: st.mtimeMs }; } } catch { /* no such project folder */ }
        if (best) return best.file;
      }
      const up = path.dirname(dir); if (up === dir) break; dir = up;
    }
  }
  return null;
}
/** `<root>/<any project>/<sessionId>.jsonl`: a session id is unique across projects, so the folder need not be known. */
export function transcriptOfSession(sessionId: string, root: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null; // a session id is a file name here, never a path
  try { for (const d of readdirSync(root, { withFileTypes: true })) { if (!d.isDirectory()) continue; const f = path.join(root, d.name, `${sessionId}.jsonl`); if (existsSync(f)) return f; } } catch {}
  return null;
}
/** `kb meter [--session <id>] [--transcript <path>]`: one line on stdout. Exit 1 when no transcript is found, 2 on a bad argument.
 *  Which session: `--transcript`, then `--session`, then CLAUDE_CODE_SESSION_ID (Claude Code 2.1.336 sets it in the environment of a
 *  Bash call), and only then the newest transcript of the folder. That last one is a guess: with two sessions open in one folder it is
 *  whichever wrote last, and from a subfolder with old transcripts of its own it never reaches the parent's live one (review 2026-12-03:
 *  session A was told B's context size under "this session"). So when the guess is used the line names the session it picked. */
export function runMeter(argv: string[], io: { out(s: string): void; err(s: string): void }, home: string = os.homedir()): number {
  const value = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv.includes('--help') || argv.includes('-h')) { io.out('usage: kb meter [--session <id>] [--transcript <path>]\n  context size against the compaction point, compactions and elapsed time of one session: --transcript, else --session, else the\n  session named by CLAUDE_CODE_SESSION_ID, else the newest transcript of this folder (the line then says which session that is)\n'); return 0; }
  for (const f of ['--session', '--transcript']) if (argv.includes(f) && !value(f)) { io.err(`${f} needs a value\n`); return 2; }
  const root = claudeProjectsRoot(home), session = value('--session'), own = process.env.CLAUDE_CODE_SESSION_ID;
  let file = value('--transcript') ?? (session ? transcriptOfSession(session, root) : own ? transcriptOfSession(own, root) : null), guessed = '';
  if (!file && !session && !value('--transcript')) { file = currentTranscript(process.cwd(), root); if (file) guessed = path.basename(file, '.jsonl'); }
  if (!file || !existsSync(file)) { io.err(session ? `no transcript for session ${session} under ${root}\n` : `no transcript found for ${process.cwd()} under ${root}; pass --session <id>\n`); return 1; }
  io.out(`${meterLine(file, readSettings(home), process.env)}${guessed ? ` · session ${guessed.slice(0, 8)} (the newest transcript of this folder; --session <id> names another)` : ''}\n`);
  return 0;
}
