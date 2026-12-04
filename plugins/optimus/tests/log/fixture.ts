// Fixture transcripts in the shapes measured on disk on 2026-12-03 (wf1/research-transcripts.md). No source module is imported here:
// each test file sets OPTIMUS_HOME and OPTIMUS_CLAUDE_PROJECTS first (through `sandbox()`), then imports the source dynamically.
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type Sandbox = { home: string; root: string; work: string; projectDir: string };
/** A state dir, a Claude projects root and a registered project folder (`.kb.json`), each in its own temp directory. */
export function sandbox(): Sandbox {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'pm-log-')));
  const home = path.join(base, 'optimus'), root = path.join(base, 'claude projects'), work = path.join(base, 'work', 'alpha'); // a space, as in a real home
  for (const d of [home, root, work]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(work, '.kb.json'), JSON.stringify({ project_id: 'alpha', domain: 'tooling' }));
  process.env.OPTIMUS_HOME = home; process.env.OPTIMUS_CLAUDE_PROJECTS = root;
  return { home, root, work, projectDir: munge(work) };
}
export const munge = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');
let seq = 0, clock = Date.parse('2026-11-20T10:00:00.000Z');
export const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
export const tick = (ms = 1000) => new Date((clock += ms)).toISOString();
export const setClock = (iso: string) => { clock = Date.parse(iso); };

type Base = { sessionId: string; cwd: string; agentId?: string };
const common = (b: Base) => ({ uuid: uid(), parentUuid: null, timestamp: tick(), sessionId: b.sessionId, cwd: b.cwd, version: '2.1.336', isSidechain: !!b.agentId, ...(b.agentId ? { agentId: b.agentId } : {}) });
export const user = (b: Base, text: string, extra: object = {}) => ({ type: 'user', message: { role: 'user', content: text }, ...common(b), ...extra });
export const assistant = (b: Base, text: string) => ({ type: 'assistant', message: { id: 'msg_' + seq, role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text }], usage: { input_tokens: 2 } }, ...common(b) });
export const thinking = (b: Base, text: string) => ({ type: 'assistant', message: { id: 'msg_' + seq, role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'thinking', thinking: text, signature: 'SIGNATURE_BYTES_NEVER_INDEXED' }] }, ...common(b) });
export const toolUse = (b: Base, name: string, input: unknown, id = 'toolu_' + (seq + 1)) => ({ type: 'assistant', message: { id: 'msg_' + seq, role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'tool_use', id, name, input }] }, ...common(b) });
export const toolResult = (b: Base, toolUseId: string, content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] }, toolUseResult: { stdout: 'TOOLUSERESULT_DUPLICATE_NEVER_INDEXED' }, ...common(b), ...extra });
export const boundary = (b: Base, meta = { trigger: 'auto', preTokens: 301000, postTokens: 24000, durationMs: 9000 }) => ({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: meta, ...common(b) });
export const summary = (b: Base, text: string) => user(b, text, { isCompactSummary: true, isVisibleInTranscriptOnly: true });
export const title = (sessionId: string, aiTitle: string) => ({ type: 'ai-title', aiTitle, sessionId });
/** Side records carry no uuid and are never events. */
export const sideRecords = (sessionId: string) => [{ type: 'last-prompt', leafUuid: 'x', sessionId }, { type: 'queue-operation', operation: 'enqueue', content: 'QUEUED_PROMPT_NEVER_INDEXED', timestamp: tick(), sessionId }, { type: 'api-request-blob', hash: 'h', message: { role: 'user', content: 'API_REQUEST_BLOB_NEVER_INDEXED' } }];

export const lines = (entries: object[]) => entries.map((e) => JSON.stringify(e) + '\n').join('');
export function mainFile(s: Sandbox, sessionId: string, projectDir = s.projectDir) { mkdirSync(path.join(s.root, projectDir), { recursive: true }); return path.join(s.root, projectDir, `${sessionId}.jsonl`); }
export function subagentFile(s: Sandbox, sessionId: string, agentId: string, projectDir = s.projectDir) { const d = path.join(s.root, projectDir, sessionId, 'subagents'); mkdirSync(d, { recursive: true }); return path.join(d, `agent-${agentId}.jsonl`); }
export function workflowFile(s: Sandbox, sessionId: string, run: string, agentId: string, projectDir = s.projectDir) { const d = path.join(s.root, projectDir, sessionId, 'subagents', 'workflows', `wf_${run}`); mkdirSync(d, { recursive: true }); return path.join(d, `agent-${agentId}.jsonl`); }
export const write = (file: string, entries: object[]) => writeFileSync(file, lines(entries));
export const append = (file: string, entries: object[]) => appendFileSync(file, lines(entries));
/** Collects what a CLI run printed. */
export function io(cwd: string) { const o = { out: '', err: '', cwd, io: { out: (s: string) => { o.out += s; }, err: (s: string) => { o.err += s; }, cwd } }; return o; }
