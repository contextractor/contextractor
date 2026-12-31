/** Mozilla Readability extraction with DOMPurify cleaning and Turndown conversion. */
import { convert, type Message } from '@contextractor/conversion';
import type { ExtractionConfig } from './extraction-config.js';
import { applyLanguageFilter } from './language.js';
import { extractReadableHtml, MAX_INPUT_BYTES } from './readability.js';

export type { BoilerplateMode, ExtractionConfig, TrafilaturaConfig } from './extraction-config.js';

/** Supported output formats. */
export type OutputFormat = 'txt' | 'markdown' | 'json' | 'html';

const DEFAULT_FORMATS: readonly OutputFormat[] = ['txt', 'markdown', 'json', 'html'];

/** Defaults matching the engine's balanced preset. */
export const DEFAULT_CONFIG: Readonly<ExtractionConfig> = Object.freeze({
  boilerplate: 'balanced',
  includeComments: true,
  includeTables: true,
  includeImages: false,
  includeLinks: true,
  targetLanguage: null,
});

/** Single-format extraction result. */
export interface ExtractionResult {
  content: string;
  format: OutputFormat;
}

/**
 * Page metadata. Core fields: `title`, `author`, `date`, `description`,
 * `sitename`, `language`. Extended: `categories`, `tags`, `license`, `image`,
 * `pageType`, `hostname`, `url`.
 */
export interface Metadata {
  title: string | null;
  author: string | null;
  /** ISO 8601 string. */
  date: string | null;
  description: string | null;
  sitename: string | null;
  language: string | null;
  hostname: string | null;
  url: string | null;
  categories: string[] | null;
  tags: string[] | null;
  license: string | null;
  image: string | null;
  pageType: string | null;
}

const EMPTY_METADATA: Readonly<Metadata> = Object.freeze({
  title: null,
  author: null,
  date: null,
  description: null,
  sitename: null,
  language: null,
  hostname: null,
  url: null,
  categories: null,
  tags: null,
  license: null,
  image: null,
  pageType: null,
});

/** Everything one Readability parse produced, before it is rendered to formats. */
interface CleanedPage {
  html: string;
  metadata: Metadata;
  pageType: string | null;
  confidence: number | null;
  messages: Message[];
  /** `true` when the declared-language filter rejected the whole page. */
  rejected: boolean;
}

/** One Readability extraction rendered into every requested format. */
export interface PageExtraction {
  metadata: Metadata;
  /** Only the formats that produced content. A rejected page yields none. */
  formats: Partial<Record<OutputFormat, string>>;
  pageType: string | null;
  confidence: number | null;
  messages: Message[];
}

/** Async API retained for crawler and library consumers. */
export class ContentExtractor {
  private readonly config: ExtractionConfig;

  constructor(config?: Partial<ExtractionConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...(config ?? {}) };
  }

  /** Read-only view of the resolved config (defaults merged with overrides). */
  getConfig(): Readonly<ExtractionConfig> {
    return this.config;
  }

  /**
   * Clean `html` **once** and render the requested formats, returning them
   * alongside the metadata and the engine's diagnostics. The call every crawler
   * handler should make: it is the only one that pays for a single engine pass.
   */
  async extractPage(
    html: string,
    opts: { url?: string; formats?: readonly OutputFormat[] } = {},
  ): Promise<PageExtraction> {
    const formats = opts.formats ?? DEFAULT_FORMATS;
    const page = await this.cleanPage(html, opts.url);
    const rendered = page.rejected
      ? {}
      : convert({ html: page.html, formats, json: jsonContext(page) });

    const nonEmpty: Partial<Record<OutputFormat, string>> = {};
    for (const format of formats) {
      const content = rendered[format];
      if (content !== undefined && content !== '') nonEmpty[format] = content;
    }
    return {
      metadata: page.metadata,
      formats: nonEmpty,
      pageType: page.pageType,
      confidence: page.confidence,
      messages: page.messages,
    };
  }

  /** Extract a single output format from `html`. `null` when nothing survived. */
  async extract(
    html: string,
    opts: { url?: string; format?: OutputFormat } = {},
  ): Promise<ExtractionResult | null> {
    const format = opts.format ?? 'txt';
    const page = await this.cleanPage(html, opts.url);
    if (page.rejected) return null;
    const content = convert({ html: page.html, formats: [format], json: jsonContext(page) })[
      format
    ];
    return content === undefined ? null : { content, format };
  }

  /** Extract metadata from `html`. Returns an all-`null` `Metadata` on failure. */
  async extractMetadata(html: string, url?: string): Promise<Metadata> {
    const page = await this.cleanPage(html, url);
    return page.metadata;
  }

  /** Clean `html` once and return every requested format keyed by format name. */
  async extractAllFormats(
    html: string,
    opts: { url?: string; formats?: OutputFormat[] } = {},
  ): Promise<Record<OutputFormat, ExtractionResult>> {
    const formats = opts.formats ?? DEFAULT_FORMATS;
    const out = createEmptyResultMap();

    const page = await this.cleanPage(html, opts.url);
    if (page.rejected) return out;

    const converted = convert({ html: page.html, formats, json: jsonContext(page) });
    for (const format of formats) {
      const content = converted[format];
      if (content !== undefined) out[format] = { content, format };
    }
    return out;
  }

  /**
   * The single engine call. Applies the declared-language filter to the raw HTML
   * first, then hands the survivors to Readability.
   */
  private async cleanPage(html: string, url?: string): Promise<CleanedPage> {
    if (typeof html !== 'string') throw new TypeError('HTML must be a string');
    if (Buffer.byteLength(html, 'utf8') > MAX_INPUT_BYTES)
      throw new RangeError('HTML exceeds the 5 MiB input limit');
    const filtered = applyLanguageFilter(html, this.config.targetLanguage);
    if (filtered.rejected) {
      return {
        html: '',
        metadata: { ...EMPTY_METADATA, language: filtered.language, url: url ?? null },
        pageType: null,
        confidence: null,
        messages: [
          {
            type: 'info',
            text: `declared language ${filtered.language ?? 'unknown'} does not match the requested ${this.config.targetLanguage ?? ''}`,
          },
        ],
        rejected: true,
      };
    }

    const result = extractReadableHtml(filtered.html, this.config, url);
    return {
      html: result.html,
      metadata: { ...result.metadata, language: filtered.language ?? result.metadata.language },
      pageType: null,
      confidence: null,
      messages: result.found
        ? []
        : [{ type: 'warning', text: 'Mozilla Readability found no article content' }],
      rejected: !result.found,
    };
  }
}

/** Returns a fresh copy of `DEFAULT_CONFIG`. */
export function getDefaultConfig(): ExtractionConfig {
  return { ...DEFAULT_CONFIG };
}

function jsonContext(page: CleanedPage): {
  metadata: Metadata;
  pageType: string | null;
  confidence: number | null;
  messages: Message[];
} {
  return {
    metadata: page.metadata,
    pageType: page.pageType,
    confidence: page.confidence,
    messages: page.messages,
  };
}

function createEmptyResultMap(): Record<OutputFormat, ExtractionResult> {
  return {
    txt: { content: '', format: 'txt' },
    markdown: { content: '', format: 'markdown' },
    json: { content: '', format: 'json' },
    html: { content: '', format: 'html' },
  };
}

export * from './contentInfo.js';
export { applyLanguageFilter, declaredLanguage, normalizeLanguage } from './language.js';
export * from './metadata.js';
