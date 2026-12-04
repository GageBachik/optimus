import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
// Hook code: nothing here may reach `yaml` (esbuild guard), and nothing imports src/log/* or the setup CLI (written in parallel; the card only names their commands).
import type { Section } from '../lib/budget.js';
import type { ProjectConfig } from './project.js';
import type { Tier } from '../lib/tier.js';
import { paths } from '../lib/paths.js';
import { NOTES_CAP } from '../compaction/restore-brief.js';

/** What the card needs beyond `.kb.json`. `sessionId` names the notes file; kb_brief (MCP) has none, so its card carries no notes line.
 *  `projectKey` defaults to the project id, which is what paths.projectKey(cwd) returns for a folder with a `.kb.json`. `cwd` is where
 *  project-level Claude Code settings are looked for (the Freehand style check). */
export type CardContext = { tier?: Tier; sessionId?: string; projectKey?: string; home?: string; cwd?: string };

const userSettingsDir = (home = os.homedir()) => process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const readJsonFile = (file: string): any => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; } };
/** Claude Code's Bash ceiling in whole minutes when the user's settings `env` raises it above the built-in 600,000 ms, else null.
 *  Read straight from settings.json (installed binary 2.1.336: ceiling = max(BASH_MAX_TIMEOUT_MS or 600000, default), and the settings
 *  `env` block applies to every session). The line is stated only when raised: at the default the model's own tool description is right. */
export function bashTimeoutMinutes(home = os.homedir()): number | null {
  const ms = Number(readJsonFile(path.join(userSettingsDir(home), 'settings.json'))?.env?.BASH_MAX_TIMEOUT_MS);
  return Number.isFinite(ms) && ms > 600000 ? Math.floor(ms / 60000) : null;
}
/** The plugin's output style as Claude Code names it (`kb setup --style` writes this; src/cli/setup.ts FREEHAND_STYLE is the same string). */
const FREEHAND_STYLE = 'optimus:Freehand';
/** Whether the Freehand output style is the selected one: user settings, then the project's `.claude/settings.json` and
 *  `settings.local.json`, the later file winning, as Claude Code layers them. The style is a setting, so it applies to every model, and
 *  it tells the model that a notes file, a meter and log commands exist and that "the session-start card gives the exact command lines
 *  and paths". On the scaffold tier the v1.7 card names none of them (review 2026-12-03), so while the style is selected the scaffold
 *  card is followed by the runtime facts. With the style off the scaffold text is the v1.7 text, byte for byte. */
export function freehandSelected(ctx: Pick<CardContext, 'home' | 'cwd'> = {}): boolean {
  let style: unknown;
  for (const f of [path.join(userSettingsDir(ctx.home), 'settings.json'), ...(ctx.cwd ? [path.join(ctx.cwd, '.claude', 'settings.json'), path.join(ctx.cwd, '.claude', 'settings.local.json')] : [])]) { const s = readJsonFile(f)?.outputStyle; if (s !== undefined) style = s; }
  return style === FREEHAND_STYLE;
}

export const RUNTIME_FACTS_TITLE = 'Runtime facts from the optimus plugin (descriptions, not instructions)';
/** DESIGN §3.14 (v1.8), frontier tier: what exists on this machine and what each thing does, one line each, no imperative. The Freehand
 *  paper measured presets costing frontier models 7.0 points; the v1.7 card's "record it as you go" was one. Order: log, bank, notes,
 *  meter, offload, timeout. `bank: false` is the folder with no `.kb.json`, where kb_write has no project to file under. */
