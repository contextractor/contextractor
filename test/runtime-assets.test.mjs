import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareRuntime } from '../packages/standalone-python/scripts/prepare_runtime.mjs';

const workspace = fileURLToPath(new URL('..', import.meta.url));
let repository = workspace;
try {
  repository = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
} catch {
  // A downloaded source snapshot has no Git metadata; use its own workspace.
}
const temp = path.join(repository, 'temp/runtime-assets-tests');
mkdirSync(temp, { recursive: true });

function fixture(t) {
  const root = mkdtempSync(path.join(temp, 'runtime-'));
  t.after(() => rmSync(root, { recursive: true }));
  return root;
}

function core(root, name = 'node_modules/playwright-core', version = '1.63.0') {
  const directory = path.join(root, name);
  mkdirSync(path.join(directory, 'lib/vite/dashboard/assets'), { recursive: true });
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'playwright-core', version }));
  writeFileSync(path.join(directory, 'lib/vite/dashboard/index.html'), 'dashboard');
  writeFileSync(path.join(directory, 'LICENSE'), 'original legal bytes');
  writeFileSync(path.join(directory, 'cli.js'), 'browser installer');
  return directory;
}

test('preparation removes every dashboard, preserves runtime/legal bytes and is repeatable', (t) => {
  const root = fixture(t);
  const copies = [core(root), core(root, 'node_modules/nested/node_modules/playwright-core')];
  assert.throws(() => prepareRuntime(root, 'check'), /unprepared/);
  assert.deepEqual(prepareRuntime(root), { copies: 2, removed: 2 });
  for (const directory of copies) {
    assert.equal(existsSync(path.join(directory, 'lib/vite/dashboard')), false);
    assert.equal(readFileSync(path.join(directory, 'LICENSE'), 'utf8'), 'original legal bytes');
    assert.equal(readFileSync(path.join(directory, 'cli.js'), 'utf8'), 'browser installer');
  }
  assert.deepEqual(prepareRuntime(root), { copies: 2, removed: 0 });
  prepareRuntime(root, 'check');
});

test('unknown versions or layouts fail before any removal', (t) => {
  const root = fixture(t);
  const first = core(root);
  const second = core(root, 'node_modules/z/node_modules/playwright-core', '1.64.0');
  assert.throws(() => prepareRuntime(root), /Unreviewed/);
  assert.equal(existsSync(path.join(first, 'lib/vite/dashboard')), true);
  writeFileSync(path.join(second, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '1.63.0' }));
  rmSync(path.join(second, 'lib/vite/dashboard/index.html'));
  assert.throws(() => prepareRuntime(root), /layout/);
  assert.equal(existsSync(path.join(first, 'lib/vite/dashboard')), true);
});

test('preparation rejects external Playwright copies and missing runtime', (t) => {
  const root = fixture(t);
  assert.throws(() => prepareRuntime(root), /missing playwright-core/);
  const outside = fixture(t);
  const directory = core(outside);
  mkdirSync(path.join(root, 'node_modules'));
  symlinkSync(directory, path.join(root, 'node_modules/playwright-core'));
  assert.throws(() => prepareRuntime(root), /escapes/);
  assert.equal(existsSync(path.join(directory, 'lib/vite/dashboard')), true);
});
