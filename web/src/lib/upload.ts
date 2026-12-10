import { api, ApiError } from './api';
import { extractDocument, ExtractError } from './extract';

export type UploadPhase = 'reading' | 'indexing' | 'waiting' | 'finishing';

export interface UploadProgress {
  phase: UploadPhase;
  done: number;
  total: number;
  /** Seconds until the next retry while waiting out a rate limit. */
  waitSeconds?: number;
}

export interface UploadResult {
  documentId: string;
  version: number;
  replacedVersion: number | null;
  flaggedChunks: number;
  emptyPages: number;
  pageCount: number;
  locatorKind: 'page' | 'section';
}

/** Keep each request far below Vercel's 4.5 MB body limit and to roughly one embedding call. */
const BATCH_MAX_CHARS = 40_000;
const BATCH_MAX_PAGES = 25;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Upload cancelled', 'AbortError'));
    });
  });

function batches<T extends { text: string }>(pages: T[]): T[][] {
  const result: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  for (const page of pages) {
    if (current.length && (chars + page.text.length > BATCH_MAX_CHARS || current.length >= BATCH_MAX_PAGES)) {
      result.push(current);
      current = [];
      chars = 0;
    }
    current.push(page);
    chars += page.text.length;
  }
  if (current.length) result.push(current);
  return result;
}

/**
 * Retries a call that hit a temporary limit: waits out the free tier's per-minute rate limits
 * (the server says how long) and retries transient errors with backoff. Daily limits and real
 * errors are thrown straight away.
 */
async function withRetry<T>(
  call: () => Promise<T>,
  onWait: (seconds: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof ApiError) || attempt >= 8) throw error;
      const retryable = (error.status === 429 && !error.data.daily) || error.status === 503 || error.status === 0;
      if (!retryable) throw error;
      const seconds = Math.min(error.data.retryAfterSeconds ?? 2 ** (attempt + 1), 90);
      for (let left = seconds; left > 0; left--) {
        onWait(left);
        await sleep(1000, signal);
      }
    }
  }
}

/**
 * Extracts the file's text in the browser, then sends it in page batches to be chunked and embedded.
 * Nothing is live until the last step, which swaps in the new version atomically.
 */
export async function uploadDocument(
  file: File,
  options: {
    replaceDocumentId?: string;
    onProgress: (progress: UploadProgress) => void;
    /** Called once the server has created the (not yet live) version. */
    onStarted?: (started: { documentId: string; versionId: string; version: number }) => void;
    signal?: AbortSignal;
  },
): Promise<UploadResult> {
  const { onProgress, signal } = options;
  onProgress({ phase: 'reading', done: 0, total: 1 });
  const extracted = await extractDocument(file, (done, total) => onProgress({ phase: 'reading', done, total }));
  const pages = extracted.pages.filter((page) => page.text.trim().length > 0);
  if (pages.length === 0) {
    throw new ExtractError(
      'No selectable text was found. This looks like a scanned document; OCR is not supported yet.',
    );
  }
  signal?.throwIfAborted();

  const started = await api.startUpload({
    filename: file.name,
    mimeType: extracted.mimeType,
    sizeBytes: file.size,
    pageCount: extracted.pageCount,
    locatorKind: extracted.locatorKind,
    replaceDocumentId: options.replaceDocumentId,
  });
  options.onStarted?.(started);

  try {
    let done = 0;
    onProgress({ phase: 'indexing', done, total: pages.length });
    for (const batch of batches(pages)) {
      signal?.throwIfAborted();
      await withRetry(
        () => api.addPages(started.versionId, batch),
        (waitSeconds) => onProgress({ phase: 'waiting', done, total: pages.length, waitSeconds }),
        signal,
      );
      done += batch.length;
      onProgress({ phase: 'indexing', done, total: pages.length });
    }
    onProgress({ phase: 'finishing', done, total: pages.length });
    const emptyPages = extracted.pageCount - pages.length;
    const result = await withRetry(() => api.completeUpload(started.versionId, emptyPages), () => undefined, signal);
    return {
      documentId: result.documentId,
      version: result.version,
      replacedVersion: result.replacedVersion,
      flaggedChunks: result.flaggedChunks,
      emptyPages,
      pageCount: extracted.pageCount,
      locatorKind: extracted.locatorKind,
    };
  } catch (error) {
    // Don't leave a half-indexed version behind (the old version, if any, stays live).
    await api.cancelUpload(started.versionId).catch(() => undefined);
    throw error;
  }
}
