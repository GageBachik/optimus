import os from 'node:os';
import path from 'node:path';
import { existsSync, openSync, readFileSync, readSync, fstatSync, closeSync } from 'node:fs';
import { paths } from './paths.js';
import { readJson, writeFileAtomic } from './atomic.js';
import type { HookInput } from './run-hook.js';

/** DESIGN §3.14 (v1.8). The Freehand paper (arXiv 2612.02442) measured that presets help lower-tier models and cost frontier models:
 *  Claude Code led by 6.7 points on Sonnet 5.5 and trailed by 7.0 on Opus 5.5. So the plugin's own scaffolding (imperative briefs, the
 *  Stop-hook block, regex-encoded restore sections) is kept for the models it helps and withdrawn for the ones it costs.
 *  `frontier`: descriptive briefs, no forced turn. `scaffold`: the behaviour of v1.7, string for string. */
export type Tier = 'frontier' | 'scaffold';
const FRONTIER_RE = /opus|fable|mythos/i;
export const tierOfModel = (model: string | undefined | null): Tier | null => (model ? (FRONTIER_RE.test(model) ? 'frontier' : 'scaffold') : null);

/** The model id of the last assistant entry in a transcript, read from its tail only (transcripts reach 140 MB). */
export function lastModel(transcriptPath: string, tailBytes = 262144): string | null {
  if (!transcriptPath || !existsSync(transcriptPath)) return null;
  let fd: number | undefined;
  try {
    fd = openSync(transcriptPath, 'r'); const size = fstatSync(fd).size; const n = Math.min(size, tailBytes); const buf = Buffer.alloc(n); readSync(fd, buf, 0, n, size - n);
    const re = /"model":"([^"<]+)"/g; let m: RegExpExecArray | null, last: string | null = null; const text = buf.toString('utf8');
    while ((m = re.exec(text))) last = m[1]; // "<synthetic>" (an API error record) is excluded by the character class
    return last;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

/** What a session's hooks have learned about its tier: `tier` is the last one read from a real model id, `shown` the tier the start-up
 *  brief was written for, `guessed` whether that brief was written before any model was known. In sessions/<id>/main/, so SessionEnd
 *  removes it with the rest. */
export type TierRecord = { tier?: Tier; shown?: Tier; guessed?: boolean; auto?: unknown };
const tierFile = (sessionId: string) => path.join(paths.sessionDir(sessionId), 'tier.json');
export function loadTierRecord(sessionId: string): TierRecord { const r = readJson<TierRecord>(tierFile(sessionId)); return r && typeof r === 'object' ? r : {}; }
export function saveTierRecord(sessionId: string, patch: TierRecord): void { try { writeFileAtomic(tierFile(sessionId), JSON.stringify({ ...loadTierRecord(sessionId), ...patch }) + '\n'); } catch { /* a brief is not worth failing a hook for */ } }

/** The tier when something actually says what it is, else null: config.tier / OPTIMUS_TIER, the hook input's `model`, the last model in
 *  the transcript, then what an earlier hook of this session recorded. Review 2026-12-03: Claude Code 2.1.336 sends no `model` on an
 *  interactive startup or /clear, and UserPromptSubmit never carries one, so before the first assistant turn nothing is known; callers
 *  that would spend something on a guess (the once-per-folder domain decision) ask this and wait. */
export function knownTier(input: HookInput): Tier | null {
  const forced = process.env.OPTIMUS_TIER ?? paths.config().tier; if (forced === 'frontier' || forced === 'scaffold') return forced;
  const m = input.model; const id = typeof m === 'string' ? m : m && typeof m === 'object' ? String((m as { id?: unknown }).id ?? '') : '';
  const read = tierOfModel(id) ?? tierOfModel(lastModel(String(input.transcript_path ?? '')));
  if (read) return read;
  return input.session_id && !input.agent_id ? loadTierRecord(String(input.session_id)).tier ?? null : null;
}
/** The model a new session starts on when nothing on the command line says otherwise: ANTHROPIC_MODEL, then `model` in Claude Code's
 *  user settings. An alias (`opus[1m]`, `sonnet`, `fable`) is enough for tierOfModel; `default` names no model. A guess: `--model` and
 *  `/model` override it without leaving a trace a SessionStart hook can read. */
export function defaultModelTier(home: string = os.homedir()): Tier | null {
  let model: unknown = process.env.ANTHROPIC_MODEL;
  if (!model) { try { model = JSON.parse(readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'), 'utf8'))?.model; } catch {} }
  return typeof model === 'string' && model && !/^default$/i.test(model.trim()) ? tierOfModel(model) : null;
}
/** knownTier, else the configured default model's tier, else frontier (an unknown model on this plugin's machines is the session
 *  default). A subagent is judged by its parent's transcript: SubagentStart carries no model, and 99.9% of this owner's agent entries ran
 *  on the session's own model. */
export function tierFor(input: HookInput): Tier { return knownTier(input) ?? defaultModelTier() ?? 'frontier'; }
