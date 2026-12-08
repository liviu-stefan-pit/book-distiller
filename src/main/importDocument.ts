import { BrowserWindow, session } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type SourceKind = 'pdf' | 'word' | 'markdown' | 'html' | 'text';

export type ImportResult =
  | { status: 'ready'; kind: SourceKind; bytes: Uint8Array }
  | { status: 'refused'; message: string };

const kinds: Record<string, SourceKind> = {
  '.pdf': 'pdf',
  '.docx': 'word',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.html': 'html',
  '.htm': 'html',
  '.txt': 'text',
};

export const importExtensions = Object.keys(kinds);

const unsupported = 'This file type is not supported. Use a PDF, Word (.docx), Markdown, HTML, or text file.';
const unreadable = 'This file could not be converted.';

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Code is set in a monospace face on purpose: the listing finder reads the font of each run.
const printStyle = `
  @page { size: A4; margin: 20mm 18mm; }
  body { font-family: "Segoe UI", Arial, Helvetica, sans-serif; font-size: 11pt; line-height: 1.5; color: #111; }
  h1, h2, h3, h4 { line-height: 1.25; break-after: avoid; }
  h1 { font-size: 20pt; break-before: page; }
  h1:first-of-type { break-before: auto; }
  h2 { font-size: 15pt; }
  h3 { font-size: 12.5pt; }
  pre, code, kbd, samp { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid #ccc; padding: 8px; break-inside: avoid; }
  table { border-collapse: collapse; break-inside: avoid; }
  th, td { border: 1px solid #999; padding: 4px 8px; text-align: left; vertical-align: top; }
  img { max-width: 100%; }
  blockquote { margin-left: 0; padding-left: 12px; border-left: 3px solid #999; }
  p.plain { white-space: pre-wrap; }
`;

function page(title: string, body: string, baseHref: string): string {
  const base = baseHref === '' ? '' : `<base href="${escapeHtml(baseHref)}">`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${base}<title>${escapeHtml(title)}</title><style>${printStyle}</style></head><body>${body}</body></html>`;
}

function firstHeading(html: string): string {
  const match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return match ? match[1]!.replace(/<[^>]+>/g, '').trim() : '';
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '');
}

async function toHtml(kind: SourceKind, bytes: Uint8Array, name: string, baseHref: string): Promise<string> {
  if (kind === 'word') {
    const mammoth = await import('mammoth');
    const converted = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
    return page(firstHeading(converted.value) || name, converted.value, '');
  }
  if (kind === 'markdown') {
    const { marked } = await import('marked');
    const body = await marked.parse(decode(bytes), { gfm: true });
    return page(firstHeading(body) || name, body, baseHref);
  }
  if (kind === 'text') {
    const body = decode(bytes)
      .split(/\r?\n[ \t]*\r?\n/)
      .filter((paragraph) => paragraph.trim() !== '')
      .map((paragraph) => `<p class="plain">${escapeHtml(paragraph)}</p>`)
      .join('\n');
    return page(name, body, '');
  }
  // An HTML file keeps its own markup and styling. Only the base for its relative images is added.
  const html = decode(bytes);
  if (baseHref === '' || /<base\s/i.test(html)) {
    return html;
  }
  const base = `<base href="${escapeHtml(baseHref)}">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${base}`) : `${base}${html}`;
}

function inside(parent: string, child: string): boolean {
  const root = resolve(parent);
  const target = resolve(child);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

let renders = 0;

/**
 * Prints the page to PDF in a hidden window that runs no scripts and reaches no network. Local files
 * load only from the folder of the page itself and the folder of the file it was made from.
 */
async function printToPdf(htmlPath: string, sourceDir: string): Promise<Uint8Array> {
  renders += 1;
  const isolated = session.fromPartition(`import-${process.pid}-${renders}`);
  const allowed = [dirname(htmlPath), ...(sourceDir === '' ? [] : [sourceDir])];
  isolated.webRequest.onBeforeRequest((details, respond) => {
    let ok = details.url.startsWith('data:');
    if (details.url.startsWith('file:')) {
      try {
        const target = fileURLToPath(details.url);
        ok = allowed.some((folder) => inside(folder, target));
      } catch {
        ok = false;
      }
    }
    respond({ cancel: !ok });
  });
  const window = new BrowserWindow({
    show: false,
    webPreferences: { session: isolated, javascript: false, sandbox: true, contextIsolation: true },
  });
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await window.loadFile(htmlPath);
    const pdf = await window.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    });
    return new Uint8Array(pdf);
  } finally {
    window.destroy();
  }
}

/**
 * A PDF passes through untouched. Word, Markdown, HTML and text files are laid out as a PDF whose
 * headings become the outline, so every later step works on pages the reader can check.
 */
export async function importDocument(bytes: Uint8Array, fileName: string, filePath: string): Promise<ImportResult> {
  const head = Buffer.from(bytes.subarray(0, 5)).toString('latin1');
  const kind = head.startsWith('%PDF') ? 'pdf' : kinds[extname(fileName).toLowerCase()];
  if (kind === undefined) {
    return { status: 'refused', message: unsupported };
  }
  if (kind === 'pdf') {
    return { status: 'ready', kind, bytes };
  }
  const sourceDir = filePath === '' ? '' : dirname(resolve(filePath));
  const baseHref = sourceDir === '' ? '' : `${pathToFileURL(sourceDir).href}/`;
  const name = basename(fileName, extname(fileName));
  const workDir = await mkdtemp(join(tmpdir(), 'book-distiller-import-'));
  try {
    const htmlPath = join(workDir, 'document.html');
    await writeFile(htmlPath, await toHtml(kind, bytes, name, baseHref), 'utf8');
    const pdf = await printToPdf(htmlPath, sourceDir);
    if (Buffer.from(pdf.subarray(0, 4)).toString('latin1') !== '%PDF') {
      return { status: 'refused', message: unreadable };
    }
    return { status: 'ready', kind, bytes: pdf };
  } catch {
    return { status: 'refused', message: unreadable };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
