import os from 'node:os';
import path from 'node:path';
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';

/** DESIGN §3.8 (v1.8): which compaction window is in force, as Claude Code 2.1.336 itself resolves it. Read from the installed binary
 *  (2026-12-03): `h = hasOwn(byModel, key) ? byModel[key] : default; if (h !== undefined && h !== "auto") return h; return <harness default>`,
 *  with CLAUDE_CODE_AUTO_COMPACT_WINDOW checked before either. So a `modelSettings.<model>.autoCompactWindow` entry REPLACES the top-level
 *  key for that model, and "auto" means Claude Code's own default, not the top-level number. The owner's settings held top-level 333000
 *  beside ten per-model "auto" entries: `kb doctor` reported PASS on a number that was in force for no model.
 *  This file is imported by hooks' neighbours (the meter) and by the CLI: it reaches fs and os only. */
export type Window = number | 'auto';
export type WindowSource = 'env' | 'model' | 'top' | 'default';
export type Resolved = { window: Window; source: WindowSource };
/** Claude Code's floor (`w0=1e5`): a settings value below it is dropped by the schema, an env value below it is raised to it. */
export const MIN_WINDOW = 100000;
/** What "auto" is documented to be on a model with a native 1M window (code.claude.com model-config, "Set the auto-compact window").
 *  Documented, not observed: the value is served to the client, and no compaction had been logged under 2.1.336 when this was written.
 *  `kb doctor`'s compaction-observed line is the measurement; `kb setup --pin` is the fallback if it disagrees. */
export const AUTO_DOCUMENTED_WINDOW = 400000;
/** The trigger is `window − min(maxOutputTokens, 20000) − 13000` in the 2.1.336 binary: 333000 gave the 300K the transcripts show, 400000 gives 367000. */
export const compactPoint = (window: number): number => window - 33000;

/** A token count as the env var accepts it: digits with an optional k or m suffix (`200k`, `1m`; suffixes since 2.1.304). */
export function parseTokenCount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(v); if (!m) return null;
  const n = Math.floor(Number(m[1]) * (m[2] === '' ? 1 : /k/i.test(m[2]) ? 1000 : 1_000_000));
  return n > 0 ? n : null;
}
const settingsNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= MIN_WINDOW ? v : null);
/** The `modelSettings` entry for a model id. Transcripts carry the bare id (`claude-fable-5-2`); a `[1m]` suffix on either side names the same model. */
function modelEntry(settings: any, model: string | undefined | null): any {
  const ms = settings?.modelSettings; if (!model || !ms || typeof ms !== 'object') return undefined;
  const bare = model.replace(/\[[^\]]*\]$/, '');
  for (const k of [model, bare, `${bare}[1m]`]) if (Object.hasOwn(ms, k) && ms[k] && typeof ms[k] === 'object') return ms[k];
  return undefined;
}
/** The window in force for `model` (omit it for the default every model without its own entry gets). `env` is the process environment;
 *  a CLAUDE_CODE_AUTO_COMPACT_WINDOW in the settings file's own `env` block counts too, since Claude Code applies that block to every session. */
