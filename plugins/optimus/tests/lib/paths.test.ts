import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
test('stateDir honours OPTIMUS_HOME; sessionDir is per agent; bankDir honours OPTIMUS_BANK', async () => {
  process.env.OPTIMUS_HOME = mkdtempSync(path.join(tmpdir(), 'pm-')); process.env.OPTIMUS_BANK = '/tmp/some-bank';
  const { paths } = await import('../../src/lib/paths.js');
  assert.equal(paths.stateDir(), process.env.OPTIMUS_HOME);
  assert.ok(paths.sessionDir('abc').endsWith(path.join('sessions', 'abc', 'main')));
  assert.ok(paths.sessionDir('abc', 'a1').endsWith(path.join('sessions', 'abc', 'a1')));
  assert.equal(paths.bankDir(), path.normalize('/tmp/some-bank'));
  const d = mkdtempSync(path.join(tmpdir(), 'proj-')); assert.match(paths.projectKey(d), /^[0-9a-f]{16}$/);
  writeFileSync(path.join(d, '.kb.json'), JSON.stringify({ project_id: 'es-meanrev', domain: 'trading' })); assert.equal(paths.projectKey(path.join(d, 'sub')), 'es-meanrev');
});
test('projectKey ignores a trailing slash; a null config.json reads as {}', async () => {
  const { paths } = await import('../../src/lib/paths.js');
  assert.equal(paths.projectKey('/a/b'), paths.projectKey('/a/b/'));
  writeFileSync(paths.configPath(), 'null'); assert.deepEqual(paths.config(), {});
});

test('kbCli: the command briefs tell a session to run quotes the plugin path and uses forward slashes (Git Bash on Windows strips unquoted backslashes; a home with a space splits an unquoted path)', async () => {
  const { paths } = await import('../../src/lib/paths.js');
  const cmd = paths.kbCli();
  assert.match(cmd, /^node "[^"\\]+\/kb\.js"$/, cmd);
});

test('projectKey is the same for every spelling of a folder (8.3 short name, /var for /private/var, case), and deviceId never reads "unknown"', async () => {
  const { paths, defaultDeviceId } = await import('../../src/lib/paths.js'); const { deviceId } = await import('../../src/kb/db.js');
  const d = mkdtempSync(path.join(tmpdir(), 'canon-'));
  assert.equal(paths.projectKey(d), paths.projectKey(realpathSync.native(d)));
  writeFileSync(paths.configPath(), '{}'); delete process.env.OPTIMUS_DEVICE;
  assert.equal(deviceId(), defaultDeviceId()); assert.notEqual(deviceId(), 'unknown');
});

test('owner-only state: ~/.optimus and what is under it are 0700, log.sqlite is 0600 (POSIX; Windows has ACLs, not modes)', { skip: process.platform === 'win32' }, async () => {
  const { chmodSync, mkdirSync, statSync } = await import('node:fs');
  const { paths, STATE_DIR_MODE } = await import('../../src/lib/paths.js'); const { openLogDb } = await import('../../src/log/db.js');
  const was = process.env.OPTIMUS_HOME, mode = (p: string) => statSync(p).mode & 0o777;
  try {
    const fresh = path.join(mkdtempSync(path.join(tmpdir(), 'pm-mode-')), 'state'); process.env.OPTIMUS_HOME = fresh;
    assert.equal(STATE_DIR_MODE, 0o700); assert.equal(mode(paths.stateDir()), 0o700, 'created owner-only');
    for (const d of [paths.blobsDir(), paths.logsDir(), paths.projectDir('p1'), paths.sessionDir('s1')]) assert.equal(mode(d), 0o700, d);
    openLogDb().close(); assert.equal(mode(paths.logDb()), 0o600);
    const old = path.join(mkdtempSync(path.join(tmpdir(), 'pm-mode-')), 'state'); mkdirSync(old); chmodSync(old, 0o755); process.env.OPTIMUS_HOME = old;
    assert.equal(mode(paths.stateDir()), 0o700, 'a directory an earlier version made is narrowed');
    const { writeFileSync: w } = await import('node:fs'); w(paths.logDb(), ''); chmodSync(paths.logDb(), 0o644); openLogDb().close(); assert.equal(mode(paths.logDb()), 0o600, 'and so is an existing log');
  } finally { process.env.OPTIMUS_HOME = was; }
});
