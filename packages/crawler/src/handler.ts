import {
  ContentExtractor,
  computeContentInfo,
  type OutputFormat,
  projectMetadata,
  type TrafilaturaConfig,
} from '@contextractor/extraction';
import type {
  AdaptivePlaywrightCrawlerContext,
  CheerioCrawlingContext,
  EnqueueLinksOptions,
  LoadedContext,
  PlaywrightCrawlingContext,
  RequestHandler,
} from 'crawlee';
import {
  recoverConsentWallAdaptive,
  recoverConsentWallOnPage,
  stripConsentFromCheerio,
  stripConsentFromPage,
} from './browser/consent.js';
import { autoScroll, type ScrollConfig } from './browser/scroll.js';
import type { ExtractionResult, Sink } from './sinks/types.js';

interface HandlerOpts {
  extractionConfig?: TrafilaturaConfig;
  sink: Sink<ExtractionResult>;
  scroll?: ScrollConfig;
  formats: OutputFormat[];
  maxResults?: number;
  stopCrawler: () => void;
  selector?: string;
  maxCrawlDepth?: number;
  globs?: string[];
  exclude?: string[];
  keepUrlFragment?: boolean;
  onSkippedUrl?: (url: string, reason: string) => void;
  waitForSelector?: string;
  softWaitForSelector?: string;
  waitForDynamicContentSecs?: number;
  /**
   * Remove known consent/CMP containers from the captured DOM before extraction.
   * Gated on cookie handling being enabled (`closeCookieModals` → `'ghostery'`).
   * Applied in place so the single captured `html` — and therefore the
   * `original` output, `rawHtmlHash`, metadata, and extracted formats — is
   * consent-free when on, and the raw page when off (the retest control).
   */
  stripConsent?: boolean;
  deduplication: 'minimal' | 'standard' | 'aggressive';
  seenCanonicals: Set<string>;
  seenContentHashes: Set<string>;
}

function createResultWriter({ maxResults, sink, stopCrawler }: HandlerOpts) {
  let saved = 0;
  let pending = Promise.resolve();
  const full = (): boolean => !!maxResults && saved >= maxResults;

  async function write(result: ExtractionResult): Promise<void> {
    if (!maxResults) return sink(result);

    // Serialize only capped writes. A failed sink leaves its slot available to a retry.
    const current = pending.then(async () => {
      if (full()) return;
      await sink(result);
      saved += 1;
      if (full()) stopCrawler();
    });
    // The caller receives the original rejection, but later writes can still proceed.
    pending = current.catch(() => undefined);
    return current;
  }

  return { full, write };
}

function checkAndRecordCanonical(
  html: string,
  url: string,
  seenCanonicals: Set<string>,
): { skip: boolean; canonical?: string } {
  const canonicalMatch =
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ??
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
  const canonical = canonicalMatch?.[1];
  if (canonical === undefined) return { skip: false };
  if (canonical !== url && seenCanonicals.has(canonical)) {
    return { skip: true, canonical };
  }
  seenCanonicals.add(canonical);
  return { skip: false, canonical };
}

export function createHandler(opts: HandlerOpts): RequestHandler<PlaywrightCrawlingContext> {
  const extractor = new ContentExtractor(opts.extractionConfig);
  const results = createResultWriter(opts);

  return async (context: PlaywrightCrawlingContext): Promise<void> => {
    const { page, request, log } = context;
    const url = request.url;
    let loadedUrl = request.loadedUrl ?? request.url;
    const crawlDepth = typeof request.userData?.depth === 'number' ? request.userData.depth : 0;
    const referrerUrl =
      typeof request.userData?.referrerUrl === 'string' ? request.userData.referrerUrl : null;
    log.info(`Processing ${url}`);

    if (results.full()) return;

    // Accept any content-replacing consent wall (e.g. idnes.cz's server-side
    // redirect to its consent-or-pay page) before scrolling, waiting, or
    // capturing — so the subsequent steps target the recovered article. A wall
    // that cannot be cleared fails the request rather than letting the strip mask
    // it as scraps; Crawlee retries and ultimately surfaces it as a failed URL.
    if (opts.stripConsent) {
      loadedUrl = await recoverConsentWallOnPage(page, url, loadedUrl, log);
    }

    if (opts.scroll) {
      await autoScroll(context, opts.scroll);
    }

    if (opts.waitForDynamicContentSecs && opts.waitForDynamicContentSecs > 0) {
      await page
        .waitForLoadState('networkidle', { timeout: opts.waitForDynamicContentSecs * 1000 })
        .catch(() => {});
    }

    const selectorTimeoutMs = (opts.waitForDynamicContentSecs ?? 30) * 1000;

    if (opts.waitForSelector) {
      await page.waitForSelector(opts.waitForSelector, { timeout: selectorTimeoutMs });
    }
    if (opts.softWaitForSelector) {
      await page
        .waitForSelector(opts.softWaitForSelector, { timeout: selectorTimeoutMs })
        .catch(() => {});
    }

    if (opts.stripConsent) await stripConsentFromPage(page);

    const html = await page.content();

    if (opts.deduplication !== 'minimal') {
      const { skip, canonical } = checkAndRecordCanonical(html, url, opts.seenCanonicals);
      if (skip) {
        log.info(`Skipping ${url} — duplicate of canonical ${canonical}`);
        return;
      }
    }

    const { hash: rawHtmlHash, length: rawHtmlLength } = computeContentInfo(html);
    // One engine pass per page: the extractor cleans the HTML once, then renders
    // every requested format from that single cleaned string.
    const extracted = await extractor.extractPage(html, { url, formats: opts.formats });
    const metadata = projectMetadata(extracted.metadata);
    const formats = extracted.formats;

    if (opts.deduplication === 'aggressive') {
      const extractedText = Object.values(formats).join('\n');
      if (extractedText.length > 0) {
        const { hash: contentHash } = computeContentInfo(extractedText);
        if (opts.seenContentHashes.has(contentHash)) {
          log.info(`Skipping ${url} — duplicate content hash`);
          return;
        }
        opts.seenContentHashes.add(contentHash);
      }
    }

    await results.write({
      url,
      loadedUrl,
      html,
      metadata,
      formats,
      rawHtmlHash,
      rawHtmlLength,
      crawlDepth,
      referrerUrl,
    });
    if (results.full()) return;

    if (opts.selector) {
      await enqueueLinks(context, opts);
    }
  };
}

