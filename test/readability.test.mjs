import assert from 'node:assert/strict';
import test from 'node:test';
import { ContentExtractor } from '../packages/extraction/dist/index.js';

const paragraph = 'Researchers describe how the observatory measures distant stars. The instrument records visible light over several nights, and the team compares each measurement with earlier observations to identify changes. ';
const article = `<!doctype html><html lang="en"><head><title>Observatory report</title><meta name="author" content="Ada Example"><meta property="article:published_time" content="2026-09-08"></head><body><nav>UNWANTED NAVIGATION <a href="/login">Log in</a></nav><article><h1>Observatory report</h1>${Array.from({ length: 6 }, (_, i) => `<p>${i + 1}. ${paragraph}<a href="/research">Research notes</a></p>`).join('')}<h2>Measurements</h2><table><thead><tr><th>Star</th><th>Value</th></tr></thead><tbody><tr><td>Vega</td><td>42</td></tr></tbody></table><pre><code>const sample = 42;</code></pre><img src="/star.png" alt="A star"><div class="comments"><p>READER COMMENT ${paragraph}</p></div></article><footer>UNWANTED FOOTER</footer></body></html>`;
const url = 'https://observatory.example/reports/one';

test('Readability extracts once for consistent HTML, Markdown, text, and JSON', async () => {
  const result = await new ContentExtractor({ includeImages: true }).extractPage(article, { url });
  assert.match(result.formats.txt, /Researchers describe/);
  assert.doesNotMatch(result.formats.txt, /UNWANTED NAVIGATION|UNWANTED FOOTER/);
  assert.match(result.formats.markdown, /## Measurements/);
  assert.match(result.formats.markdown, /\| Star\s*\| Value/);
  assert.match(result.formats.markdown, /```/);
  assert.match(result.formats.markdown, /https:\/\/observatory.example\/research/);
  assert.match(result.formats.html, /https:\/\/observatory.example\/star.png/);
  const json = JSON.parse(result.formats.json);
  assert.equal(json.html, result.formats.html);
  assert.equal(json.markdown, result.formats.markdown);
  assert.equal(json.text, result.formats.txt);
  assert.equal(result.metadata.title, 'Observatory report');
  assert.equal(result.metadata.author, 'Ada Example');
  assert.equal(result.metadata.language, 'en');
  assert.equal(result.pageType, null);
  assert.equal(result.confidence, null);
});

test('all extraction modes run and keep deliberately retains boilerplate', async () => {
  for (const boilerplate of ['precision', 'balanced', 'recall', 'keep']) {
    const result = await new ContentExtractor({ boilerplate }).extractPage(article, { url });
    assert.match(result.formats.txt, /Researchers describe/);
    if (boilerplate === 'keep') assert.match(result.formats.txt, /UNWANTED NAVIGATION/);
  }
});

test('no article returns no formats and an explicit diagnostic', async () => {
  const result = await new ContentExtractor().extractPage('<html><body></body></html>');
  assert.deepEqual(result.formats, {});
  assert.match(result.messages[0].text, /Readability found no article/);
});

test('content controls remove tables, images, links, and known reader comments', async () => {
  const result = await new ContentExtractor({ boilerplate: 'keep', includeTables: false, includeImages: false, includeLinks: false, includeComments: false }).extractPage(article, { url });
  assert.doesNotMatch(result.formats.html, /<table|<img|<a\b|READER COMMENT/);
  assert.match(result.formats.txt, /Research notes/);
});

test('every derived format uses sanitized HTML, even in keep mode', async () => {
  const hostile = '<base href="https://attacker.example/"><p onclick="attack()">Visible text<script>SECRET_SCRIPT()</script><style>SECRET_STYLE</style><a href="javascript:attack()">Bad link</a><img src="data:image/svg+xml,attack" onerror="attack()"><a href="/safe">Safe link</a><iframe src="https://attacker.example">SECRET_FRAME</iframe><svg onload="attack()"></svg></p>';
  const result = await new ContentExtractor({ boilerplate: 'keep', includeImages: true }).extractPage(hostile, { url });
  for (const content of Object.values(result.formats)) {
    assert.doesNotMatch(content, /SECRET_SCRIPT|SECRET_STYLE|SECRET_FRAME|javascript:|data:image|onclick|onerror|<svg|<iframe|attacker\.example/);
  }
  assert.match(result.formats.html, /https:\/\/observatory.example\/safe/);
});

test('declared language filter rejects a mismatch and removes foreign subtrees', async () => {
  const rejected = await new ContentExtractor({ targetLanguage: 'cs' }).extractPage(article);
  assert.deepEqual(rejected.formats, {});
  const filtered = await new ContentExtractor({ targetLanguage: 'en', boilerplate: 'keep' }).extractPage('<html lang="en"><body><p>English</p><p lang="de">FOREIGN TEXT</p></body></html>');
  assert.match(filtered.formats.txt, /English/);
  assert.doesNotMatch(filtered.formats.txt, /FOREIGN TEXT/);
});

test('oversized input and excessive DOM element counts fail explicitly', async () => {
  const extractor = new ContentExtractor();
  await assert.rejects(extractor.extractPage('x'.repeat(5 * 1024 * 1024 + 1)), /input limit/);
  await assert.rejects(extractor.extractPage('<i></i>'.repeat(20_001)), /element limit/);
});

test('single-format API and all-format API share the same conversion', async () => {
  const extractor = new ContentExtractor();
  const single = await extractor.extract(article, { url, format: 'markdown' });
  const all = await extractor.extractAllFormats(article, { url });
  assert.equal(single.content, all.markdown.content);
  assert.deepEqual((await extractor.extractPage(article, { url, formats: ['txt'] })).formats, { txt: all.txt.content });
});
