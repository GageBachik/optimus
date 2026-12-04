import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { recallText } from '../log/recall.js';
import { openDb, type Db } from '../kb/db.js';
import { kbWrite, kbLink, WRITABLE_KINDS } from '../kb/write.js';
import { kbFind } from '../kb/find.js';
import { projectBrief } from '../kb/brief.js';
import { compareConcept, resolveConceptRef } from '../kb/compare.js';
import { loadProjectConfig, type ProjectConfig } from '../kb/project.js';
import { KINDS } from '../kb/ids.js';
import { paths } from '../lib/paths.js';
const server = new McpServer({ name: 'optimus', version: '0.1.0' });
let _db: Db | undefined; const db = () => (_db ??= openDb());
const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ error: String((e as Error).message) }) }], isError: true });
server.registerTool('recall', {
  description: 'Return the exact text of an offloaded tool output or pre-compaction snapshot by id (16-hex prefix or full sha256). Pages of up to 32 KB; default 8 KB; use offset and next_offset to page.',
  inputSchema: { id: z.string().regex(/^[0-9a-f]{8,64}$/), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(32768).optional() },
}, async ({ id, offset, limit }) => {
  // v1.8: the blob file, else the copy in the event log (blobs/ is a spool; `source: "log"` marks a page served from the log).
  try { const p = recallText(id, offset ?? 0, limit ?? 8192); return json({ id: p.id, total_chars: p.total, offset: p.offset, text: p.text, next_offset: p.next, ...(p.source === 'log' ? { source: 'log' } : {}) }); }
  catch (e) { return fail(e); }
});
const Metric = z.object({ name: z.string().min(1), value: z.number(), unit: z.string().optional(), better: z.enum(['higher', 'lower']), baseline: z.number().optional() });
const Evidence = z.object({ kind: z.enum(['commit', 'path', 'transcript', 'url']), ref: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional() });
server.registerTool('kb_write', {
  description: 'Create or update a knowledge-bank note (project, theme, approach, experiment, target, finding; concepts come from tags, evidence notes from the evidence field). tags resolve to concepts (about rels); facets, metrics (with optional baseline), method/objective/trials become attrs; evidence becomes evidence notes with backed_by rels; a finding without evidence is stored as state=unverified; a finding proposes transfers to approaches in other projects. Returns {id, created, concepts, transfers, questions}. Never touches git.',
  inputSchema: {
    kind: z.enum(WRITABLE_KINDS), id: z.string().optional(), title: z.string().min(1), body: z.string().optional(), domain: z.string().optional(), project: z.string().optional(),
    attrs: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
    rels: z.array(z.object({ type: z.string().min(1), dst: z.string().min(1), props: z.record(z.string(), z.unknown()).optional() })).optional(),
    tags: z.array(z.string().min(1)).optional(), facets: z.record(z.string(), z.string()).optional(), metrics: z.array(Metric).optional(),
    method: z.string().optional(), objective: z.string().optional(), trials: z.number().int().min(0).optional(), evidence: z.array(Evidence).optional(),
  },
}, async (rec) => { try { return json(kbWrite(db(), paths.bankDir(), rec)); } catch (e) { return fail(e); } });
server.registerTool('kb_link', {
  description: 'Add one relation between two bank notes (about, relies_on, under, tests, on, at, in, uses, discovered_in, validated_in, supersedes, conflicts_with, backed_by, …; not transfer, which kb_write proposes and `kb transfer` settles). Returns {rel_id}. Never touches git.',
  inputSchema: { src: z.string().min(1), type: z.string().min(1), dst: z.string().min(1), props: z.record(z.string(), z.unknown()).optional() },
}, async (l) => { try { return json(kbLink(db(), paths.bankDir(), l)); } catch (e) { return fail(e); } });
server.registerTool('kb_find', {
  description: 'Plain full-text search over knowledge-bank notes plus filters. Fields: text, kind, project, domain, concept, limit. Each word of text is quoted, so punctuation is safe; words are ANDed (max 40). kind/project/domain filter exactly; concept is a concept id, title or alias and keeps notes `about` it. Newest first; limit default 20, max 100. Returns [{id, kind, title, snippet}].',
  inputSchema: { text: z.string().optional(), kind: z.enum(KINDS).optional(), project: z.string().optional(), domain: z.string().optional(), concept: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
}, async (a) => { try { return json(kbFind(db(), a)); } catch (e) { return fail(e); } });
/** The project's `.kb.json` (the server runs in the session's directory); another project id gets a config from the id and the domain its notes carry. */
function briefConfig(project?: string): ProjectConfig {
  const local = loadProjectConfig(process.cwd());
  if (!project || project === local?.project_id) { if (local) return local; throw new Error(`no .kb.json in ${process.cwd()}; pass project`); }
  const row = db().sql.prepare('SELECT domain FROM note WHERE project=? AND domain IS NOT NULL AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1').get(project) as { domain: string } | undefined;
  return { project_id: project, domain: row?.domain ?? 'unknown' };
}
server.registerTool('kb_brief', {
  description: 'The ranked knowledge-bank brief for a project (DESIGN §4.6): last session here, project card, relevant findings (each line ends with [id] and its evidence), imported memory titles. project defaults to the .kb.json of the working directory; another project id is briefed from its notes alone (no facets, target or relies_on to rank by). limit is the character budget, default 9000. Returns {text, items:[{id, title, project, score, demoted}]}.',
  inputSchema: { project: z.string().min(1).optional(), limit: z.number().int().min(500).max(32768).optional() },
}, async ({ project, limit }) => {
  try { const { text, findings } = projectBrief(db(), briefConfig(project), [], limit); return json({ text, items: findings.map(({ id, title, project, score, demoted }) => ({ id, title, project, score, demoted })) }); }
  catch (e) { return fail(e); }
});
server.registerTool('kb_compare', {
  description: 'Comparison table for a concept (DESIGN §4.9): one row per live finding about it — the facet value of the approach it is about, gate and gate rank, first metric (value, unit, better), target, valid_from, state, project. Sorted by gate rank, then metric value in its better direction (a −4% max drawdown ranks above −1%). concept is a concept id, title or alias. Returns [{findingId, approachValue, gate, gateRank, metric, value, unit, better, target, validFrom, state, project}].',
  inputSchema: { concept: z.string().min(1) },
}, async ({ concept }) => { try { return json(compareConcept(db(), resolveConceptRef(db(), concept))); } catch (e) { return fail(e); } });
process.stdin.on('end', () => process.exit(0));
await server.connect(new StdioServerTransport());
