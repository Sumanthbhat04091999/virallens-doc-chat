import { describe, expect, it } from 'vitest';
import { CHUNK_MAX_CHARS, chunkPage, chunkPages, cleanText } from '../src/documents/chunker.js';

describe('chunker', () => {
  it('keeps chunks within one page and numbers them per page', () => {
    const chunks = chunkPages([
      { number: 1, text: 'First page.' },
      { number: 2, text: '   ' },
      { number: 3, text: 'Third page.' },
    ]);
    expect(chunks).toEqual([
      { page: 1, seq: 0, content: 'First page.' },
      { page: 3, seq: 0, content: 'Third page.' },
    ]);
  });

  it('splits long prose with a small overlap and no chunk over the maximum', () => {
    const sentence = 'The quarterly revenue of the northern region grew steadily over the period. ';
    const chunks = chunkPage({ number: 7, text: sentence.repeat(80) });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    // The second chunk starts with the last sentence(s) of the first one.
    const carried = chunks[1]!.content.split('\n')[0]!;
    expect(carried.length).toBeGreaterThan(40);
    expect(chunks[0]!.content.endsWith(carried)).toBe(true);
  });

  it('never splits table rows and repeats the header in continuation chunks', () => {
    const header = '| Region | Q1 revenue | Q2 revenue | Q3 revenue | Q4 revenue |';
    const rows = Array.from(
      { length: 60 },
      (_, i) => `| Region ${i + 1} | $${1000 + i} | $${2000 + i} | $${3000 + i} | $${4000 + i} |`,
    );
    const chunks = chunkPage({ number: 4, text: `Table 3: Revenue by region\n${header}\n${rows.join('\n')}` });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      const lines = chunk.content.split('\n');
      const tableLines = lines.filter((l) => l.startsWith('|'));
      expect(tableLines[0]).toBe(header);
      for (const line of tableLines) expect(line.endsWith('|')).toBe(true);
    }
    const allRows = chunks.flatMap((c) => c.content.split('\n')).filter((l) => l.startsWith('| Region ') && l !== header);
    expect(new Set(allRows)).toEqual(new Set(rows));
  });

  it('drops markdown table separators', () => {
    const chunks = chunkPage({ number: 1, text: '| a | b |\n|---|---|\n| 1 | 2 |' });
    expect(chunks[0]!.content).toBe('| a | b |\n| 1 | 2 |');
  });

  it('cleans control characters and extra whitespace', () => {
    expect(cleanText('a\u0000b\t\t c\r\n\r\n\r\n\r\nd')).toBe('ab c\n\nd');
  });
});
