/**
 * Splits plain text (from DOCX, TXT, Markdown or CSV) into numbered "sections" of a few thousand
 * characters, used in place of page numbers when a format has no pages. Paragraphs are kept whole,
 * and a table split across sections repeats its header row at the top of each one.
 */
const SECTION_TARGET = 3000;
const isRow = (line: string) => /^\|.*\|$/.test(line.trim());
const isSeparator = (line: string) => /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?$/.test(line.trim());

type Block = { kind: 'text'; text: string } | { kind: 'table'; header: string; rows: string[] };

function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'text', text: paragraph.join('\n') });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; ) {
    if (isRow(lines[i]!)) {
      flush();
      const rows: string[] = [];
      while (i < lines.length && isRow(lines[i]!)) {
        if (!isSeparator(lines[i]!)) rows.push(lines[i]!.trim());
        i++;
      }
      const [header, ...body] = rows;
      if (header) blocks.push({ kind: 'table', header, rows: body });
      continue;
    }
    if (lines[i]!.trim() === '') flush();
    else paragraph.push(lines[i]!);
    i++;
  }
  flush();
  return blocks;
}

export function splitIntoSections(text: string, target = SECTION_TARGET): string[] {
  const sections: string[] = [];
  let current: string[] = [];
  let length = 0;
  const flush = () => {
    if (current.length) sections.push(current.join('\n\n').trim());
    current = [];
    length = 0;
  };
  const add = (piece: string) => {
    if (length > 0 && length + piece.length > target) flush();
    current.push(piece);
    length += piece.length + 2;
  };

  for (const block of toBlocks(text)) {
    if (block.kind === 'text') {
      // Very long paragraphs are split on sentence boundaries.
      const pieces = block.text.length > target ? block.text.split(/(?<=[.!?])\s+/) : [block.text];
      let buffer = '';
      for (const piece of pieces) {
        if (buffer && buffer.length + piece.length > target) {
          add(buffer);
          buffer = '';
        }
        buffer = buffer ? `${buffer} ${piece}` : piece;
      }
      if (buffer) add(buffer);
      continue;
    }
    let rows: string[] = [block.header];
    let rowsLength = block.header.length;
    for (const row of block.rows) {
      if (rows.length > 1 && rowsLength + row.length > target) {
        add(rows.join('\n'));
        flush();
        rows = [block.header];
        rowsLength = block.header.length;
      }
      rows.push(row);
      rowsLength += row.length + 1;
    }
    add(rows.join('\n'));
  }
  flush();
  return sections.filter((s) => s.length > 0);
}

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, commas and newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

export function csvToTable(text: string): string {
  return parseCsv(text)
    .map((row) => `| ${row.map((cell) => cell.replace(/\s+/g, ' ').replace(/\|/g, '/').trim()).join(' | ')} |`)
    .join('\n');
}
