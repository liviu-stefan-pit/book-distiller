import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord, loadBook, type ComposeInput, type ComposeProgress, type Target } from './compose';
import { beginSession, cancelWasRequested } from './heldAgent';
import { askForJson, runSections } from './sectionJobs';

export const findingSeverities = ['outdated', 'deprecated', 'risk', 'verify'] as const;
export type FindingSeverity = (typeof findingSeverities)[number];

export type Finding = {
  severity: FindingSeverity;
  title: string;
  // What the document says now, in a sentence.
  claim: string;
  page: number;
  // Why it no longer holds.
  reason: string;
  // What to write instead.
  suggestion: string;
};

export type SectionReview = {
  schemaVersion: 1;
  sectionId: string;
  title: string;
  pageStart: number;
  pageEnd: number;
  boardHash: string;
  reviewedOn: string;
  modelId: string;
  findings: Finding[];
};

export const severityLabels: Record<FindingSeverity, string> = {
  outdated: 'Outdated',
  deprecated: 'Deprecated',
  risk: 'Risk',
  verify: 'Verify',
};

function today(): string {
  return process.env.BOOK_DISTILLER_TODAY ?? new Date().toISOString().slice(0, 10);
}

function readFinding(value: unknown, pageStart: number, pageEnd: number): Finding | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const severity = findingSeverities.find((item) => item === value.severity);
  const text = (field: unknown): string => (typeof field === 'string' ? field.trim() : '');
  const title = text(value.title);
  const claim = text(value.claim);
  const reason = text(value.reason);
  const suggestion = text(value.suggestion);
  const page = value.page;
  if (!severity || title === '' || claim === '' || reason === '' || suggestion === '') {
    return undefined;
  }
  if (typeof page !== 'number' || !Number.isInteger(page) || page < pageStart || page > pageEnd) {
    return undefined;
  }
  return { severity, title, claim, page, reason, suggestion };
}

function readFindings(json: unknown, pageStart: number, pageEnd: number): Finding[] | string {
  if (!isRecord(json) || !Array.isArray(json.findings)) {
    return 'findings must be an array';
  }
  const findings: Finding[] = [];
  for (const item of json.findings) {
    const finding = readFinding(item, pageStart, pageEnd);
    if (!finding) {
      return `a finding needs severity, title, claim, reason, suggestion, and a page from ${pageStart} to ${pageEnd}`;
    }
    findings.push(finding);
  }
  return findings;
}

function readStoredReview(value: unknown): SectionReview | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.sectionId !== 'string') {
    return undefined;
  }
  const { pageStart, pageEnd } = value;
  if (typeof pageStart !== 'number' || typeof pageEnd !== 'number') {
    return undefined;
  }
  const findings = readFindings(value, pageStart, pageEnd);
  if (typeof findings === 'string') {
    return undefined;
  }
  return {
    schemaVersion: 1,
    sectionId: value.sectionId,
    title: typeof value.title === 'string' ? value.title : '',
    pageStart,
    pageEnd,
    boardHash: typeof value.boardHash === 'string' ? value.boardHash : '',
    reviewedOn: typeof value.reviewedOn === 'string' ? value.reviewedOn : '',
    modelId: typeof value.modelId === 'string' ? value.modelId : '',
    findings,
  };
}

