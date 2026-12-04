import { createHash } from 'node:crypto';
import { existsSync, readFileSync, appendFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { paths } from '../lib/paths.js';
import { writeFileAtomic } from '../lib/atomic.js';
import { redactSensitive } from '../lib/redaction.js';
import { indexedBlobIds } from '../log/db.js';
export type BlobMeta = { id: string; tool: string; chars: number; lines: number; head: string; sessionId: string; createdAt: string; command?: string };
export function storeBlob(text: string, meta: { tool: string; sessionId: string; command?: string }) {
  const id = createHash('sha256').update(text, 'utf8').digest('hex'); const file = path.join(paths.blobsDir(), id); const created = !existsSync(file);
  const lines = text.split('\n').length;
  if (created) { writeFileAtomic(file, text); const m: BlobMeta = { id, tool: meta.tool, chars: text.length, lines, head: text.slice(0, 96).replace(/\s+/g, ' '), sessionId: meta.sessionId, createdAt: new Date().toISOString(), command: meta.command === undefined ? undefined : redactSensitive(meta.command).text.slice(0, 120) }; appendFileSync(path.join(paths.blobsDir(), 'index.jsonl'), JSON.stringify(m) + '\n', 'utf8'); }
  return { id, id16: id.slice(0, 16), created, chars: text.length, lines };
}
export function resolveBlobId(idOrPrefix: string): string | null {
  if (!/^[0-9a-f]{8,64}$/.test(idOrPrefix)) return null; // ids are hex only: blocks path traversal out of the blobs dir
  if (idOrPrefix.length === 64) return existsSync(path.join(paths.blobsDir(), idOrPrefix)) ? idOrPrefix : null;
  const hits = readdirSync(paths.blobsDir()).filter((f) => f.length === 64 && f.startsWith(idOrPrefix));
  if (hits.length > 1) throw new Error(`ambiguous blob prefix ${idOrPrefix} (${hits.length} matches); pass more hex characters`);
  return hits[0] ?? null;
}
/** One page of a text: `limit` clamped to 1..32768 chars (DESIGN §3.3), `next` null on the last page. */
export function pageOf(id: string, text: string, offset = 0, limit = 8192) {
  const lim = Math.max(1, Math.min(limit, 32768)); const start = Math.max(0, Math.min(offset, text.length));
  return { id, total: text.length, offset: start, text: text.slice(start, start + lim), next: start + lim < text.length ? start + lim : null };
}
export function readBlob(idOrPrefix: string, offset = 0, limit = 8192) {
  const id = resolveBlobId(idOrPrefix); if (!id) throw new Error(`unknown blob ${idOrPrefix} (looked in ${paths.blobsDir()})`);
  return pageOf(id, readFileSync(path.join(paths.blobsDir(), id), 'utf8'), offset, limit);
}
/** v1.8: blobs/ is a spool, the event log is the store. A blob is deleted only when it is older than `minAgeHours` (24: the session that
 *  made it may still page it with recall, and the indexer may not have run yet) AND either the log holds its full text (`indexed`: by
 *  default asked of log.sqlite, rows with src='blob' only) or it is older than `maxAgeDays` (30: nothing indexed it, e.g. a snapshot or
 *  the output of a session whose transcript was never seen). Before, every blob went at 14 days whether or not anything else held its
 *  text, and about 70% of the placeholders in transcripts pointed at nothing (7,091 ids named, 2,120 blobs left, 2026-12-03).
 *  The byte cap stays as the last resort, oldest first, whatever the age. */
export function gcBlobs(maxAgeDays = 30, maxBytes = 500 * 1024 * 1024, opts: { minAgeHours?: number; indexed?: (id16s: string[]) => Set<string> } = {}): { removed: number } {
  const dir = paths.blobsDir(); const now = Date.now(); const gone = new Set<string>(); const minAge = (opts.minAgeHours ?? 24) * 36e5;
  const files = readdirSync(dir).filter((f) => f.length === 64).map((f) => ({ f, st: statSync(path.join(dir, f)) }));
  const young = (st: { mtimeMs: number }) => now - st.mtimeMs <= minAge, expired = (st: { mtimeMs: number }) => now - st.mtimeMs > maxAgeDays * 864e5;
  // Only the blobs whose fate depends on the answer are asked about; a log that is missing or unreadable answers "none", so nothing goes early.
  const inLog = (opts.indexed ?? indexedBlobIds)(files.filter(({ st }) => !young(st) && !expired(st)).map(({ f }) => f.slice(0, 16)));
  const kept = files.filter(({ f, st }) => { if (young(st) || !(expired(st) || inLog.has(f.slice(0, 16)))) return true; unlinkSync(path.join(dir, f)); gone.add(f); return false; });
  let total = kept.reduce((n, x) => n + x.st.size, 0);
  for (const { f, st } of kept.sort((a, b) => a.st.mtimeMs - b.st.mtimeMs)) { if (total <= maxBytes) break; unlinkSync(path.join(dir, f)); total -= st.size; gone.add(f); }
  // ponytail: read-filter-rewrite can drop a line another session appends mid-GC; the blob survives, only its index line is lost.
  const index = path.join(dir, 'index.jsonl');
  if (gone.size && existsSync(index)) writeFileAtomic(index, readFileSync(index, 'utf8').split('\n').filter((l) => l && !gone.has(/"id":"([0-9a-f]{64})"/.exec(l)?.[1] ?? '')).map((l) => l + '\n').join(''));
  return { removed: gone.size };
}
