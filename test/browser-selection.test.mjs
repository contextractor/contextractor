import assert from 'node:assert/strict';
import test from 'node:test';
import { createContextractorCrawler } from '../packages/crawler/dist/index.js';

for (const [crawlerType, expected] of [
  ['playwright-firefox', 'firefox'],
  ['playwright-chromium', 'chromium'],
  ['playwright-adaptive', 'chromium'],
]) {
  test(`${crawlerType} selects the requested browser engine`, async (t) => {
    const crawler = createContextractorCrawler({ startUrls: [], sink: async () => {}, crawlerType });
    t.after(() => crawler.browserPool.destroy());
    assert.equal(crawler.browserPool.browserPlugins[0].library.name(), expected);
    if (expected === 'firefox') {
      const plugin = crawler.browserPool.browserPlugins[0];
      assert.equal(plugin.launchOptions.executablePath, plugin.library.executablePath());
    }
  });
}
