import { paths } from '../lib/paths.js';
import { pageOf, readBlob } from '../offload/blobs.js';
import { blobTextFromLog } from './db.js';
/** `recall(id)` (DESIGN §3.3): the blob file first; when it is gone (blobs/ is a spool since v1.8), the copy the event log stored when it
 *  indexed the transcript that named the id. `source` says which one answered. An id found in neither is an error that names the way to
 *  find text by content, because a session holding a dead id usually remembers some of the words. */
export function recallText(id: string, offset = 0, limit = 8192): { id: string; total: number; offset: number; text: string; next: number | null; source: 'blob' | 'log' } {
  try { return { ...readBlob(id, offset, limit), source: 'blob' }; }
  catch (e) {
    if (!/^unknown blob/.test((e as Error).message)) throw e; // an ambiguous prefix is its own answer
    const hit = blobTextFromLog(id);
    if (hit) return { ...pageOf(hit.id16, hit.text, offset, limit), source: 'log' };
    throw new Error(`unknown id ${id}: no blob in ${paths.display(paths.blobsDir())} and no event in the log carries it. \`${paths.kbCli()} log search <words>\` finds stored text by its content; \`log read e<id>\` opens a hit.`);
  }
}
