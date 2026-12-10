import { layoutPage, type PositionedText } from './layout';
import { csvToTable, splitIntoSections } from './sections';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md', '.markdown', '.csv'];

export interface ExtractedDocument {
  /** "page" for PDFs; "section" for formats without pages. */
  locatorKind: 'page' | 'section';
  pageCount: number;
  pages: { number: number; text: string }[];
  mimeType: string;
}

export class ExtractError extends Error {}

export function fileKind(file: File): 'pdf' | 'docx' | 'csv' | 'text' | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.csv')) return 'csv';
  if (name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.markdown')) return 'text';
  return null;
}

/** Throws a user-facing ExtractError if the file can't be uploaded. */
export function checkFile(file: File): void {
  if (!fileKind(file)) {
    throw new ExtractError('Unsupported file type. Upload a PDF, Word (.docx), text, Markdown or CSV file.');
  }
  if (file.size > MAX_FILE_BYTES) throw new ExtractError('Files can be at most 20 MB.');
  if (file.size === 0) throw new ExtractError('This file is empty.');
}

type PdfJs = typeof import('pdfjs-dist');
let pdfjs: Promise<PdfJs> | undefined;
const loadPdfJs = () =>
  (pdfjs ??= import('pdfjs-dist').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
    return lib;
  }));

async function extractPdf(file: File, onProgress: (done: number, total: number) => void): Promise<ExtractedDocument> {
  const lib = await loadPdfJs();
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    useWasm: false, // text extraction only: no image decoding, so no WebAssembly needed
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (error) {
    if ((error as { name?: string }).name === 'PasswordException') {
      throw new ExtractError('This PDF is password-protected. Remove the password and upload it again.');
    }
    throw new ExtractError('This PDF could not be read. It may be damaged.');
  }

  const pages: ExtractedDocument['pages'] = [];
  try {
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      const items: PositionedText[] = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str) continue;
        const [a, b, c, d, x, y] = item.transform as number[];
        items.push({
          str: item.str,
          x: x ?? 0,
          y: y ?? 0,
          width: item.width,
          fontSize: Math.hypot(c ?? 0, d ?? 0) || Math.hypot(a ?? 0, b ?? 0) || item.height || 10,
        });
      }
      pages.push({ number, text: layoutPage(items) });
      page.cleanup();
      onProgress(number, doc.numPages);
    }
    return { locatorKind: 'page', pageCount: doc.numPages, pages, mimeType: 'application/pdf' };
  } finally {
    await task.destroy();
  }
}

/** Converts mammoth's HTML to text with paragraphs and pipe-row tables. */
function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  const clean = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
  const walk = (element: Element) => {
    for (const child of Array.from(element.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'table') {
        const rows = Array.from(child.querySelectorAll('tr')).map(
          (tr) =>
            `| ${Array.from(tr.querySelectorAll('th,td'))
              .map((cell) => clean(cell.textContent).replace(/\|/g, '/'))
              .join(' | ')} |`,
        );
        out.push(rows.join('\n'), '');
      } else if (tag === 'ul' || tag === 'ol') {
        out.push(...Array.from(child.querySelectorAll(':scope > li')).map((li) => `- ${clean(li.textContent)}`), '');
      } else if (/^(p|h[1-6]|blockquote|pre)$/.test(tag)) {
        const text = clean(child.textContent);
        if (text) out.push(text, '');
      } else {
        walk(child);
      }
    }
  };
  walk(doc.body);
  return out.join('\n');
}

async function extractDocx(file: File): Promise<ExtractedDocument> {
  const mammoth = (await import('mammoth')).default;
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value;
  } catch {
    throw new ExtractError('This Word file could not be read. Only .docx files are supported (not .doc).');
  }
  return fromSections(splitIntoSections(htmlToText(html)), file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
}

function fromSections(sections: string[], mimeType: string): ExtractedDocument {
  return {
    locatorKind: 'section',
    pageCount: Math.max(sections.length, 1),
    pages: sections.map((text, index) => ({ number: index + 1, text })),
    mimeType,
  };
}

/** Extracts text in the browser. The file itself is never uploaded. */
export async function extractDocument(
  file: File,
  onProgress: (done: number, total: number) => void = () => undefined,
): Promise<ExtractedDocument> {
  checkFile(file);
  switch (fileKind(file)) {
    case 'pdf':
      return extractPdf(file, onProgress);
    case 'docx':
      return extractDocx(file);
    case 'csv':
      return fromSections(splitIntoSections(csvToTable(await file.text())), 'text/csv');
    default:
      return fromSections(splitIntoSections(await file.text()), file.type || 'text/plain');
  }
}
