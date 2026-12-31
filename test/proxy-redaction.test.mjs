import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../packages/standalone/dist/cli.js', import.meta.url));

for (const [proxy, diagnostic] of [
  ['http://private-user:private-password@', /--proxy: malformed URL/],
  ['ftp://private-user:private-password@localhost:21', /--proxy: unsupported scheme/],
]) {
  test(`CLI ${diagnostic.source} omits the proxy value`, () => {
    const storage = mkdtempSync(join(tmpdir(), 'contextractor-proxy-'));
    try {
      const result = spawnSync(process.execPath, [
        cli, 'extract', 'http://127.0.0.1', '--proxy', proxy, '--storage', storage,
      ], { encoding: 'utf8', timeout: 30_000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, diagnostic);
      assert.equal(result.stdout.includes(proxy) || result.stderr.includes(proxy), false);
      for (const credential of ['private-user', 'private-password']) {
        assert.equal(result.stdout.includes(credential) || result.stderr.includes(credential), false);
      }
    } finally {
      rmSync(storage, { recursive: true, force: true });
    }
  });
}