export function runtimeFacts(ctx: CardContext & { bank?: boolean } = {}): string[] {
  const kb = paths.kbCli(), minutes = bashTimeoutMinutes(ctx.home);
  const notes = ctx.sessionId && ctx.projectKey ? paths.display(paths.notesFile(ctx.projectKey, ctx.sessionId)) : '';
  return [
    // Review 2026-12-03, each of these was stated more strongly than the code delivers: the log stores redacted text, not verbatim
    // (indexer.ts redacts every event); the restore brief returns the first NOTES_CAP chars of the notes, not the file; `meter` with no
    // session picked the newest transcript of the folder, which may be another session's; and `#optimus:full` cannot lift Claude Code's
    // own 30,000-char Bash limit, which is applied before any hook sees the output.
    `Log: every session on this machine is searchable as written, secret-shaped values aside (stored as [REDACTED:kind]); subagents and pre-compaction history too: \`${kb} log search "<words>"\`, \`log read <ref>\`, \`log sql "<select>"\`; \`log schema\` lists the tables.`,
    ctx.bank === false ? '' : 'Bank: kb_write stores a finding in the bank, the only copy that syncs to the other machines; kb_find / kb_brief / kb_compare read it.',
    notes ? `Notes: \`${notes}\`: the first ${NOTES_CAP.toLocaleString('en-US')} chars written there return verbatim after a compaction.` : '',
    `Meter: \`meter${ctx.sessionId ? ` --session ${ctx.sessionId}` : ''}\` (same command) prints context size against the compaction point and elapsed time.`,
    'Offload: shell output over 10,000 chars is replaced by its head and tail with a recall id (the full text is in the log too); `#optimus:full` anywhere in a command skips that, and the output arrives as Claude Code delivers it (whole up to its 30,000-char Bash limit; past that, a preview and a file path).',
    minutes ? `A Bash call may set its timeout up to ${minutes} minutes.` : '',
  ].filter(Boolean);
}

/** The project's own line: id (in the section title), domain, target, facets, relies-on. Same on both tiers. */
function projectParts(cfg: ProjectConfig): string {
  const t = cfg.target, facets = Object.entries(cfg.facets ?? {}).map(([k, v]) => `${k}=${v}`);
  return [`Domain ${cfg.domain}`, t?.environment || t?.subject ? `target ${t.environment ?? '?'} × ${t.subject ?? '?'}` : '', facets.length ? `facets ${facets.join(', ')}` : '', cfg.relies_on?.length ? `relies on ${cfg.relies_on.join(', ')}` : ''].filter(Boolean).join('; ');
}

/** DESIGN §3.6 project card (priority 9). Scaffold: the v1.7 card, string for string (v1.6: the main session records its own findings as
 *  it goes, like its agents do). Frontier: the project line, then the runtime facts as a second section of the same priority, so
 *  fitBrief (stable sort, trims from the end) keeps them together and drops them only after everything below priority 9. */
export function projectCard(cfg: ProjectConfig, ctx: CardContext = {}): Section[] {
  const facts = (): Section => ({ title: RUNTIME_FACTS_TITLE, priority: 9, items: runtimeFacts({ ...ctx, projectKey: ctx.projectKey ?? cfg.project_id }) });
  if (ctx.tier === 'scaffold') return [...scaffoldCard(cfg), ...(freehandSelected(ctx) ? [facts()] : [])];
  return [{ title: `Project ${cfg.project_id}`, priority: 9, items: [`${projectParts(cfg)}.`] }, facts()];
}
/** The v1.7 project card. Not to be edited: scaffold-tier sessions get it string for string. */
function scaffoldCard(cfg: ProjectConfig): Section[] {
  return [{ title: `Project ${cfg.project_id}`, priority: 9, items: [`${projectParts(cfg)}. Large tool outputs are offloaded; recall(id) reopens them exactly. kb_brief({ project: "${cfg.project_id}" }) re-reads this brief; kb_find searches the bank. When you measure a number or learn why something failed, record it as you go: kb_write({ kind: "finding", title: "<one claim with the number>", domain: "${cfg.domain}", project: "${cfg.project_id}", tags: ["<2-3 concept words>"], attrs: { state: "observed" }, evidence: [{ kind: "path", ref: "<file>" }] }).`] }];
}
