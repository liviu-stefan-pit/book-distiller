import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord, type ComposeProgress } from './compose';
import { fileStem } from './exportDocument';
import { beginSession, cancelWasRequested } from './heldAgent';
import { readSlice } from './listings';
import { askForJson, runSections, type JobModel } from './sectionJobs';
import { slicePdf } from './slicePdf';

export type CompareInput = JobModel & {
  folderPath: string;
  // The other version, already a PDF.
  otherBytes: Uint8Array;
  otherName: string;
};

export const changeKinds = ['added', 'removed', 'changed'] as const;
export type ChangeKind = (typeof changeKinds)[number];

export type TechnicalChange = { kind: ChangeKind; title: string; before: string; after: string; impact: string };

export type SectionComparison = {
  title: string;
  status: 'unchanged' | 'changed' | 'added' | 'removed' | 'failed';
  oldPages: string;
  newPages: string;
  summary: string;
  changes: TechnicalChange[];
};

export type Comparison = {
  schemaVersion: 1;
  baseTitle: string;
  otherName: string;
  comparedOn: string;
  sections: SectionComparison[];
};

export type CompareResult = { progress: ComposeProgress; comparison?: Comparison; reportPath?: string };

type Part = { title: string; pageStart: number; pageEnd: number; text: string };

function pages(part: Part | undefined): string {
  if (!part) {
    return '';
  }
  return part.pageStart === part.pageEnd ? `${part.pageStart}` : `${part.pageStart}–${part.pageEnd}`;
}

/** The document cut on its headings. Chunks of one long section are joined back into that section. */
async function sectionsOf(bytes: Uint8Array): Promise<Part[]> {
  const parts: Part[] = [];
  for (const slice of await slicePdf(bytes)) {
    const last = parts[parts.length - 1];
    if (last && last.title === slice.title && last.pageEnd + 1 === slice.pageStart) {
      last.pageEnd = slice.pageEnd;
    } else {
      parts.push({ title: slice.title, pageStart: slice.pageStart, pageEnd: slice.pageEnd, text: '' });
    }
  }
  for (const part of parts) {
    const read = await readSlice(bytes, part.pageStart, part.pageEnd);
    part.text = read.text.replace(/^--- PAGE \d+ ---$/gm, '').trim();
  }
  return parts;
}

// "3.2 Deploy" and "3.3  deploy" are the same section. Page-window titles only match by position.
function titleKey(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/^[\s\d.)(:-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /^pages? \d/.test(cleaned) || cleaned === '' ? 'pages' : cleaned;
}

function sameText(left: string, right: string): boolean {
  const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
  return flat(left) === flat(right);
}

type Pair = { id: string; title: string; pageStart: number; pageEnd: number; before?: Part; after?: Part };

/** Pairs sections by title, in order of appearance. The newer version sets the order; removed ones follow. */
export function pairSections(before: Part[], after: Part[]): Pair[] {
  const waiting = new Map<string, Part[]>();
  for (const part of before) {
    const key = titleKey(part.title);
    waiting.set(key, [...(waiting.get(key) ?? []), part]);
  }
  const pairs: Pair[] = [];
  for (const part of after) {
    const match = waiting.get(titleKey(part.title))?.shift();
    pairs.push({ id: '', title: part.title, pageStart: part.pageStart, pageEnd: part.pageEnd, before: match, after: part });
  }
  for (const part of before) {
    if (waiting.get(titleKey(part.title))?.includes(part)) {
      pairs.push({ id: '', title: part.title, pageStart: part.pageStart, pageEnd: part.pageEnd, before: part });
    }
  }
  return pairs.map((pair, index) => ({ ...pair, id: `section-${index + 1}` }));
}

function readChanges(json: unknown): { summary: string; changes: TechnicalChange[] } | string {
  if (!isRecord(json) || typeof json.summary !== 'string' || !Array.isArray(json.changes)) {
    return 'the reply needs summary and a changes array';
  }
  const changes: TechnicalChange[] = [];
  for (const item of json.changes) {
    const kind = isRecord(item) ? changeKinds.find((value) => value === item.kind) : undefined;
    if (!isRecord(item) || !kind || typeof item.title !== 'string' || item.title.trim() === '') {
      return 'a change needs kind (added, removed, or changed) and a title';
    }
    const text = (field: unknown): string => (typeof field === 'string' ? field.trim() : '');
    changes.push({
      kind,
      title: item.title.trim(),
      before: text(item.before),
      after: text(item.after),
      impact: text(item.impact),
    });
  }
  return { summary: json.summary.trim(), changes };
}

function comparePrompt(pair: Pair): string {
  const specimen = JSON.stringify(
    {
      summary: 'placeholder: one sentence on what changed in this section',
      changes: [
        {
          kind: 'changed',
          title: 'placeholder title',
          before: 'placeholder: what the earlier version said',
          after: 'placeholder: what the newer version says',
          impact: 'placeholder: what a reader who knew the earlier version must now do differently',
        },
      ],
    },
    null,
    2,
  );
  const older = pair.before
    ? `EARLIER VERSION:\n<earlier>\n${pair.before.text}\n</earlier>`
    : 'EARLIER VERSION: this section did not exist.';
  return [
    `You are comparing two versions of the section "${pair.title}" of a technical document.`,
    'List every technical change between them: a value, limit, default, version, command, API, step, requirement, warning, or behaviour that was added, removed, or changed.',
    '',
    'Rules:',
    '- Ignore wording, formatting, page breaks, and reordering that change no fact.',
    '- kind is added, removed, or changed. before is empty for added. after is empty for removed.',
    '- Quote numbers, names, and commands exactly as each version writes them. Do not guess at anything neither version says.',
    '- When only the wording changed, changes is an empty array and summary says so.',
    '',
    'Reply with only a JSON object of this shape:',
    '```json',
    specimen,
    '```',
    '',
    older,
    '',
    `NEWER VERSION:\n<newer>\n${pair.after?.text ?? ''}\n</newer>`,
  ].join('\n');
}

const kindLabels: Record<ChangeKind, string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };

