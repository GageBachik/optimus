import type { HookInput } from '../lib/run-hook.js';
import { gcBlobs } from '../offload/blobs.js';
import { spawnKbSync } from '../lib/kb-sync.js';
import { spawnLogIndex } from '../lib/log-index.js';
import { log } from '../lib/log.js';

// DESIGN §3.1: the async SessionStart hook (every source) spawns `kb sync` detached, then GCs blobs.
export async function sessionSync(_input: HookInput): Promise<undefined> {
  spawnKbSync();
  spawnLogIndex(['--all']); // DESIGN §3.12: catch the event log up with every transcript on the machine (62 ms when nothing changed; the first backfill of 5.5 GB took 165 s, detached)
  log('info', 'blob gc', gcBlobs());
  return undefined;
}
export const handler = sessionSync;
