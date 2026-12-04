import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { paths, defaultDeviceId } from '../lib/paths.js';
export { defaultDeviceId };
import { editJson, backupFile } from './backup.js';
import { describeWindow, resolveWindow } from '../lib/compact-window.js';
const HEADING = '## Compaction instructions (optimus)';
/** The shipped compaction instructions; resolved next to dist/kb.js (`../skills`) or src/cli (`../../skills`). */
export function compactionInstructionsPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [path.join(here, '..', 'skills', 'kb', 'compaction-instructions.md'), path.join(here, '..', '..', 'skills', 'kb', 'compaction-instructions.md')].find(existsSync) ?? path.join(here, '..', 'skills', 'kb', 'compaction-instructions.md');
}
/** DESIGN §3.8/§3.9: the settings `kb setup` writes (settings.json backed up first), deviceId into config.json, optional CLAUDE.md append.
 *  v1.4: 333000, a third of the 1M window. At 200000 a live session compacted three times in 50 minutes with a 160K floor after each.
 *  v1.8 (2026-12-03): 400000, the number Claude Code documents for "auto" on a model with a native 1M window (compaction near 367K), so
 *  a model with no entry of its own gets the same window as one left on "auto". */
export const AUTO_COMPACT_WINDOW = 400000;
/** Windows an earlier `kb setup` wrote. A per-model entry holding one of these is this plugin's old value, not the user's choice. */
const OLDER_OPTIMUS_WINDOWS = [200000, 333000];
/** Exactly two hours. Claude Code clamps a Bash call's `timeout` to max(BASH_MAX_TIMEOUT_MS or 600000, the 120 s default), so without this
 *  a session cannot ask for more than ten minutes however long the job is. Not higher: a ceiling above two hours also becomes the
 *  background limit of unattended sessions (env-vars reference). The 120 s default is left alone; only what a call may ask for changes. */
export const BASH_MAX_TIMEOUT_MS = '7200000';
/** How Claude Code 2.1.336 names a plugin's output style: `${plugin}:${frontmatter name || file name}` (`Bni` in the installed binary,
 *  read 2026-12-03), looked up by exact, case-sensitive name from the `outputStyle` setting. */
export const FREEHAND_STYLE = 'optimus:Freehand';
export type SetupOpts = { device?: string; appendClaudeMd?: boolean; pin?: boolean; noTimeouts?: boolean; style?: boolean; print?: (line: string) => void };
/** Applies the settings changes to `s` in place. `changed` lines are edits (a backup is written when there is one), `info` lines are
 *  things found and left alone. Pure, so `setup` can ask "is there anything to write?" on a copy before it touches the file. */
