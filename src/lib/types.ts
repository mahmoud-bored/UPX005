/**
 * Deliberately loose. We treat the Mistral OCR response as "raw JSON we
 * pass through, plus block_id" rather than a fully-modeled type - see the
 * comment in mistralOcr.ts for why. `type` and `content` are the only two
 * per-block fields our own code actually reads; everything else
 * (topLeftX/Y, bottomRightX/Y, imageId, tableId, confidenceScores, ...)
 * rides along untouched through the index signature.
 */
export interface OcrBlock {
  type: string;
  content: string;
  [key: string]: unknown;
}

export interface OcrPage {
  index: number;
  blocks?: OcrBlock[] | null;
  [key: string]: unknown;
}

export interface OcrResponse {
  pages: OcrPage[];
  [key: string]: unknown;
}

/** An OcrBlock with our own `block_id` key appended - nothing else touched. */
export interface AugmentedOcrBlock extends OcrBlock {
  block_id: string;
}

export interface AugmentedOcrPage extends Omit<OcrPage, "blocks"> {
  blocks: AugmentedOcrBlock[];
}

export interface AugmentedOcrResponse extends Omit<OcrResponse, "pages"> {
  pages: AugmentedOcrPage[];
}
