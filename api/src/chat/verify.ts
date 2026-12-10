import { z } from 'zod';

/**
 * Server-side checks on the model's answer. The model must back each claim with a quote; we
 * confirm every quote really appears in the passage it cites. Citations that don't check out
 * are dropped, and an answer left with no verified citation is replaced by "not found".
 */

const ModelAnswer = z.object({
  status: z.enum(['answered', 'partial', 'not_found']).catch('not_found'),
  answer: z.string().catch(''),
  citations: z
    .array(z.object({ source: z.string(), quote: z.string() }))
    .catch([]),
  missing: z.string().optional().catch(undefined),
});
export type ModelAnswer = z.infer<typeof ModelAnswer>;

export function parseModelAnswer(json: unknown): ModelAnswer | null {
  const result = ModelAnswer.safeParse(json);
  return result.success ? result.data : null;
}

export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/‹/g, '<')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Length of the longest common subsequence of two word lists (order-preserving match). */
function lcsLength(a: string[], b: string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const wordA of a) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 0; j < b.length; j++) {
      current[j + 1] = wordA === b[j] ? previous[j]! + 1 : Math.max(previous[j + 1]!, current[j]!);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** True if `quote` really comes from `passage`: verbatim, or near-verbatim with the words in order. */
export function quoteIsSupported(quote: string, passage: string): boolean {
  const q = normalizeForMatch(quote).replace(/^["'\s.…]+|["'\s.…]+$/g, '');
  const p = normalizeForMatch(passage);
  if (q.length < 4) return false;

  // Verbatim, allowing "..." to skip text between fragments (each fragment must be substantial).
  const fragments = q.split(/\s*(?:\.\.\.|…)\s*/).filter(Boolean);
  if (fragments.length === 1 || fragments.every((fragment) => fragment.length >= 8)) {
    let from = 0;
    const allFound = fragments.every((fragment) => {
      const at = p.indexOf(fragment, from);
      if (at < 0) return false;
      from = at + fragment.length;
      return true;
    });
    if (allFound) return true;
  }

  // Near-verbatim: at least 85% of the quote's words appear in the passage in the same order.
  const quoteWords = words(q);
  if (quoteWords.length < 6) return false;
  return lcsLength(quoteWords, words(p)) / quoteWords.length >= 0.85;
}

export interface VerifiedCitation {
  /** Number shown to the user: [1], [2], ... */
  n: number;
  /** Index into the passages that were given to the model. */
  passageIndex: number;
  quote: string;
}

export interface VerifiedAnswer {
  status: 'answered' | 'partial' | 'not_found';
  answer: string;
  missing?: string;
  citations: VerifiedCitation[];
  /** Citations the model made that did not check out. */
  dropped: number;
}

// "[S1]", "[S1, S3]"; the S is required so bracketed text like "[2023]" is left alone.
const MARKER_GROUP = /\[\s*S\d+(?:\s*[,;]\s*S?\d+)*\s*\]/gi;
const sourceIndex = (id: string) => {
  const match = /^\s*\[?\s*S?(\d+)\s*\]?\s*$/i.exec(id);
  return match ? Number(match[1]) - 1 : -1;
};

export function verifyAnswer(model: ModelAnswer, passages: { content: string }[]): VerifiedAnswer {
  const notFound = (dropped: number): VerifiedAnswer => ({ status: 'not_found', answer: '', citations: [], dropped });
  if (model.status === 'not_found' || !model.answer.trim()) return notFound(0);

  // 1. Keep only citations whose quote is found in the passage they point to (first quote per passage).
  const quoteByPassage = new Map<number, string>();
  let dropped = 0;
  for (const citation of model.citations) {
    const index = sourceIndex(citation.source);
    const passage = passages[index];
    if (passage && quoteIsSupported(citation.quote, passage.content)) {
      if (!quoteByPassage.has(index)) quoteByPassage.set(index, citation.quote.trim());
    } else {
      dropped++;
    }
  }
  if (quoteByPassage.size === 0) return notFound(dropped);

  // 2. Renumber markers in order of appearance; remove markers that point at unverified sources.
  const numbers = new Map<number, number>();
  const answer = model.answer
    .replace(MARKER_GROUP, (group) => {
      const ids = group.match(/\d+/g) ?? [];
      return ids
        .map((id) => Number(id) - 1)
        .filter((index) => quoteByPassage.has(index))
        .map((index) => {
          if (!numbers.has(index)) numbers.set(index, numbers.size + 1);
          return `[${numbers.get(index)}]`;
        })
        .filter((marker, position, all) => all.indexOf(marker) === position)
        .join('');
    })
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  // Verified sources the text never pointed at are still listed, after the others.
  for (const index of quoteByPassage.keys()) {
    if (!numbers.has(index)) numbers.set(index, numbers.size + 1);
  }

  const citations = [...numbers.entries()]
    .map(([passageIndex, n]) => ({ n, passageIndex, quote: quoteByPassage.get(passageIndex)! }))
    .sort((a, b) => a.n - b.n);

  return {
    status: model.status,
    answer,
    missing: model.status === 'partial' ? model.missing?.trim() || undefined : undefined,
    citations,
    dropped,
  };
}
