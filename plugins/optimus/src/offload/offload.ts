import type { HookInput } from '../lib/run-hook.js';
import { paths } from '../lib/paths.js';
import { redactSensitive } from '../lib/redaction.js';
import { storeBlob } from './blobs.js';
import { buildPlaceholder } from './placeholder.js';
import { loadState, saveState } from '../lib/session-state.js';
import { log } from '../lib/log.js';
export function largestStringField(obj: unknown): { path: (string | number)[]; value: string } | null {
  const found: { path: (string | number)[]; value: string }[] = [];
  const walk = (v: unknown, p: (string | number)[]) => { if (typeof v === 'string') found.push({ path: p, value: v }); else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, i])); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, [...p, k]); };
  walk(obj, []); found.sort((a, b) => b.value.length - a.value.length);
  if (!found.length) return null; if (found.length > 1 && found[0].value.length < 2 * found[1].value.length) return null; return found[0];
}
export function setAtPath(obj: unknown, p: (string | number)[], value: string): unknown {
  if (!p.length) return value; const clone: any = Array.isArray(obj) ? [...(obj as unknown[])] : { ...(obj as object) }; clone[p[0]] = setAtPath(clone[p[0]], p.slice(1), value); return clone;
}
/** A command carrying this literal is never offloaded: its output reaches the session as Claude Code delivers it. That is whole only up
 *  to Claude Code's own Bash limit (bashOutputMaxChars, 30,000 chars by default): past it the harness saves the output to a file and
 *  hands over a preview and the path, before any hook sees the output, so nothing here can lift that (review 2026-12-03). */
export const FULL_OUTPUT_MARKER = '#optimus:full';
const isShellTool = (tool: unknown) => tool === 'Bash' || tool === 'PowerShell';
export function offload(input: HookInput) {
  const started = Date.now(); const cfg = paths.config().offload ?? {};
  // v1.4: shell output offloads from 10,000 chars (134 shell results in one live session summed to 434K chars with only three over 20K); other tools keep 20,000.
  const threshold = cfg.thresholdChars ?? (input.tool_name === 'Bash' || input.tool_name === 'PowerShell' ? 10000 : 20000), headLines = cfg.headLines ?? 30, tailLines = cfg.tailLines ?? 15;
  const sessionId = String(input.session_id ?? 'unknown'); const agentId = input.agent_id ? String(input.agent_id) : 'main';
  const target = largestStringField(input.tool_response); if (!target || target.value.length < threshold) return undefined;
  const command = (input.tool_input as { command?: unknown } | undefined)?.command;
  // v1.8 lever: the session sets its own output cap per call, the way Freehand's model sets timeout_s. `#` opens a comment in bash and in
  // PowerShell alike, so the marker rides on any command without changing it. Logged, so the log shows how often the lever is pulled.
  if (isShellTool(input.tool_name) && typeof command === 'string' && command.includes(FULL_OUTPUT_MARKER)) { log('info', 'offload skipped: #optimus:full', { tool: String(input.tool_name), chars: target.value.length }); return undefined; }
  const state = loadState(sessionId, agentId);
  const redacted = redactSensitive(target.value);
  // Oversize fields redact to a bare marker (DESIGN §3.7); a placeholder built from it would hide the whole output, so leave it alone.
  if (redacted.text.startsWith('[REDACTED:oversize')) return undefined;
  // Whole-line head+tail (§3.2) cannot shrink few-but-long-line output (minified JSON); skip rather than emit something no shorter. id16 is always 16 chars, so a dummy id gives the exact length.
  if (buildPlaceholder({ text: redacted.text, chars: redacted.text.length, lines: redacted.text.split('\n').length, id16: '0'.repeat(16), seen: false, headLines, tailLines }).length >= target.value.length) return undefined;
  const blob = storeBlob(redacted.text, { tool: String(input.tool_name), sessionId, command: typeof command === 'string' ? command : undefined });
  const seen = state.seenBlobs.includes(blob.id); if (!seen) { state.seenBlobs = [...state.seenBlobs, blob.id].slice(-500); saveState(sessionId, state, agentId); }
  if (Date.now() - started > 2000) { log('warn', 'offload exceeded 2 s; leaving output untouched'); return undefined; }
  // Offloads were never logged (0 lines in 10,209 of hooks.log on 2026-12-03), so how often and how much could only be guessed from blobs/.
  log('info', 'offload', { tool: String(input.tool_name), chars: blob.chars, id16: blob.id16 });
  const replacement = buildPlaceholder({ text: redacted.text, chars: blob.chars, lines: blob.lines, id16: blob.id16, seen, headLines, tailLines });
  return { hookSpecificOutput: { hookEventName: 'PostToolUse' as const, updatedToolOutput: setAtPath(input.tool_response, target.path, replacement) } };
}
