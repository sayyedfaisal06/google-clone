import { sliceHtml } from '../editor/clipboard.ts';
import type { DocumentLayout } from '../editor/layout.ts';
import { PAGE_HEIGHT, PAGE_WIDTH } from '../editor/layout.ts';
import type { DocModel } from '../editor/model.ts';
import { paintPage } from '../editor/render.ts';

/** Pages are printed at this many device pixels per CSS pixel. */
const PRINT_SCALE = 3;

/** Saves text as a file (File > Download). */
export function download(fileName: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url));
}

/** File > Download > Plain text: paragraphs (and line and page breaks) on lines of their own. */
export function documentText(model: DocModel): string {
  return model.text.slice(1, -1).replace(/[\v\f]/g, '\n');
}

/** File > Download > Web page: the document's paragraphs and formatting as HTML. */
export function documentHtml(model: DocModel, title: string): string {
  const body = sliceHtml(model.length > 2 ? model.copy(1, model.length - 2, 0) : []);
  const escaped = title.replace(
    /[&<>]/g,
    (char) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt' }[char]};`,
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escaped}</title></head><body>${body}</body></html>`;
}

/**
 * File > Print: each page is drawn as a picture, one per printed page (Letter, no margins of the
 * printer's own), and only those print.
 */
export async function printDocument(layout: DocumentLayout) {
  const container = document.createElement('div');
  container.id = 'print-pages';
  const style = document.createElement('style');
  style.textContent = `
    @page { size: letter; margin: 0; }
    @media screen { #print-pages { display: none; } }
    @media print {
      body > :not(#print-pages) { display: none !important; }
      #print-pages img { display: block; width: 8.5in; height: 11in; break-after: page; }
    }`;
  for (let page = 0; page < layout.pages.length; page++) {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_WIDTH * PRINT_SCALE;
    canvas.height = PAGE_HEIGHT * PRINT_SCALE;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    paintPage(ctx, layout, page, { scale: PRINT_SCALE, selection: null, collaborators: [] });
    const image = document.createElement('img');
    image.src = canvas.toDataURL('image/png');
    image.alt = `Page ${page + 1}`;
    container.append(image);
  }
  document.head.append(style);
  document.body.append(container);
  // The pictures must be ready before the browser lays the page out for printing.
  await Promise.all([...container.querySelectorAll('img')].map((image) => image.decode()));
  const cleanUp = () => {
    container.remove();
    style.remove();
  };
  window.addEventListener('afterprint', cleanUp, { once: true });
  window.print();
}
