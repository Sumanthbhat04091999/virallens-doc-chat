import { describe, expect, it } from 'vitest';
import { findQuote } from '../highlight';
import { layoutPage, type PositionedText } from './layout';
import { csvToTable, parseCsv, splitIntoSections } from './sections';

const word = (str: string, x: number, y: number, fontSize = 10): PositionedText => ({
  str,
  x,
  y,
  width: str.length * fontSize * 0.5,
  fontSize,
});

describe('layoutPage', () => {
  it('rebuilds a table from positioned cells', () => {
    const items = [
      word('Plan', 50, 700),
      word('Price', 200, 700),
      word('Seats', 350, 700),
      word('Basic', 50, 685),
      word('$10', 200, 685),
      word('1', 350, 685),
      word('Pro', 50, 670),
      word('$49', 200, 670),
      word('10', 350, 670),
    ];
    expect(layoutPage(items)).toBe('| Plan | Price | Seats |\n| Basic | $10 | 1 |\n| Pro | $49 | 10 |');
  });

  it('splits a right-aligned column from a left-aligned one that starts close after it', () => {
    // "Carry" is right-aligned to x=300 and "Notice" starts at x=310: 10 pt apart, under the 12 pt cell gap.
    const cell = (str: string, x: number, y: number, width: number): PositionedText => ({ str, x, y, width, fontSize: 10 });
    const items = [
      cell('Type', 50, 700, 20),
      cell('Carry', 270, 700, 30),
      cell('Notice', 310, 700, 30),
      cell('Annual', 50, 686, 30),
      cell('up to 5 days', 245, 686, 55),
      cell('2 weeks', 310, 686, 35),
      cell('Sick', 50, 672, 20),
      cell('none', 280, 672, 20),
      cell('same day', 310, 672, 40),
    ];
    expect(layoutPage(items)).toBe(
      '| Type | Carry | Notice |\n| Annual | up to 5 days | 2 weeks |\n| Sick | none | same day |',
    );
  });

  it('keeps words together when only one row has a gap there', () => {
    const cell = (str: string, x: number, y: number, width: number): PositionedText => ({ str, x, y, width, fontSize: 10 });
    const items = [
      cell('Item', 50, 700, 20),
      cell('Notes', 200, 700, 25),
      cell('Licence', 50, 686, 35),
      cell('billed', 200, 686, 28),
      cell('yearly', 234, 686, 30),
      cell('Support', 50, 672, 35),
      cell('included', 200, 672, 40),
    ];
    expect(layoutPage(items)).toBe('| Item | Notes |\n| Licence | billed yearly |\n| Support | included |');
  });

  it('joins words on a line and separates paragraphs', () => {
    const items = [
      word('Hello', 50, 700),
      word('world.', 78, 700),
      word('Second', 50, 688),
      word('line.', 86, 688),
      word('New', 50, 650),
      word('paragraph.', 72, 650),
    ];
    expect(layoutPage(items)).toBe('Hello world.\nSecond line.\n\nNew paragraph.');
  });

  it('reads a two-column page column by column', () => {
    const items: PositionedText[] = [];
    for (let i = 0; i < 10; i++) {
      items.push({ str: `Left column sentence number ${i} goes here.`, x: 50, y: 700 - i * 12, width: 200, fontSize: 10 });
      items.push({ str: `Right column sentence number ${i} goes here.`, x: 320, y: 700 - i * 12, width: 200, fontSize: 10 });
    }
    const text = layoutPage(items);
    expect(text.indexOf('Left column sentence number 9')).toBeLessThan(text.indexOf('Right column sentence number 0'));
    expect(text).not.toContain('|');
  });

  it('returns empty text for pages without text (scans)', () => {
    expect(layoutPage([])).toBe('');
    expect(layoutPage([word('   ', 10, 10)])).toBe('');
  });
});

describe('sections', () => {
  it('repeats a table header when a table spans sections', () => {
    const header = '| Name | Amount |';
    const rows = Array.from({ length: 40 }, (_, i) => `| Item ${i} | ${i * 100} |`);
    const sections = splitIntoSections(`Intro text.\n\n${header}\n${rows.join('\n')}`, 300);
    expect(sections.length).toBeGreaterThan(2);
    for (const section of sections.slice(1)) expect(section.split('\n')[0]).toBe(header);
  });

  it('parses CSV with quotes, commas and newlines', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
    ]);
    expect(csvToTable('Plan,Price\nPro,49')).toBe('| Plan | Price |\n| Pro | 49 |');
  });
});

describe('findQuote', () => {
  it('locates a quote despite case, spacing and pipes', () => {
    const passage = '| Plan | Price |\n| Pro  | $49 |';
    const range = findQuote(passage, 'pro $49');
    expect(range).not.toBeNull();
    expect(passage.slice(...range!)).toBe('Pro  | $49');
  });

  it('returns null when the quote is not there', () => {
    expect(findQuote('Two days per week.', 'three days')).toBeNull();
  });
});
