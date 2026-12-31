import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { extractOne } from '../packages/standalone/dist/index.js';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../packages/standalone/dist/cli.js', import.meta.url));
const portScript = fileURLToPath(new URL('../../../../scripts/dev-port.mjs', import.meta.url));
const port = existsSync(portScript)
  ? Number(execFileSync(process.execPath, [portScript, '4317'], { encoding: 'utf8' }).trim())
  : 0;
const prose = 'A local research team studied ocean currents over several seasons. The observations explain how warm water travels across the coast and changes the surrounding ecosystem. ';
const html = `<html lang="en"><head><title>Ocean report</title></head><body><nav>REMOVE THIS NAVIGATION</nav><article><h1>Ocean report</h1>${`<p>${prose}</p>`.repeat(8)}<h2>Results</h2><table><thead><tr><th>Location</th><th>Value</th></tr></thead><tbody><tr><td>Coast</td><td>42</td></tr></tbody></table></article><footer>REMOVE THIS FOOTER</footer></body></html>`;

test('reaching the result limit saves one success without a spurious failure', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'contextractor-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  await run(process.execPath, [
    cli, 'extract', `${base}/one`, `${base}/two`, '--crawler-type', 'cheerio',
    '--no-close-cookie-modals', '--storage', dir, '--save', 'txt-dataset',
    '--max-results', '1', '--max-retries', '0', '--initial-concurrency', '2', '--max-concurrency', '2',
  ], { timeout: 60_000 });
  const dataset = join(dir, 'datasets', 'default');
  const files = (await readdir(dataset)).filter((name) => /^\d+\.json$/.test(name));
  assert.equal(files.length, 1);
  const record = JSON.parse(await readFile(join(dataset, files[0]), 'utf8'));
  assert.equal(record.status, 'success');
  assert.match(record.txt.content, /ocean currents/);
});

test('built library and CLI crawl local HTML and return matching Readability/Turndown output', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'contextractor-parity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/article`;
  try {
    const result = await extractOne(url, { crawlerType: 'cheerio', closeCookieModals: false, formats: ['markdown', 'html', 'txt', 'json'] });
    assert.match(result.markdown, /## Results/);
    assert.match(result.markdown, /\| Location/);
    assert.doesNotMatch(result.txt, /REMOVE THIS/);
    const base = join(dir, 'article');
    const { stdout } = await run(process.execPath, [
      cli, 'extract-one', url, '--crawler-type', 'cheerio', '--no-close-cookie-modals',
      '--save', 'markdown-stdout', '--save', 'txt-file', '--save', 'html-file',
      '--save', 'json-file', '--output', base,
    ], { timeout: 60_000 });
    for (const format of ['txt', 'html', 'json']) {
      assert.equal(await readFile(`${base}.${format}`, 'utf8'), result[format]);
    }
    assert.equal(stdout.trim(), result.markdown.trim());
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