function reportFor(comparison: Comparison): string {
  const count = (status: SectionComparison['status']): number =>
    comparison.sections.filter((section) => section.status === status).length;
  const lines = [
    `# Changes: ${comparison.baseTitle}`,
    '',
    `Compared with **${comparison.otherName}** on ${comparison.comparedOn}.`,
    '',
    `${count('changed')} changed, ${count('added')} added, ${count('removed')} removed, ${count('unchanged')} unchanged.`,
    '',
  ];
  for (const section of comparison.sections) {
    if (section.status === 'unchanged') {
      continue;
    }
    lines.push(`## ${section.title}`, '', section.summary, '');
    for (const change of section.changes) {
      lines.push(`### ${kindLabels[change.kind]}: ${change.title}`, '');
      if (change.before !== '') {
        lines.push(`- **Before:** ${change.before}`);
      }
      if (change.after !== '') {
        lines.push(`- **After:** ${change.after}`);
      }
      if (change.impact !== '') {
        lines.push(`- **Impact:** ${change.impact}`);
      }
      lines.push('');
    }
  }
  return `${lines.join('\n').trim()}\n`;
}

/**
 * Compares the document in this folder with another version of it. Sections are paired by heading and
 * compared as text first, so the model is asked only about sections whose text differs.
 */
export async function compareVersions(
  input: CompareInput,
  onProgress: (progress: ComposeProgress) => void,
): Promise<CompareResult> {
  beginSession();
  const manifest = JSON.parse(await readFile(join(input.folderPath, 'book-manifest.json'), 'utf8')) as unknown;
  const baseTitle = isRecord(manifest) && typeof manifest.title === 'string' ? manifest.title : '';
  const baseBytes = new Uint8Array(await readFile(join(input.folderPath, 'source.pdf')));
  const pairs = pairSections(await sectionsOf(baseBytes), await sectionsOf(input.otherBytes));
  const results = new Map<string, SectionComparison>();
  const settle = (pair: Pair, status: SectionComparison['status'], summary: string, changes: TechnicalChange[]): void => {
    results.set(pair.id, {
      title: pair.title,
      status,
      oldPages: pages(pair.before),
      newPages: pages(pair.after),
      summary,
      changes,
    });
  };
  const emit = await runSections(
    pairs,
    async (pair, slot) => {
      if (!pair.after) {
        settle(pair, 'removed', 'This section is not in the newer version.', []);
        return 'skipped';
      }
      if (pair.before && sameText(pair.before.text, pair.after.text)) {
        settle(pair, 'unchanged', 'No change.', []);
        return 'skipped';
      }
      const outcome = await askForJson(slot, input, comparePrompt(pair), (json) => {
        const read = readChanges(json);
        return typeof read === 'string' ? read : undefined;
      });
      if ('failure' in outcome) {
        if (outcome.failure === 'cancelled') {
          return 'cancelled';
        }
        settle(pair, 'failed', outcome.detail ?? 'This section could not be compared.', []);
        return 'failed';
      }
      const read = readChanges(outcome.json) as { summary: string; changes: TechnicalChange[] };
      const wordingOnly = pair.before !== undefined && read.changes.length === 0;
      settle(pair, pair.before ? (wordingOnly ? 'unchanged' : 'changed') : 'added', read.summary, read.changes);
      return 'done';
    },
    onProgress,
  );
  if (cancelWasRequested()) {
    return { progress: emit('cancelled') };
  }
  const comparison: Comparison = {
    schemaVersion: 1,
    baseTitle,
    otherName: input.otherName,
    comparedOn: process.env.BOOK_DISTILLER_TODAY ?? new Date().toISOString().slice(0, 10),
    sections: pairs.flatMap((pair) => results.get(pair.id) ?? []),
  };
  const stem = fileStem(input.otherName);
  await mkdir(join(input.folderPath, 'comparisons'), { recursive: true });
  await writeFile(
    join(input.folderPath, 'comparisons', `${stem}.json`),
    `${JSON.stringify(comparison, null, 2)}\n`,
    'utf8',
  );
  const reportPath = join(input.folderPath, 'comparisons', `${stem}.md`);
  await writeFile(reportPath, reportFor(comparison), 'utf8');
  return { progress: emit('done'), comparison, reportPath };
}
