import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const MAX_PAGES = 10;

/** The text of a PDF's first pages, or an empty string for one that cannot be read. */
export async function pdfText(data: Buffer): Promise<string> {
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0 });
  try {
    const document = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(document.numPages, MAX_PAGES); n++) {
      const content = await (await document.getPage(n)).getTextContent();
      pages.push(
        content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join(''),
      );
    }
    return pages.join('\n');
  } catch {
    return '';
  } finally {
    await task.destroy();
  }
}