export function resolveWindow(settings: any, env: Record<string, string | undefined> = {}, model?: string | null): Resolved {
  const fromEnv = parseTokenCount(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? settings?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (fromEnv !== null) return { window: Math.max(fromEnv, MIN_WINDOW), source: 'env' };
  const entry = modelEntry(settings, model);
  if (entry && Object.hasOwn(entry, 'autoCompactWindow')) {
    if (entry.autoCompactWindow === 'auto') return { window: 'auto', source: 'model' };
    const n = settingsNumber(entry.autoCompactWindow); if (n !== null) return { window: n, source: 'model' };
    // anything else fails Claude Code's schema and is dropped there, so the top-level key applies
  }
  const top = settingsNumber(settings?.autoCompactWindow);
  return top !== null ? { window: top, source: 'top' } : { window: 'auto', source: 'default' };
}
export const kTokens = (n: number): string => `${Math.round(n / 1000)}K`;
/** `400K window (compacts ~367K)` or `auto (400K documented) window (compacts ~367K)`: the wording the meter, setup and doctor share. */
export function describeWindow(w: Window): string {
  return w === 'auto' ? `auto (${kTokens(AUTO_DOCUMENTED_WINDOW)} documented) window (compacts ~${kTokens(compactPoint(AUTO_DOCUMENTED_WINDOW))})` : `${kTokens(w)} window (compacts ~${kTokens(compactPoint(w))})`;
}

/** `~/.claude/settings.json` parsed, or {} when it is missing or unreadable. */
export function readSettings(home: string = os.homedir()): any {
  try { const s = JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')); return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; } catch { return {}; }
}
/** Claude Code's own ceiling for a Bash call's `timeout` when nothing raises it (`s=600000` in the binary). */
export const BASH_TIMEOUT_DEFAULT_CEILING_MS = 600000;
/** The highest `timeout` a Bash call may ask for, from the settings file's `env.BASH_MAX_TIMEOUT_MS` (`kb setup` writes two hours there).
 *  Only the settings file is read: it is what every session on the machine gets, whichever shell launched it. */
export function bashTimeoutCeilingMs(home: string = os.homedir()): number {
  const v = readSettings(home)?.env?.BASH_MAX_TIMEOUT_MS; const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : BASH_TIMEOUT_DEFAULT_CEILING_MS;
}

/** Where Claude Code keeps transcripts (`OPTIMUS_CLAUDE_PROJECTS` overrides it for tests). */
export const claudeProjectsRoot = (home: string = os.homedir()): string => path.normalize(process.env.OPTIMUS_CLAUDE_PROJECTS ?? path.join(home, '.claude', 'projects'));
/** Claude Code's folder name for a working directory: every non-alphanumeric character becomes `-` (`C:\Users\Gage Bachik\x` → `C--Users-Gage-Bachik-x`). */
export const claudeProjectDirName = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

/** The lines of `file` that contain `needle`, last line first, without loading the file (main transcripts reach 140 MB): 4 MB chunks are
 *  read backwards and searched as bytes, and only a line with a hit is decoded. Stops quietly at `deadline` (epoch ms) or on a read error.
 *  A needle written with bare quotes (`"subtype":"compact_boundary"`) matches only a real JSON key: inside a quoted tool output the same
 *  text is stored as `\"subtype\":\"compact_boundary\"`. */
export function* linesContaining(file: string, needle: string, opts: { deadline?: number; chunkBytes?: number; maxLineBytes?: number } = {}): Generator<string> {
  const nb = Buffer.from(needle, 'utf8'), chunk = Math.max(opts.chunkBytes ?? 4 * 1048576, nb.length), maxLine = opts.maxLineBytes ?? 4 * 1048576;
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r'); const size = fstatSync(fd).size; const f = fd;
    const read = (from: number, to: number) => { const b = Buffer.alloc(Math.max(0, to - from)); let got = 0; while (got < b.length) { const n = readSync(f, b, got, b.length - got, from + got); if (n <= 0) break; got += n; } return b.subarray(0, got); };
    /** [start, end) of the line holding byte `p`, or null when it is longer than maxLine. */
    const lineAt = (p: number): [number, number] | null => {
      let start = p; for (;;) { if (start === 0) break; const from = Math.max(0, start - 65536), i = read(from, start).lastIndexOf(0x0a); if (i >= 0) { start = from + i + 1; break; } start = from; if (p - start > maxLine) return null; }
      let end = p; for (;;) { if (end >= size) { end = size; break; } const b = read(end, Math.min(size, end + 65536)), i = b.indexOf(0x0a); if (i >= 0) { end += i; break; } end += b.length; if (b.length === 0) break; if (end - start > maxLine) return null; }
      return [start, end];
    };
    let lastLineStart = Infinity;
    for (let end = size; end > 0; end -= chunk) {
      if (opts.deadline !== undefined && Date.now() > opts.deadline) return;
      // The chunk runs needle-length past `end`, so a hit straddling two chunks is found once: by the chunk it starts in.
      const start = Math.max(0, end - chunk), buf = read(start, Math.min(size, end + nb.length - 1));
      for (let i = buf.lastIndexOf(nb); i >= 0; i = i > 0 ? buf.lastIndexOf(nb, i - 1) : -1) {
        const p = start + i; if (p >= end || p >= lastLineStart) continue; // counted by the later chunk, or a second hit on a line already given
        const span = lineAt(p); if (!span) continue;
        lastLineStart = span[0]; yield read(span[0], span[1]).toString('utf8');
      }
    }
  } catch { /* unreadable or vanished mid-scan: whatever was found stands */ } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}
export const COMPACT_BOUNDARY_NEEDLE = '"subtype":"compact_boundary"';
/** The `compact_boundary` system entries of one transcript, last first. */
export function* compactBoundaries(file: string, deadline?: number): Generator<any> {
  for (const line of linesContaining(file, COMPACT_BOUNDARY_NEEDLE, { deadline })) { try { const e = JSON.parse(line); if (e?.type === 'system' && e?.subtype === 'compact_boundary') yield e; } catch { /* a torn line */ } }
}
/** `2.1.336` ≥ `2.1.336`; a missing or unparseable version is older than everything. */
export function versionAtLeast(version: unknown, min: string): boolean {
  if (typeof version !== 'string' || !/^\d+(\.\d+)*/.test(version)) return false;
  const a = version.split(/[.\-+]/).map((x) => parseInt(x, 10) || 0), b = min.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d !== 0) return d > 0; }
  return true;
}
/** The first Claude Code whose window resolution this file describes; under 2.1.332 the top-level 333000 was still in force (preTokens 300K–318K). */
export const WINDOW_RULES_SINCE = '2.1.336';
/** `preTokens` of the most recent threshold compactions, newest first: what the window measures to, as opposed to what is documented.
 *  Counted: `trigger: "auto"` and not `precomputed` (a precomputed or idle compaction fires below the window; 317 of 988 auto boundaries on
 *  disk were precomputed), in MAIN transcripts (`<project>/<session>.jsonl`; 813 of 1,027 compactions sit in workflow agents, whose window
 *  an agent's own frontmatter can lower), written by Claude Code ≥ `minVersion`. Cheap by construction: only files modified in the last
 *  `days`, newest first, each read from its tail, and the whole scan stops at `budgetMs`. */
