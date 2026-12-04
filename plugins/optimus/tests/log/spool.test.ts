import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { sandbox, toolUse, toolResult, mainFile, write } from './fixture.js';
const sb = sandbox();
const { runIndex } = await import('../../src/log/indexer.js');
const { indexedBlobIds, blobTextFromLog } = await import('../../src/log/db.js');
const { recallText } = await import('../../src/log/recall.js');
const { storeBlob, gcBlobs, readBlob } = await import('../../src/offload/blobs.js');
const { buildPlaceholder } = await import('../../src/offload/placeholder.js');

const S = '99999999-0000-4000-8000-000000000009', b = { sessionId: S, cwd: sb.work }, dir = path.join(sb.home, 'blobs');
const body = (name: string) => Array.from({ length: 200 }, (_, i) => `${name} line ${i} of the offloaded output`).join('\n');
const placeholder = (text: string, id16: string) => buildPlaceholder({ text, chars: text.length, lines: 200, id16, seen: false, headLines: 30, tailLines: 15 });
const age = (id: string, hours: number) => { const t = Date.now() / 1000 - hours * 3600; utimesSync(path.join(dir, id), t, t); };
const has = (id: string) => existsSync(path.join(dir, id));

test('blobs are a spool: a blob goes only when it is over 24 hours old and the log holds its text, or it is over 30 days old', () => {
  const indexedOld = storeBlob(body('indexed-old'), { tool: 'Bash', sessionId: S }), indexedYoung = storeBlob(body('indexed-young'), { tool: 'Bash', sessionId: S });
  const loose = storeBlob(body('unindexed'), { tool: 'Bash', sessionId: S }), ancient = storeBlob(body('unindexed-ancient'), { tool: 'Bash', sessionId: S });
  // "dead": the transcript was indexed while this blob's file did not exist, so the log holds only the placeholder.
  const lateText = body('arrived-late'), lateId = createHash('sha256').update(lateText, 'utf8').digest('hex');
  write(mainFile(sb, S), [toolUse(b, 'Bash', { command: 'make' }, 'toolu_s'), toolResult(b, 'toolu_s', placeholder(body('indexed-old'), indexedOld.id16)), toolResult(b, 'toolu_s', placeholder(body('indexed-young'), indexedYoung.id16)), toolResult(b, 'toolu_s', placeholder(lateText, lateId.slice(0, 16)))]);
  assert.equal(runIndex({ all: true }).events, 4);
  writeFileSync(path.join(dir, lateId), lateText);
  assert.deepEqual([...indexedBlobIds([indexedOld.id16, indexedYoung.id16, loose.id16, lateId.slice(0, 16)])].sort(), [indexedOld.id16, indexedYoung.id16].sort());
  age(indexedOld.id, 48); age(indexedYoung.id, 1); age(loose.id, 48); age(ancient.id, 31 * 24); age(lateId, 48);

  assert.deepEqual(gcBlobs(), { removed: 2 });
  assert.equal(has(indexedOld.id), false, 'indexed and older than a day: the log is the copy now');
  assert.equal(has(indexedYoung.id), true, 'indexed but an hour old: the session that made it may still page it');
  assert.equal(has(loose.id), true, 'two days old and not in the log: this file is the only copy');
  assert.equal(has(ancient.id), false, 'thirty-one days old: the age limit applies whatever the log holds');
  assert.equal(has(lateId), true, 'a dead row carries the id but not the text, so it does not release the blob');
  const index = readFileSync(path.join(dir, 'index.jsonl'), 'utf8'); assert.ok(!index.includes(indexedOld.id) && index.includes(loose.id));

  // recall: the blob file while it exists, the log after that.
  assert.equal(recallText(loose.id16, 0, 50).source, 'blob');
  assert.throws(() => readBlob(indexedOld.id16), /unknown blob/);
  const p = recallText(indexedOld.id16, 10, 40); assert.equal(p.source, 'log'); assert.equal(p.text, body('indexed-old').slice(10, 50)); assert.equal(p.total, body('indexed-old').length); assert.equal(p.next, 50); assert.equal(p.id, indexedOld.id16);
  assert.equal(recallText(indexedOld.id, 0, 32768).text, body('indexed-old'), 'the full 64-hex id and a full page');
  assert.equal(recallText(indexedOld.id16.slice(0, 10)).text, body('indexed-old').slice(0, 8192), 'a short prefix resolves through the log too');
  assert.equal(blobTextFromLog('../../etc/passwd'), null);
  assert.throws(() => recallText('deadbeefdeadbeef'), /unknown id deadbeefdeadbeef: no blob in .*log search <words>/);
  assert.throws(() => recallText(ancient.id16), /log search/, 'unindexed and expired: gone, and the error says how to look for the text');

  // The byte cap is still the last resort, oldest first, whatever the age or the log.
  assert.deepEqual(gcBlobs(30, body('indexed-young').length + 10), { removed: 2 }); assert.equal(has(indexedYoung.id), true, 'the newest survives the cap');
  // Without a readable log nothing is released early.
  const kept = storeBlob(body('no-log'), { tool: 'Bash', sessionId: S }); age(kept.id, 48);
  assert.deepEqual(gcBlobs(30, undefined, { indexed: () => new Set() }), { removed: 0 });
  assert.deepEqual(gcBlobs(30, undefined, { indexed: () => new Set([kept.id16]) }), { removed: 1 });
});

test('an output with a NUL character survives the spool: indexed whole, the blob released, recall answers from the log with the full total', () => {
  const S2 = '99999999-0000-4000-8000-00000000000a', text = Array.from({ length: 1500 }, (_, i) => `src/dir${i % 9}/file${i}.ts`).join('\u0000') + '\nend of the listing\n' + body('nul-tail');
  const blob = storeBlob(text, { tool: 'Bash', sessionId: S2 }), res = toolResult({ sessionId: S2, cwd: sb.work }, 'toolu_z', placeholder(text, blob.id16));
  write(mainFile(sb, S2), [res]); runIndex({ all: true });
  assert.equal(recallText(blob.id16, 0, 50).source, 'blob'); assert.equal(recallText(blob.id16, 0, 50).total, text.length);
  assert.deepEqual([...indexedBlobIds([blob.id16])], [blob.id16]);
  age(blob.id, 48); gcBlobs(); assert.equal(has(blob.id), false);
  const p = recallText(blob.id16, 0, 32768); assert.equal(p.source, 'log'); assert.equal(p.total, text.length, 'not cut at the first NUL');
  assert.equal(p.text, text.slice(0, 32768), 'the log stores U+2400 for a NUL; the blob id (a sha256) confirms the text with the NULs put back');
  assert.equal(blobTextFromLog(blob.id16)!.text, text);
  assert.equal(recallText(blob.id16, text.length - 20, 100).text, text.slice(-20));
});

test('recall from the log returns the blob text, not a row that also carries a harness suffix', () => {
  const S3 = '99999999-0000-4000-8000-00000000000b', text = body('suffixed'), blob = storeBlob(text, { tool: 'Bash', sessionId: S3 });
  write(mainFile(sb, S3), [toolResult({ sessionId: S3, cwd: sb.work }, 'toolu_y', placeholder(text, blob.id16) + '\nShell cwd was reset to C:\\x')]); runIndex({ all: true });
  assert.deepEqual([...indexedBlobIds([blob.id16])], [blob.id16], 'the row counts as holding the blob');
  age(blob.id, 48); gcBlobs(); assert.equal(has(blob.id), false);
  const p = recallText(blob.id16, 0, 32768); assert.equal(p.source, 'log'); assert.equal(p.total, text.length); assert.equal(p.text, text);
});
