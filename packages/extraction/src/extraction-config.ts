/** Compatibility modes mapped to Readability extraction thresholds. */
export type BoilerplateMode = 'precision' | 'balanced' | 'recall' | 'keep';

export interface ExtractionConfig {
  boilerplate: BoilerplateMode;
  /** False removes common reader-comment containers before extraction. */
  includeComments: boolean;
  includeTables: boolean;
  includeImages: boolean;
  includeLinks: boolean;
  targetLanguage: string | null;
}

/** @deprecated Use ExtractionConfig. Kept for existing TypeScript consumers. */
export type TrafilaturaConfig = ExtractionConfig;
