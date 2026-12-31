import { Readability } from '@mozilla/readability';
import createDOMPurify from 'dompurify';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { ExtractionConfig } from './extraction-config.js';
import type { Metadata } from './index.js';

export const MAX_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_ELEMENTS = 20_000;
const THRESHOLDS = { precision: 1000, balanced: 500, recall: 100 } as const;

function httpUrl(value: string | null | undefined, base?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Parse supplied HTML offline, extract once, then sanitize every derived format's input. */
export function extractReadableHtml(
  html: string,
  config: ExtractionConfig,
  sourceUrl?: string,
): { html: string; metadata: Metadata; found: boolean } {
  const url = httpUrl(sourceUrl);
  // JSDOM neither executes scripts nor loads resources with these defaults.
  const dom = new JSDOM(html, { url: url ?? 'about:blank', virtualConsole: new VirtualConsole() });
  const { document } = dom.window;
  try {
    if (document.getElementsByTagName('*').length > MAX_ELEMENTS) {
      throw new RangeError(`HTML exceeds the ${MAX_ELEMENTS} element limit`);
    }
    const meta = (selector: string): string | null =>
      document.querySelector(selector)?.getAttribute('content')?.trim() || null;
    const extra = {
      image: httpUrl(meta('meta[property="og:image"]'), url ?? undefined),
      pageType: meta('meta[property="og:type"]'),
      date: meta('meta[property="article:published_time"]'),
      author: meta('meta[name="author"]'),
      description: meta('meta[name="description"]'),
      sitename: meta('meta[property="og:site_name"]'),
      title: document.title || null,
      url,
      hostname: url ? new URL(url).hostname : null,
    };
    // A page-controlled <base> must not redirect otherwise-relative output links.
    document.querySelectorAll('base').forEach((node) => {
      node.remove();
    });
    if (!config.includeComments) {
      document
        .querySelectorAll('[itemprop="comment"], .comment, .comments, #comments, [id^="comment-"]')
        .forEach((node) => {
          node.remove();
        });
    }
    const article =
      config.boilerplate === 'keep'
        ? null
        : new Readability(document, {
            charThreshold: THRESHOLDS[config.boilerplate],
            maxElemsToParse: MAX_ELEMENTS,
          }).parse();
    const extracted =
      config.boilerplate === 'keep' ? document.body.innerHTML : (article?.content ?? '');
    const purifier = createDOMPurify(dom.window);
    const sanitized = purifier.sanitize(extracted, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        'style',
        'form',
        'input',
        'button',
        'textarea',
        'select',
        'iframe',
        'object',
        'embed',
      ],
      FORBID_ATTR: ['style', 'srcset'],
      ALLOW_DATA_ATTR: false,
    });
    const output = document.createElement('div');
    output.innerHTML = sanitized;
    for (const element of output.querySelectorAll('[href], [src], [poster]')) {
      for (const attribute of ['href', 'src', 'poster']) {
        const value = element.getAttribute(attribute);
        if (value === null) continue;
        const resolved = httpUrl(value, url ?? undefined);
        if (resolved) element.setAttribute(attribute, resolved);
        else element.removeAttribute(attribute);
      }
    }
    if (!config.includeTables)
      output.querySelectorAll('table').forEach((node) => {
        node.remove();
      });
    if (!config.includeImages)
      output.querySelectorAll('img, picture, figure').forEach((node) => {
        node.remove();
      });
    if (!config.includeLinks)
      output.querySelectorAll('a').forEach((node) => {
        node.replaceWith(...node.childNodes);
      });
    return {
      html: output.innerHTML,
      metadata: {
        ...extra,
        title: article?.title || extra.title,
        author: article?.byline || extra.author,
        description: article?.excerpt || extra.description,
        sitename: article?.siteName || extra.sitename,
        date: article?.publishedTime || extra.date,
        language: article?.lang || null,
        categories: null,
        tags: null,
        license: null,
      },
      found: config.boilerplate === 'keep' || article !== null,
    };
  } finally {
    dom.window.close();
  }
}