export function applySettings(s: any, opts: Pick<SetupOpts, 'pin' | 'noTimeouts' | 'style'> = {}): { changed: string[]; info: string[] } {
  const changed: string[] = [], info: string[] = [];
  if (s.autoCompactWindow === AUTO_COMPACT_WINDOW) info.push(`autoCompactWindow already ${AUTO_COMPACT_WINDOW}`);
  else { s.autoCompactWindow = AUTO_COMPACT_WINDOW; changed.push(`set autoCompactWindow: ${AUTO_COMPACT_WINDOW}`); }
  // A per-model entry replaces the top-level key for that model (compact-window.ts), so the top-level write above reaches only models
  // without one. "auto" is Claude Code's own standard and stays. `--pin` is the fallback if "auto" is ever observed not to be 400K.
  if (s.modelSettings && typeof s.modelSettings === 'object' && !Array.isArray(s.modelSettings)) for (const [model, entry] of Object.entries<any>(s.modelSettings)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const v = entry.autoCompactWindow, at = `modelSettings.${model}.autoCompactWindow`;
    if (opts.pin) { if (v !== AUTO_COMPACT_WINDOW) { entry.autoCompactWindow = AUTO_COMPACT_WINDOW; changed.push(`${at}: ${JSON.stringify(v) ?? 'unset'} -> ${AUTO_COMPACT_WINDOW} (--pin)`); } }
    else if (typeof v === 'number' && OLDER_OPTIMUS_WINDOWS.includes(v)) { entry.autoCompactWindow = AUTO_COMPACT_WINDOW; changed.push(`${at}: ${v} -> ${AUTO_COMPACT_WINDOW} (${v} was an older optimus value)`); }
    else if (typeof v === 'number' && v !== AUTO_COMPACT_WINDOW) info.push(`${at}: ${v} is your own value, left as it is`);
  }
  if (!opts.noTimeouts) {
    const env = s.env;
    if (env !== undefined && (!env || typeof env !== 'object' || Array.isArray(env))) info.push('env is not an object, BASH_MAX_TIMEOUT_MS not written');
    else if (env && env.BASH_MAX_TIMEOUT_MS !== undefined) info.push(`env.BASH_MAX_TIMEOUT_MS already ${JSON.stringify(env.BASH_MAX_TIMEOUT_MS)}, left as it is`);
    else { s.env = { ...(env ?? {}), BASH_MAX_TIMEOUT_MS }; changed.push(`set env.BASH_MAX_TIMEOUT_MS: "${BASH_MAX_TIMEOUT_MS}" (a Bash call may set its timeout up to ${Number(BASH_MAX_TIMEOUT_MS) / 60000} minutes; the default stays 120 s; --no-timeouts skips this)`); }
  }
  if (opts.style) {
    if (s.outputStyle === FREEHAND_STYLE) info.push(`outputStyle already "${FREEHAND_STYLE}"`);
    else { const was = s.outputStyle; s.outputStyle = FREEHAND_STYLE; changed.push(`set outputStyle: "${FREEHAND_STYLE}"${was === undefined ? '' : ` (was ${JSON.stringify(was)})`}; /output-style in a session changes it again`); }
    // Review 2026-12-03: a style is a setting, not a per-model choice. It replaces Claude Code's coding instructions for every session,
    // and the Freehand paper measured that harness helping Sonnet 5.5 by 6.7 points, so the person turning it on is told.
    info.push('the style applies to every session on every model and replaces Claude Code\'s coding instructions; it is written for frontier models (Opus, Fable, Mythos), and a Sonnet or Haiku session under it gets the runtime facts added to its start-up card');
  }
  return { changed, info };
}
/** One line per configured model plus the default: the window in force after the edit, as Claude Code resolves it. */
export function effectiveWindowLines(settings: any, env: Record<string, string | undefined> = process.env): string[] {
  const line = (label: string, model?: string) => { const r = resolveWindow(settings, env, model); return `  ${label}: ${describeWindow(r.window)}${r.source === 'env' ? ' from CLAUDE_CODE_AUTO_COMPACT_WINDOW, which overrides the settings' : ''}`; };
  const models = settings?.modelSettings && typeof settings.modelSettings === 'object' ? Object.keys(settings.modelSettings) : [];
  return [...models.map((m) => line(m, m)), line(models.length ? 'every other model' : 'every model')];
}
export function setup(home: string, opts: SetupOpts = {}): void {
  const print = opts.print ?? ((l: string) => process.stdout.write(l + '\n'));
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const read = () => (existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {});
  // Dry run on a copy first: a second `kb setup` with nothing to change must not write the file or leave another backup.
  let result = applySettings(read(), opts);
  if (result.changed.length) editJson(settingsPath, (s) => { result = applySettings(s, opts); }); // editJson re-reads at write time: Claude Code rewrites settings.json while it runs
  for (const l of result.changed) print(`${l} in ${settingsPath} (backup written)`);
  for (const l of result.info) print(`${l} in ${settingsPath}`);
  const after = read();
  print('compaction window in force:'); for (const l of effectiveWindowLines(after)) print(l);
  if (!opts.pin && Object.values<any>(after.modelSettings ?? {}).some((e) => e?.autoCompactWindow === 'auto')) print('  "auto" is Claude Code\'s own default; `kb doctor` shows what it measures to (compaction-observed), and `kb setup --pin` writes 400000 into every per-model entry');
  const deviceId = defaultDeviceId(opts.device ?? os.hostname());
  paths.saveConfig({ deviceId }); print(`deviceId: ${deviceId} (${paths.configPath()})`);
  const instructions = compactionInstructionsPath(); const claudeMd = path.join(home, '.claude', 'CLAUDE.md');
  if (!opts.style) print(`output style: ${FREEHAND_STYLE} ships with the plugin and is off by default; \`kb setup --style\` or /output-style selects it`);
  if (!opts.appendClaudeMd) { print(`compaction instructions: ${instructions}`); print('  run `kb setup --append-claude-md` to append them to ~/.claude/CLAUDE.md'); return; }
  if (existsSync(claudeMd) && readFileSync(claudeMd, 'utf8').includes(HEADING)) { print(`${claudeMd} already carries the compaction instructions`); return; }
  backupFile(claudeMd); appendFileSync(claudeMd, `\n${HEADING}\n\n${readFileSync(instructions, 'utf8').replace(/\r\n/g, '\n')}`); // a CRLF checkout (Windows, core.autocrlf) must not put CRLF lines into CLAUDE.md
  print(`appended compaction instructions to ${claudeMd} (backup written)`);
}