async function enqueueLinks(context: PlaywrightCrawlingContext, opts: HandlerOpts): Promise<void> {
  const rawDepth = context.request.userData?.depth;
  const currentDepth = typeof rawDepth === 'number' ? rawDepth : 0;
  if (
    opts.maxCrawlDepth !== undefined &&
    opts.maxCrawlDepth !== 0 &&
    currentDepth >= opts.maxCrawlDepth
  ) {
    return;
  }
  const newDepth = currentDepth + 1;
  const referrerUrl = context.request.url;
  const globs = opts.globs?.filter(Boolean) ?? [];
  const exclude = opts.exclude?.filter(Boolean) ?? [];
  await context.enqueueLinks({
    selector: opts.selector,
    ...(globs.length > 0 ? { globs } : {}),
    ...(exclude.length > 0 ? { exclude: exclude } : {}),
    userData: { depth: newDepth, referrerUrl },
    transformRequestFunction: (request) => {
      request.keepUrlFragment = opts.keepUrlFragment ?? false;
      return request;
    },
    ...(opts.onSkippedUrl
      ? { onSkippedRequest: ({ url, reason }) => opts.onSkippedUrl?.(url, reason) }
      : {}),
  });
}

export function createCheerioHandler(opts: HandlerOpts): RequestHandler<CheerioCrawlingContext> {
  const extractor = new ContentExtractor(opts.extractionConfig);
  const results = createResultWriter(opts);

  return async (context: CheerioCrawlingContext): Promise<void> => {
    const { request, log } = context;
    const url = request.url;
    const loadedUrl = request.loadedUrl ?? request.url;
    const crawlDepth = typeof request.userData?.depth === 'number' ? request.userData.depth : 0;
    const referrerUrl =
      typeof request.userData?.referrerUrl === 'string' ? request.userData.referrerUrl : null;
    log.info(`Processing ${url}`);

    if (results.full()) return;

    if (opts.stripConsent) stripConsentFromCheerio(context.$);

    const html = context.$('html').prop('outerHTML') ?? '';

    if (opts.deduplication !== 'minimal') {
      const { skip, canonical } = checkAndRecordCanonical(html, url, opts.seenCanonicals);
      if (skip) {
        log.info(`Skipping ${url} — duplicate of canonical ${canonical}`);
        return;
      }
    }

    const { hash: rawHtmlHash, length: rawHtmlLength } = computeContentInfo(html);
    // One engine pass per page: the extractor cleans the HTML once, then renders
    // every requested format from that single cleaned string.
    const extracted = await extractor.extractPage(html, { url, formats: opts.formats });
    const metadata = projectMetadata(extracted.metadata);
    const formats = extracted.formats;

    if (opts.deduplication === 'aggressive') {
      const extractedText = Object.values(formats).join('\n');
      if (extractedText.length > 0) {
        const { hash: contentHash } = computeContentInfo(extractedText);
        if (opts.seenContentHashes.has(contentHash)) {
          log.info(`Skipping ${url} — duplicate content hash`);
          return;
        }
        opts.seenContentHashes.add(contentHash);
      }
    }

    await results.write({
      url,
      loadedUrl,
      html,
      metadata,
      formats,
      rawHtmlHash,
      rawHtmlLength,
      crawlDepth,
      referrerUrl,
    });
    if (results.full()) return;

    if (opts.selector) {
      await enqueueLinksCheerio(context, opts);
    }
  };
}

