import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from './log.js';
/** dist/kb.js next to the bundled dist/hook.js, or ../../dist/kb.js when running from src/lib under tsx. */
function kbJs(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [path.join(here, 'kb.js'), path.join(here, '..', '..', 'dist', 'kb.js')].find(existsSync);
}
/** DESIGN §3.12: hooks never write log.sqlite; they start `kb log index --quiet <args>` detached and return. The index has one writer,
 *  under a lock in dist/kb.js (src/log/indexer.ts): hooks.log already shows 29 `database is locked` errors on kb.sqlite, which every hook
 *  of every parallel agent may write. `args` are the arguments after `log index`: `['--here']`, `['--file', transcriptPath]`, `['--all']`,
 *  optionally `'--budget-ms', '<n>'`. A run that finds the lock held exits at once (the holder is doing the same work). The child is
 *  given the hook's cwd, which is what `--here` reads. */
export function spawnLogIndex(args: string[] = ['--here']): void {
  const kb = kbJs(); if (!kb) { log('warn', 'log index not spawned: dist/kb.js not found'); return; }
  spawn(process.execPath, [kb, 'log', 'index', '--quiet', ...args], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', (e) => log('error', 'log index spawn failed', String(e))).unref();
}
