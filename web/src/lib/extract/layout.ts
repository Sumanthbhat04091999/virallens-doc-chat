/**
 * Rebuilds readable text from positioned PDF text items (pdf.js getTextContent output).
 *
 * PDFs store text as fragments at x/y positions, not as lines or tables. This groups fragments
 * into lines by their baseline, splits a line into cells where there is a wide horizontal gap, and
 * turns runs of multi-cell lines into pipe rows ("| Plan | Price | Seats |") so table structure
 * survives into the index. It also detects simple two-column pages and reads them column by column.
 */

export interface PositionedText {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

interface Part {
  str: string;
  x: number;
  end: number;
}

interface Line {
  y: number;
  fontSize: number;
  /** The line's text fragments, left to right. */
  parts: Part[];
  /** gaps[i]: space between parts[i] and the furthest end of the parts before it. */
  gaps: number[];
  /** Indexes into parts where a cell starts (always 0 first). */
  breaks: number[];
  cells: string[];
  cellStarts: number[];
}

/** Rebuilds a line's cells from its parts and cell breaks. */
function setCells(line: Line): void {
  line.cells = [];
  line.cellStarts = [];
  const bounds = [...line.breaks, line.parts.length];
  for (let b = 0; b < line.breaks.length; b++) {
    let text = '';
    for (let i = bounds[b]!; i < bounds[b + 1]!; i++) {
      const part = line.parts[i]!;
      const needsSpace = text && line.gaps[i]! > line.fontSize * 0.15 && !/\s$/.test(text) && !/^\s/.test(part.str);
      text += (needsSpace ? ' ' : '') + part.str;
    }
    if (text.trim()) {
      line.cells.push(text.trim().replace(/\s+/g, ' '));
      line.cellStarts.push(line.parts[bounds[b]!]!.x);
    }
  }
}

/** Lower median: with few lines, the typical (smaller) line gap should win over a paragraph gap. */
const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
};

function buildLines(items: PositionedText[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: PositionedText[][] = [];
  for (const item of sorted) {
    const group = groups[groups.length - 1];
    const anchor = group?.[0];
    const tolerance = Math.max(2, 0.45 * Math.min(item.fontSize, anchor?.fontSize ?? item.fontSize));
    if (group && anchor && Math.abs(anchor.y - item.y) <= tolerance) group.push(item);
    else groups.push([item]);
  }

  return groups.map((group) => {
    const sortedParts = group.sort((a, b) => a.x - b.x);
    const fontSize = median(sortedParts.map((p) => p.fontSize)) || 10;
    const parts = sortedParts.map((p) => ({ str: p.str, x: p.x, end: p.x + p.width }));
    const gaps: number[] = [];
    let previousEnd = Number.NEGATIVE_INFINITY;
    for (const part of parts) {
      gaps.push(part.x - previousEnd);
      previousEnd = Math.max(previousEnd, part.end);
    }
    // A gap this wide is never a word space, so it always separates cells.
    const cellGap = Math.max(fontSize * 1.2, 8);
    const breaks = [0, ...gaps.flatMap((gap, i) => (i > 0 && gap > cellGap ? [i] : []))];
    const line: Line = { y: group[0]!.y, fontSize, parts, gaps, breaks, cells: [], cellStarts: [] };
    setCells(line);
    return line;
  });
}

/** A page is two-column when most lines split into two long prose cells at about the same x. */
function findColumnGutter(lines: Line[]): number | null {
  if (lines.length < 8) return null;
  const twoColumn = lines.filter(
    (line) => line.cells.length === 2 && line.cells[0]!.length >= 25 && line.cells[1]!.length >= 25,
  );
  if (twoColumn.length < lines.length * 0.5) return null;
  const starts = twoColumn.map((line) => line.cellStarts[1]!);
  const gutter = median(starts);
  const consistent = starts.filter((x) => Math.abs(x - gutter) < 15).length >= twoColumn.length * 0.8;
  return consistent ? gutter - 4 : null;
}

/**
 * A right-aligned column followed by a left-aligned one can sit closer than cellGap: "20 | up to 5 days |
 * 2 weeks" drawn 10 pt apart would read as one cell. Within a run of table rows, a narrower gap (still
 * wider than half an em, so never a word space) also starts a cell when most rows have text starting at
 * that same x: that is a column's left edge.
 */
function splitAlignedColumns(lines: Line[]): void {
  for (let start = 0; start < lines.length; ) {
    let end = start;
    while (end < lines.length && lines[end]!.cells.length >= 2) end++;
    const run = lines.slice(start, end);
    start = Math.max(end, start + 1);
    if (run.length < 3) continue;

    const clearGap = (line: Line, i: number) => i > 0 && line.gaps[i]! > line.fontSize * 0.5;
    const edges = run.map((line) => line.parts.filter((_, i) => clearGap(line, i)).map((part) => part.x));
    const needed = Math.max(3, Math.ceil(run.length * 0.6));
    const isColumnEdge = (x: number) => edges.filter((xs) => xs.some((e) => Math.abs(e - x) <= 2)).length >= needed;

    for (const line of run) {
      const extra = line.parts
        .map((_, i) => i)
        .filter((i) => clearGap(line, i) && !line.breaks.includes(i) && isColumnEdge(line.parts[i]!.x));
      if (extra.length === 0) continue;
      line.breaks = [...line.breaks, ...extra].sort((a, b) => a - b);
      setCells(line);
    }
  }
}

const escapeCell = (cell: string) => cell.replace(/\|/g, '/');

function renderLines(lines: Line[]): string {
  splitAlignedColumns(lines);
  const gaps = lines.slice(1).map((line, i) => lines[i]!.y - line.y).filter((g) => g > 0);
  const typicalGap = median(gaps) || 12;
  const output: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const previous = lines[i - 1];
    const isRow = (l: Line | undefined) => !!l && l.cells.length >= 2;
    // A table is two or more consecutive multi-cell lines (or one line with 3+ cells).
    const inTable = isRow(line) && (isRow(previous) || isRow(lines[i + 1]) || line.cells.length >= 3);

    if (previous && previous.y - line.y > typicalGap * 1.6 && !(inTable && isRow(previous))) output.push('');
    if (inTable) output.push(`| ${line.cells.map(escapeCell).join(' | ')} |`);
    else output.push(line.cells.join('   '));
  }
  return output.join('\n');
}

export function layoutPage(items: PositionedText[]): string {
  const visible = items.filter((item) => item.str.trim().length > 0 && Number.isFinite(item.x) && Number.isFinite(item.y));
  if (visible.length === 0) return '';
  const lines = buildLines(visible);
  const gutter = findColumnGutter(lines);
  if (gutter !== null) {
    const left = visible.filter((item) => item.x < gutter);
    const right = visible.filter((item) => item.x >= gutter);
    return `${renderLines(buildLines(left))}\n\n${renderLines(buildLines(right))}`.trim();
  }
  return renderLines(lines).trim();
}
