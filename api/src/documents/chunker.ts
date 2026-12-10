/**
 * Splits extracted page text into passages ("chunks") for retrieval.
 *
 * Conventions from the web extractor: lines are separated by "\n", paragraphs by a blank line,
 * and table rows are pipe rows ("| Plan | Price | Seats |"). Chunks never cross a page boundary,
 * so every passage cites one exact page. A table row is never split, and when a table continues
 * into the next chunk its header row is repeated so the numbers keep their column names.
 */

export interface PageText {
  number: number;
  text: string;
}

export interface ChunkDraft {
  page: number;
  seq: number;
  content: string;
}

export const CHUNK_TARGET_CHARS = 1200;
export const CHUNK_MAX_CHARS = 1800;
const OVERLAP_CHARS = 200;

const TABLE_ROW = /^\|.*\|$/;
const TABLE_SEPARATOR = /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?$/;

type Unit = { kind: 'text'; text: string } | { kind: 'row'; text: string; header: string };

export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F�]/g, '')
    .replace(/[ \t  -​　]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Hard-splits a string longer than `max` at word boundaries. */
function hardSplit(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Splits a long paragraph into sentence groups no longer than the target size. */
function splitParagraph(paragraph: string): string[] {
  if (paragraph.length <= CHUNK_TARGET_CHARS) return [paragraph];
  const sentences = paragraph.split(/(?<=[.!?;:])\s+/);
  const groups: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    for (const piece of sentence.length > CHUNK_MAX_CHARS ? hardSplit(sentence, CHUNK_MAX_CHARS) : [sentence]) {
      if (current && current.length + piece.length + 1 > CHUNK_TARGET_CHARS) {
        groups.push(current);
        current = '';
      }
      current = current ? `${current} ${piece}` : piece;
    }
  }
  if (current) groups.push(current);
  return groups;
}

function toUnits(text: string): Unit[] {
  const units: Unit[] = [];
  const lines = text.split('\n');
  let paragraph: string[] = [];
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    for (const piece of splitParagraph(paragraph.join('\n'))) units.push({ kind: 'text', text: piece });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; ) {
    if (TABLE_ROW.test(lines[i]!)) {
      flushParagraph();
      const rows: string[] = [];
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
        if (!TABLE_SEPARATOR.test(lines[i]!)) rows.push(lines[i]!);
        i++;
      }
      const [header, ...body] = rows;
      if (!header) continue;
      if (body.length === 0) {
        units.push({ kind: 'text', text: header });
        continue;
      }
      units.push({ kind: 'row', text: header, header }); // the header opens the table
      for (const row of body) {
        for (const piece of row.length > CHUNK_MAX_CHARS ? hardSplit(row, CHUNK_MAX_CHARS) : [row]) {
          units.push({ kind: 'row', text: piece, header });
        }
      }
      continue;
    }
    if (lines[i] === '') flushParagraph();
    else paragraph.push(lines[i]!);
    i++;
  }
  flushParagraph();
  return units;
}

/** The last sentence or so of a text chunk, carried into the next one for context. */
function overlapTail(text: string): string {
  if (text.length <= OVERLAP_CHARS) return '';
  const tail = text.slice(-OVERLAP_CHARS);
  const boundary = tail.search(/(?<=[.!?])\s/);
  const fromBoundary = boundary >= 0 ? tail.slice(boundary).trim() : tail.slice(tail.indexOf(' ') + 1).trim();
  return fromBoundary.length >= 40 ? fromBoundary : '';
}

export function chunkPage(page: PageText): ChunkDraft[] {
  const text = cleanText(page.text);
  if (!text) return [];

  const chunks: string[] = [];
  let parts: string[] = [];
  let length = 0;
  let tableHeader: string | undefined; // header of the table currently open in `parts`
  let lastKind: Unit['kind'] | undefined;

  const flush = () => {
    if (parts.length === 0) return;
    chunks.push(parts.join('\n'));
    parts = [];
    length = 0;
    tableHeader = undefined;
  };
  const add = (text: string) => {
    parts.push(text);
    length += text.length + 1;
  };

  for (const unit of toUnits(text)) {
    const isHeaderRow = unit.kind === 'row' && unit.text === unit.header && tableHeader !== unit.header;

    if (length > 0 && length + unit.text.length > CHUNK_TARGET_CHARS) {
      // Don't leave a table header stranded at the end of a chunk without any of its rows.
      if (unit.kind === 'row' && !isHeaderRow && parts.length > 1 && parts[parts.length - 1] === unit.header) {
        length -= parts.pop()!.length + 1;
      }
      const previous = parts.join('\n');
      flush();
      // Carry a little context between consecutive prose chunks (tables repeat their header instead).
      if (unit.kind === 'text' && lastKind === 'text') {
        const tail = overlapTail(previous);
        if (tail) add(tail);
      }
    }

    if (unit.kind === 'row') {
      if (tableHeader !== unit.header) {
        if (!isHeaderRow) add(unit.header); // the table continues from the previous chunk
        tableHeader = unit.header;
      }
    } else {
      tableHeader = undefined;
    }
    add(unit.text);
    lastKind = unit.kind;
  }
  flush();

  return chunks.map((content, seq) => ({ page: page.number, seq, content }));
}

export function chunkPages(pages: PageText[]): ChunkDraft[] {
  return pages.flatMap((page) => chunkPage(page));
}
