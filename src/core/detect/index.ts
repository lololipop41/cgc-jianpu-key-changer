export type { DetectorContext, PageDetector, SpanExtractor } from './types';
export {
  createTokenId,
  extractChineseKeyTokensFromSpans,
  extractTokensFromSpans,
  findChineseKeyAnchors,
} from './lineGrouper';
export type { ChineseKeyAnchor, ExtractTokensOptions } from './lineGrouper';
export { extractPdfPageTokens } from './pdfText';
export {
  TesseractOcrDetector,
  defaultOcrDetector,
  recognizeRegionText,
  terminateOcrWorker,
} from './imageOcr';
export {
  HybridOcrDetector,
  defaultHybridDetector,
  mergeGeminiKeysIntoTokens,
} from './hybridDetector';
export type { GeminiKeyResult, HybridProxyResponse } from './hybridDetector';
export { isImageFile, isPdfFile, loadScoreFile } from './loader';
export type { LoadScoreOptions } from './loader';
export { createSampleJianpuPdf } from './sampleGenerator';
