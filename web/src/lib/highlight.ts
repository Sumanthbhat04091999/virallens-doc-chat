const squash = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Finds the quote inside the passage the same way the server verifies it (letters and digits
 * only), and returns the [start, end) range in the original passage so it can be highlighted.
 */
export function findQuote(passage: string, quote: string): [number, number] | null {
  const positions: number[] = [];
  let squashed = '';
  let index = 0;
  for (const char of passage) {
    for (const c of char.normalize('NFKC').toLowerCase()) {
      if (/[\p{L}\p{N}]/u.test(c)) {
        squashed += c;
        positions.push(index);
      }
    }
    index += char.length;
  }

  const fragments = quote
    .split(/\[\s*(?:\.\.\.|…)\s*\]|\.\.\.|…/)
    .map(squash)
    .filter(Boolean);
  if (fragments.length === 0) return null;

  let from = 0;
  let start = -1;
  let end = -1;
  for (const fragment of fragments) {
    const at = squashed.indexOf(fragment, from);
    if (at < 0) return null;
    if (start < 0) start = at;
    end = at + fragment.length;
    from = end;
  }
  const last = positions[end - 1]!;
  return [positions[start]!, last + (passage.codePointAt(last)! > 0xffff ? 2 : 1)];
}