export function createAdaptiveHandler(
  opts: HandlerOpts,
): (ctx: LoadedContext<AdaptivePlaywrightCrawlerContext>) => Promise<void> {
  const extractor = new ContentExtractor(opts.extractionConfig);
  const results = createResultWriter(opts);

  return async (context: LoadedContext<AdaptivePlaywrightCrawlerContext>): Promise<void> => {
    const { request, log } = context;
    const url = request.url;
    let loadedUrl = request.loadedUrl ?? request.url;
    const crawlDepth = typeof request.userData?.depth === 'number' ? request.userData.depth : 0;
    const referrerUrl =
      typeof request.userData?.referrerUrl === 'string' ? request.userData.referrerUrl : null;
    log.info(`Processing ${url}`);

    if (results.full()) return;

    let $ = await context.parseWithCheerio();
    // Recover a content-replacing consent wall (escalates an HTTP-only run to a
    // browser render, accepts the wall, re-fetches the article); a no-op when the
    // parsed HTML is already the article. Fails the request on an unclearable wall.
    if (opts.stripConsent) {
      ({ $, loadedUrl } = await recoverConsentWallAdaptive(context, $, url, loadedUrl, log));
    }
    if (opts.stripConsent) stripConsentFromCheerio($);
    const html = $.html() ?? '';

    if (opts.deduplication !== 'minimal') {
      const { skip, canonical } = checkAndRecordCanonical(html, url, opts.seenCanonicals);
      if (skip) {
        log.info(`Skipping ${url} — duplicate of canonical ${canonical}`);
        return;
      }
    }

    const { hash: rawHtmlHash, length: rawHtmlLength } = computeContentInfo(html);
    // One engine pass per page: the extractor cleans the HTML once, then renders
    // every requested format from that single cleaned string.
    const extracted = await extractor.extractPage(html, { url, formats: opts.formats });
    const metadata = projectMetadata(extracted.metadata);
    const formats = extracted.formats;

    if (opts.deduplication === 'aggressive') {
      const extractedText = Object.values(formats).join('\n');
      if (extractedText.length > 0) {
        const { hash: contentHash } = computeContentInfo(extractedText);
        if (opts.seenContentHashes.has(contentHash)) {
          log.info(`Skipping ${url} — duplicate content hash`);
          return;
        }
        opts.seenContentHashes.add(contentHash);
      }
    }

    await results.write({
      url,
      loadedUrl,
      html,
      metadata,
      formats,
      rawHtmlHash,
      rawHtmlLength,
      crawlDepth,
      referrerUrl,
    });
    if (results.full()) return;

    if (opts.selector) {
      await enqueueLinksAdaptive(context, opts);
    }
  };
}

async function enqueueLinksCheerio(
  context: CheerioCrawlingContext,
  opts: HandlerOpts,
): Promise<void> {
  const rawDepth = context.request.userData?.depth;
  const currentDepth = typeof rawDepth === 'number' ? rawDepth : 0;
  if (
    opts.maxCrawlDepth !== undefined &&
    opts.maxCrawlDepth !== 0 &&
    currentDepth >= opts.maxCrawlDepth
  ) {
    return;
  }
  const newDepth = currentDepth + 1;
  const referrerUrl = context.request.url;
  const globs = opts.globs?.filter(Boolean) ?? [];
  const exclude = opts.exclude?.filter(Boolean) ?? [];
  await context.enqueueLinks({
    selector: opts.selector,
    ...(globs.length > 0 ? { globs } : {}),
    ...(exclude.length > 0 ? { exclude: exclude } : {}),
    userData: { depth: newDepth, referrerUrl },
    transformRequestFunction: (request) => {
      request.keepUrlFragment = opts.keepUrlFragment ?? false;
      return request;
    },
    ...(opts.onSkippedUrl
      ? { onSkippedRequest: ({ url, reason }) => opts.onSkippedUrl?.(url, reason) }
      : {}),
  });
}

async function enqueueLinksAdaptive(
  context: LoadedContext<AdaptivePlaywrightCrawlerContext>,
  opts: HandlerOpts,
): Promise<void> {
  const rawDepth = context.request.userData?.depth;
  const currentDepth = typeof rawDepth === 'number' ? rawDepth : 0;
  if (
    opts.maxCrawlDepth !== undefined &&
    opts.maxCrawlDepth !== 0 &&
    currentDepth >= opts.maxCrawlDepth
  ) {
    return;
  }
  const newDepth = currentDepth + 1;
  const referrerUrl = context.request.url;
  const globs = opts.globs?.filter(Boolean) ?? [];
  const exclude = opts.exclude?.filter(Boolean) ?? [];
  const enqueueOpts: EnqueueLinksOptions = {
    selector: opts.selector,
    ...(globs.length > 0 ? { globs } : {}),
    ...(exclude.length > 0 ? { exclude: exclude } : {}),
    userData: { depth: newDepth, referrerUrl },
    transformRequestFunction: (request) => {
      request.keepUrlFragment = opts.keepUrlFragment ?? false;
      return request;
    },
    ...(opts.onSkippedUrl
      ? { onSkippedRequest: ({ url, reason }) => opts.onSkippedUrl?.(url, reason) }
      : {}),
  };
  await context.enqueueLinks(enqueueOpts);
}
