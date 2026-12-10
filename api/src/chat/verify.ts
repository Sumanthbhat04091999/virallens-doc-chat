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

/** Letters and digits only: ignores case, spacing, punctuation, table pipes and PDF hyphenation. */
const squash = (text: string) => normalizeForMatch(text).replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * True if `quote` really comes from `passage`. The comparison ignores formatting but not words:
 * every letter and digit must match, so "three days" never verifies against "two days".
 * "..." may skip text between fragments, as long as each fragment is substantial and in order.
 */
export function quoteIsSupported(quote: string, passage: string): boolean {
  const fragments = quote
    .split(/\[\s*(?:\.\.\.|…)\s*\]|\.\.\.|…/)
    .map(squash)
    .filter(Boolean);
  const total = fragments.reduce((sum, fragment) => sum + fragment.length, 0);
  if (total < 5 || (fragments.length > 1 && fragments.some((fragment) => fragment.length < 6))) return false;

  const haystack = squash(passage);
  let from = 0;
  for (const fragment of fragments) {
    const at = haystack.indexOf(fragment, from);
    if (at < 0) return false;
    from = at + fragment.length;
  }
  return true;
}

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const numbersIn = (text: string) => new Set((text.match(NUMBER) ?? []).map((n) => n.replace(/,/g, '')));

/**
 * Numbers in the answer that appear in none of the cited passages (often calculated, sometimes
 * wrong). The user is told to check them; citation markers are ignored.
 */
export function unsupportedNumbers(answer: string, citedPassages: string[]): string[] {
  const known = new Set(citedPassages.flatMap((passage) => [...numbersIn(passage)]));
  const inAnswer = numbersIn(answer.replace(/\[\s*S?\d+(?:\s*[,;]\s*S?\d+)*\s*\]/gi, ' '));
  return [...inAnswer].filter((n) => !known.has(n));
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
  /** Numbers in the answer that are not in any cited passage. */
  uncheckedNumbers: string[];
}

// "[S1]", "[S1, S3]"; the S is required so bracketed text like "[2023]" is left alone.
const MARKER_GROUP = /\[\s*S\d+(?:\s*[,;]\s*S?\d+)*\s*\]/gi;
const sourceIndex = (id: string) => {
  const match = /^\s*\[?\s*S?(\d+)\s*\]?\s*$/i.exec(id);
  return match ? Number(match[1]) - 1 : -1;
};

export function verifyAnswer(model: ModelAnswer, passages: { content: string }[]): VerifiedAnswer {
  const notFound = (dropped: number): VerifiedAnswer => ({
    status: 'not_found',
    answer: '',
    citations: [],
    dropped,
    uncheckedNumbers: [],
  });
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
    uncheckedNumbers: unsupportedNumbers(
      model.answer,
      citations.map((citation) => passages[citation.passageIndex]!.content),
    ),
  };
}