async function loadReview(folderPath: string, sectionId: string): Promise<SectionReview | undefined> {
  try {
    const text = await readFile(join(folderPath, 'reviews', `${sectionId}.review.json`), 'utf8');
    return readStoredReview(JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

function reviewPrompt(target: Target): string {
  const specimen = JSON.stringify(
    {
      findings: [
        {
          severity: 'deprecated',
          title: 'placeholder title',
          claim: 'placeholder: what the document says',
          page: target.pageStart,
          reason: 'placeholder: why it no longer holds',
          suggestion: 'placeholder: what to write instead',
        },
      ],
    },
    null,
    2,
  );
  return [
    `Today is ${today()}. You are reviewing one section of a technical document for content that is no longer current.`,
    'The section is given as a board: the technical points, code, and figures taken from pages of the document. Use only the board below.',
    '',
    'Report a finding only for something a maintainer of this document should change:',
    '- outdated: a version, number, limit, default, product name, or procedure that has since changed.',
    '- deprecated: an API, command, flag, library, protocol, or technique that has been deprecated, removed, or replaced.',
    '- risk: advice that is now considered unsafe or insecure.',
    '- verify: something that has very likely changed, where you are not certain of the current state. Say what to check.',
    '',
    'Rules:',
    '- Do not report style, wording, or structure. Do not report content that is still correct.',
    '- Do not invent a version number, a date, or a citation. When you are not sure of the replacement, use verify.',
    '- claim states what the document says, in one sentence. reason states why it no longer holds. suggestion states what to write instead, concretely.',
    `- page is the PDF page the claim is on, from ${target.pageStart} to ${target.pageEnd}, as the board cites it.`,
    '- A section with nothing to change has an empty findings array. That is a good answer.',
    '',
    'Reply with only a JSON object of this shape:',
    '```json',
    specimen,
    '```',
    '',
    'Board:',
    '```json',
    target.boardText,
    '```',
  ].join('\n');
}

function reportFor(title: string, reviews: SectionReview[]): string {
  const total = reviews.reduce((sum, review) => sum + review.findings.length, 0);
  const lines = [
    `# Update review: ${title}`,
    '',
    `${total} ${total === 1 ? 'finding' : 'findings'} in ${reviews.length} ${reviews.length === 1 ? 'section' : 'sections'}. Reviewed ${today()}.`,
    '',
    'Each finding is a model judgement about what has changed since the document was written. Check it before you change the document.',
    '',
  ];
  for (const review of reviews) {
    if (review.findings.length === 0) {
      continue;
    }
    lines.push(`## ${review.title}`, '');
    for (const finding of review.findings) {
      lines.push(
        `### ${severityLabels[finding.severity]}: ${finding.title}`,
        '',
        `- **The document says** (page ${finding.page}): ${finding.claim}`,
        `- **Why it changed:** ${finding.reason}`,
        `- **Suggested update:** ${finding.suggestion}`,
        '',
      );
    }
  }
  if (total === 0) {
    lines.push('Nothing to update was found.', '');
  }
  return `${lines.join('\n').trim()}\n`;
}

/** Every stored review of a finished section, keyed by section id. A review of an older board is left out. */
export async function readReviews(folderPath: string): Promise<Record<string, SectionReview>> {
  const { targets } = await loadBook(folderPath);
  const reviews: Record<string, SectionReview> = {};
  for (const target of targets) {
    const review = await loadReview(folderPath, target.id);
    if (review && review.boardHash === target.boardHash) {
      reviews[target.id] = review;
    }
  }
  return reviews;
}

/**
 * Asks the model, section by section, what in the document is no longer current. A section whose board
 * has not changed since its last review is not asked again. Writes `update-review.md` when it finishes.
 */
export async function reviewDocument(
  input: ComposeInput,
  onProgress: (progress: ComposeProgress) => void,
): Promise<ComposeProgress> {
  beginSession();
  const { title, targets } = await loadBook(input.folderPath);
  const emit = await runSections(
    targets,
    async (target, slot) => {
      const stored = await loadReview(input.folderPath, target.id);
      if (stored && stored.boardHash === target.boardHash) {
        return 'skipped';
      }
      const outcome = await askForJson(slot, input, reviewPrompt(target), (json) => {
        const findings = readFindings(json, target.pageStart, target.pageEnd);
        return typeof findings === 'string' ? findings : undefined;
      });
      if ('failure' in outcome) {
        return outcome.failure === 'cancelled' ? 'cancelled' : 'failed';
      }
      const review: SectionReview = {
        schemaVersion: 1,
        sectionId: target.id,
        title: target.title,
        pageStart: target.pageStart,
        pageEnd: target.pageEnd,
        boardHash: target.boardHash,
        reviewedOn: today(),
        modelId: input.modelId,
        findings: readFindings(outcome.json, target.pageStart, target.pageEnd) as Finding[],
      };
      await mkdir(join(input.folderPath, 'reviews'), { recursive: true });
      await writeFile(
        join(input.folderPath, 'reviews', `${target.id}.review.json`),
        `${JSON.stringify(review, null, 2)}\n`,
        'utf8',
      );
      return 'done';
    },
    onProgress,
  );
  if (cancelWasRequested()) {
    return emit('cancelled');
  }
  const reviews = Object.values(await readReviews(input.folderPath));
  if (reviews.length > 0) {
    await writeFile(join(input.folderPath, 'update-review.md'), reportFor(title, reviews), 'utf8');
  }
  return emit('done');
}