export function observedCompactions(projectsRoot: string, opts: { minVersion?: string; days?: number; max?: number; budgetMs?: number; now?: number } = {}): number[] {
  const now = opts.now ?? Date.now(), deadline = Date.now() + (opts.budgetMs ?? 2000), since = now - (opts.days ?? 14) * 86_400_000, max = opts.max ?? 20, minVersion = opts.minVersion ?? WINDOW_RULES_SINCE;
  const files: { file: string; mtime: number }[] = [];
  try {
    for (const proj of readdirSync(projectsRoot, { withFileTypes: true })) {
      if (!proj.isDirectory() || Date.now() > deadline) continue;
      const dir = path.join(projectsRoot, proj.name); let names: string[]; try { names = readdirSync(dir); } catch { continue; }
      for (const n of names) { if (!n.endsWith('.jsonl')) continue; try { const st = statSync(path.join(dir, n)); if (st.isFile() && st.mtimeMs >= since) files.push({ file: path.join(dir, n), mtime: st.mtimeMs }); } catch {} }
    }
  } catch { return []; }
  files.sort((a, b) => b.mtime - a.mtime);
  const out: number[] = [];
  for (const { file } of files) {
    if (out.length >= max || Date.now() > deadline) break;
    for (const e of compactBoundaries(file, deadline)) {
      const m = e.compactMetadata;
      if (m?.trigger === 'auto' && !m.precomputed && typeof m.preTokens === 'number' && versionAtLeast(e.version, minVersion)) { out.push(m.preTokens); if (out.length >= max) break; }
    }
  }
  return out;
}
export const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
