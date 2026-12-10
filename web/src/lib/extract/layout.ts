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

interface Line {
  y: number;
  fontSize: number;
  cells: string[];
  cellStarts: number[];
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
    const parts = group.sort((a, b) => a.x - b.x);
    const fontSize = median(parts.map((p) => p.fontSize)) || 10;
    const cellGap = Math.max(fontSize * 1.2, 8);
    const cells: string[] = [];
    const cellStarts: number[] = [];
    let current = '';
    let previousEnd = Number.NEGATIVE_INFINITY;
    for (const part of parts) {
      const gap = part.x - previousEnd;
      if (current && gap > cellGap) {
        cells.push(current.trim());
        current = '';
      }
      if (!current) cellStarts.push(part.x);
      const needsSpace = current && gap > fontSize * 0.15 && !/\s$/.test(current) && !/^\s/.test(part.str);
      current += (needsSpace ? ' ' : '') + part.str;
      previousEnd = Math.max(previousEnd, part.x + part.width);
    }
    if (current.trim()) cells.push(current.trim());
    else if (cellStarts.length > cells.length) cellStarts.pop();
    return { y: group[0]!.y, fontSize, cells: cells.map((c) => c.replace(/\s+/g, ' ')), cellStarts };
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

const escapeCell = (cell: string) => cell.replace(/\|/g, '/');

function renderLines(lines: Line[]): string {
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
