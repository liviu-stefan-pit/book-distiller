import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadBook, loadMatchingChapter, type Chapter } from './compose';
import type { Board } from './distill';
import { readReviews, severityLabels, type SectionReview } from './review';

export type ExportFormat = 'markdown' | 'html' | 'word';

export type ExportResult = { status: 'written'; filePath: string } | { status: 'refused'; message: string };

// One neutral shape for every format, so the three writers cannot drift apart.
type Part =
  | { type: 'heading'; level: 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; language: string; source: string }
  | { type: 'note'; label: string; title: string; text: string }
  | { type: 'figure'; caption: string; file: string };

type Section = { title: string; pages: string; parts: Part[] };

const extensions: Record<ExportFormat, string> = { markdown: 'md', html: 'html', word: 'docx' };

function pages(start: number, end: number): string {
  return start === end ? `Page ${start}` : `Pages ${start}–${end}`;
}

function paragraphs(text: string): Part[] {
  return text
    .split(/\r?\n[ \t]*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '')
    .map((paragraph) => ({ type: 'paragraph', text: paragraph }));
}

const calloutLabels = { added: 'Added', 'current-practice': 'Current practice', 'added-example': 'Added example' };

function chapterParts(chapter: Chapter): Part[] {
  const parts: Part[] = [];
  for (const block of chapter.blocks) {
    if (block.type === 'prose') {
      parts.push(...paragraphs(block.text));
    } else if (block.type === 'code') {
      parts.push({ type: 'code', language: block.language, source: block.source });
    } else if (block.type === 'figure') {
      parts.push({ type: 'figure', caption: block.caption, file: block.file });
    } else {
      parts.push({ type: 'note', label: calloutLabels[block.kind], title: block.title, text: block.text });
      if (block.code) {
        parts.push({ type: 'code', language: block.code.language, source: block.code.source });
      }
    }
  }
  return parts;
}

function boardParts(board: Board): Part[] {
  const parts: Part[] = [];
  const groups: Array<[string, string]> = [
    ['must-remember', 'Must remember'],
    ['mechanics', 'Mechanics'],
    ['useful-later', 'Useful later'],
  ];
  for (const [kind, heading] of groups) {
    const points = board.points.filter((point) => point.kind === kind);
    if (points.length === 0) {
      continue;
    }
    parts.push({ type: 'heading', level: 3, text: heading });
    for (const point of points) {
      parts.push({ type: 'paragraph', text: `**${point.title}** (page ${point.page})` }, ...paragraphs(point.explanation));
      if (point.example) {
        parts.push({ type: 'note', label: 'Example', title: `Page ${point.example.page}`, text: point.example.text });
      }
    }
  }
  for (const block of board.code) {
    parts.push(
      { type: 'paragraph', text: `**${block.title}** (page ${block.page})` },
      { type: 'code', language: block.language, source: block.source },
    );
    for (const note of block.notes) {
      parts.push({ type: 'paragraph', text: `${note.lines}: ${note.why}` });
    }
  }
  for (const figure of board.figures ?? []) {
    parts.push({ type: 'figure', caption: figure.caption, file: figure.file });
  }
  return parts;
}

function reviewParts(review: SectionReview | undefined): Part[] {
  if (!review || review.findings.length === 0) {
    return [];
  }
  const parts: Part[] = [{ type: 'heading', level: 3, text: 'Update review' }];
  for (const finding of review.findings) {
    parts.push({
      type: 'note',
      label: severityLabels[finding.severity],
      title: `${finding.title} (page ${finding.page})`,
      text: `The document says: ${finding.claim}\n\nWhy it changed: ${finding.reason}\n\nSuggested update: ${finding.suggestion}`,
    });
  }
  return parts;
}

async function gather(folderPath: string): Promise<{ title: string; sections: Section[] }> {
  const { title, targets } = await loadBook(folderPath);
  const reviews = await readReviews(folderPath);
  const sections: Section[] = [];
  for (const target of targets) {
    // The rewritten chapter is used when it was made from the board as it is now.
    const chapter = await loadMatchingChapter(folderPath, target.id, target.boardHash);
    const body = chapter ? chapterParts(chapter) : boardParts(JSON.parse(target.boardText) as Board);
    sections.push({
      title: target.title,
      pages: pages(target.pageStart, target.pageEnd),
      parts: [...body, ...reviewParts(reviews[target.id])],
    });
  }
  return { title, sections };
}

