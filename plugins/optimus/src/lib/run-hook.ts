import { readStdin } from './stdin.js';
import { log } from './log.js';
export type HookInput = { session_id?: string; transcript_path?: string; cwd?: string; hook_event_name?: string; agent_id?: string; agent_type?: string; [k: string]: unknown };
/** A handler's way to print plain text instead of a JSON hook output; an empty string prints nothing. */
export type RawStdout = { rawStdout: string };
const isRawStdout = (out: unknown): out is RawStdout => !!out && typeof out === 'object' && typeof (out as RawStdout).rawStdout === 'string';
export async function runHook(event: string, fn: (input: HookInput) => Promise<unknown>): Promise<void> {
  process.on('uncaughtException', (e) => { log('error', `uncaught in ${event}`, String(e)); process.exit(0); });
  process.on('unhandledRejection', (e) => { log('error', `unhandled in ${event}`, String(e)); process.exit(0); });
  let input: HookInput = {}; const raw = await readStdin();
  if (raw.trim()) { try { input = JSON.parse(raw); } catch (e) { log('error', `stdin parse failed for ${event}`, { chars: raw.length, error: e instanceof Error ? e.name : 'parse error' }); process.exit(0); } }
  // Pipes are asynchronous on macOS and Windows: exiting right after write() drops anything past the ~64 KB buffer, so exit from the write callback.
  // v1.8: a handler that returns `{ rawStdout }` prints that text as it is. PreCompact's exit-0 stdout is appended to the summariser's
  // instructions as plain text (binary 2.1.336: "stdout appended as custom compact instructions"); a JSON object there would be read as prose.
  try {
    const out = await fn(input); const text = out === undefined ? '' : isRawStdout(out) ? out.rawStdout : JSON.stringify(out);
    if (text) { process.stdout.write(text, () => process.exit(0)); return; }
  } catch (e) { log('error', `handler threw in ${event}`, String(e)); }
  process.exit(0);
}