function fence(source: string): string {
  const longest = Math.max(2, ...[...source.matchAll(/`+/g)].map((match) => match[0].length));
  return '`'.repeat(longest + 1);
}

function toMarkdown(title: string, sections: Section[]): string {
  const lines = [`# ${title}`, ''];
  for (const section of sections) {
    lines.push(`## ${section.title}`, '', `*${section.pages}*`, '');
    for (const part of section.parts) {
      if (part.type === 'heading') {
        lines.push(`${'#'.repeat(part.level)} ${part.text}`, '');
      } else if (part.type === 'paragraph') {
        lines.push(part.text, '');
      } else if (part.type === 'code') {
        const marks = fence(part.source);
        lines.push(`${marks}${part.language.replace(/\s+/g, '-')}`, part.source, marks, '');
      } else if (part.type === 'note') {
        const body = part.text.split('\n').map((line) => (line === '' ? '>' : `> ${line}`));
        lines.push(`> **${part.label}: ${part.title}**`, '>', ...body, '');
      } else {
        lines.push(`![${part.caption.replace(/[[\]\\]/g, '\\$&')}](${part.file})`, '', `*${part.caption}*`, '');
      }
    }
  }
  return `${lines.join('\n').trim()}\n`;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// The only inline marks the parts carry: **bold** and `code`.
function inlineHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

async function figureData(folderPath: string, file: string): Promise<Buffer | undefined> {
  if (!/^figures\/[^/\\]+\.jpg$/.test(file)) {
    return undefined;
  }
  try {
    return await readFile(join(folderPath, file));
  } catch {
    return undefined;
  }
}

const htmlStyle = `
  body { font: 16px/1.6 "Segoe UI", system-ui, sans-serif; color: #1b1b1f; max-width: 46rem; margin: 3rem auto; padding: 0 1.25rem; }
  h1 { font-size: 2rem; line-height: 1.2; } h2 { font-size: 1.4rem; margin-top: 3rem; border-top: 1px solid #ddd; padding-top: 1.5rem; }
  h3 { font-size: 1.05rem; margin-top: 1.75rem; } .pages { color: #666; font-size: 0.875rem; margin-top: -0.5rem; }
  pre { background: #f5f5f7; border: 1px solid #e2e2e6; border-radius: 6px; padding: 0.875rem 1rem; overflow-x: auto; }
  code { font: 0.875em Consolas, "Cascadia Mono", monospace; } p code { background: #f0f0f3; padding: 0.1em 0.3em; border-radius: 3px; }
  aside { border-left: 3px solid #8a6d1f; background: #fbf7ea; padding: 0.75rem 1rem; margin: 1rem 0; border-radius: 0 6px 6px 0; }
  aside .label { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; color: #6b5310; font-weight: 600; }
  aside p { margin: 0.4rem 0 0; } figure { margin: 1.5rem 0; } figure img { max-width: 100%; border: 1px solid #ddd; } figcaption { color: #555; font-size: 0.875rem; }
  @media (prefers-color-scheme: dark) { body { background: #131314; color: #e6e6ea; } h2 { border-color: #333; } .pages, figcaption { color: #9a9aa2; }
    pre { background: #1c1c1f; border-color: #2c2c31; } p code { background: #26262a; } aside { background: #24200f; border-color: #c9a53a; } aside .label { color: #e0c36a; } figure img { border-color: #333; } }
`;

async function toHtml(folderPath: string, title: string, sections: Section[]): Promise<string> {
  const out = [
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${htmlStyle}</style></head><body>`,
    `<h1>${escapeHtml(title)}</h1>`,
  ];
  for (const section of sections) {
    out.push(`<h2>${escapeHtml(section.title)}</h2>`, `<p class="pages">${escapeHtml(section.pages)}</p>`);
    for (const part of section.parts) {
      if (part.type === 'heading') {
        out.push(`<h${part.level}>${escapeHtml(part.text)}</h${part.level}>`);
      } else if (part.type === 'paragraph') {
        out.push(`<p>${inlineHtml(part.text)}</p>`);
      } else if (part.type === 'code') {
        out.push(`<pre><code>${escapeHtml(part.source)}</code></pre>`);
      } else if (part.type === 'note') {
        const body = part.text
          .split(/\n\n/)
          .map((paragraph) => `<p>${inlineHtml(paragraph)}</p>`)
          .join('');
        out.push(
          `<aside><div class="label">${escapeHtml(part.label)}</div><p><strong>${escapeHtml(part.title)}</strong></p>${body}</aside>`,
        );
      } else {
        const data = await figureData(folderPath, part.file);
        const image = data ? `<img alt="${escapeHtml(part.caption)}" src="data:image/jpeg;base64,${data.toString('base64')}">` : '';
        out.push(`<figure>${image}<figcaption>${escapeHtml(part.caption)}</figcaption></figure>`);
      }
    }
  }
  out.push('</body></html>');
  return `${out.join('\n')}\n`;
}

function jpegSize(data: Buffer): { width: number; height: number } | undefined {
  let offset = 2;
  while (offset + 9 < data.length && data[offset] === 0xff) {
    const marker = data[offset + 1]!;
    const length = data.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return undefined;
}

async function toWord(folderPath: string, title: string, sections: Section[]): Promise<Buffer> {
  const { BorderStyle, Document, HeadingLevel, ImageRun, Packer, Paragraph, ShadingType, TextRun } = await import('docx');
  type Child = InstanceType<typeof Paragraph>;
  const mono = 'Consolas';
  const runs = (text: string): InstanceType<typeof TextRun>[] =>
    text
      .split(/(\*\*[^*]+\*\*|`[^`]+`)/)
      .filter((piece) => piece !== '')
      .map((piece) => {
        if (piece.startsWith('**')) {
          return new TextRun({ text: piece.slice(2, -2), bold: true });
        }
        if (piece.startsWith('`')) {
          return new TextRun({ text: piece.slice(1, -1), font: mono });
        }
        return new TextRun(piece);
      });
  const children: Child[] = [new Paragraph({ text: title, heading: HeadingLevel.TITLE })];
  const noteBorder = { left: { style: BorderStyle.SINGLE, size: 18, color: '8A6D1F', space: 8 } };
  for (const section of sections) {
    children.push(
      new Paragraph({ text: section.title, heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun({ text: section.pages, italics: true, color: '666666' })] }),
    );
    for (const part of section.parts) {
      if (part.type === 'heading') {
        children.push(new Paragraph({ text: part.text, heading: HeadingLevel.HEADING_2 }));
      } else if (part.type === 'paragraph') {
        children.push(new Paragraph({ children: runs(part.text), spacing: { after: 120 } }));
      } else if (part.type === 'code') {
        const lines = part.source.split('\n');
        children.push(
          new Paragraph({
            shading: { type: ShadingType.CLEAR, fill: 'F3F3F5' },
            spacing: { after: 160 },
            children: lines.map(
              (line, index) => new TextRun({ text: line, font: mono, size: 18, ...(index > 0 ? { break: 1 } : {}) }),
            ),
          }),
        );
      } else if (part.type === 'note') {
        children.push(
          new Paragraph({
            border: noteBorder,
            children: [new TextRun({ text: `${part.label}: `, bold: true, color: '6B5310' }), new TextRun({ text: part.title, bold: true })],
          }),
        );
        for (const paragraph of part.text.split(/\n\n/)) {
          children.push(new Paragraph({ border: noteBorder, children: runs(paragraph), spacing: { after: 80 } }));
        }
      } else {
        const data = await figureData(folderPath, part.file);
        const size = data ? jpegSize(data) : undefined;
        if (data && size) {
          const width = Math.min(600, size.width);
          children.push(
            new Paragraph({
              children: [
                new ImageRun({ type: 'jpg', data, transformation: { width, height: Math.round((size.height * width) / size.width) } }),
              ],
            }),
          );
        }
        children.push(new Paragraph({ children: [new TextRun({ text: part.caption, italics: true })], spacing: { after: 160 } }));
      }
    }
  }
  return Packer.toBuffer(new Document({ title, sections: [{ children }] }));
}

export function fileStem(title: string): string {
  const cleaned = title
    .replace(/\.(pdf|docx|md|markdown|html?|txt)$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return cleaned === '' ? 'Document' : cleaned.slice(0, 80);
}

/**
 * Writes the finished sections as one file in the document folder. A section uses its rewritten chapter
 * when Compose has made one from the current board, and its board otherwise. Review findings follow the
 * section they belong to.
 */
export async function exportDocument(folderPath: string, format: ExportFormat): Promise<ExportResult> {
  if (!(format in extensions)) {
    return { status: 'refused', message: 'That export format is not supported.' };
  }
  const { title, sections } = await gather(folderPath);
  if (sections.length === 0) {
    return { status: 'refused', message: 'There is no finished section to export yet.' };
  }
  const name = title === '' ? 'Document' : title;
  const filePath = join(folderPath, `${fileStem(name)}.${extensions[format]}`);
  try {
    if (format === 'markdown') {
      await writeFile(filePath, toMarkdown(name, sections), 'utf8');
    } else if (format === 'html') {
      await writeFile(filePath, await toHtml(folderPath, name, sections), 'utf8');
    } else {
      await writeFile(filePath, await toWord(folderPath, name, sections));
    }
  } catch {
    return { status: 'refused', message: 'The export could not be written. Close the file if it is open, then try again.' };
  }
  return { status: 'written', filePath };
}
