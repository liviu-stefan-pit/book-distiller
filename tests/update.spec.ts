import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchReady, numberedRuleBoard } from './boardLaunch';

function listingBoard(): unknown {
  return {
    schemaVersion: 1,
    sectionId: 'a-listing',
    sectionTitle: 'A listing',
    pageStart: 3,
    pageEnd: 4,
    points: [
      {
        kind: 'mechanics',
        title: 'The log write comes first',
        explanation: 'The append to the log happens before the memory table is changed.',
        page: 3,
      },
    ],
    code: [
      {
        title: 'Write path',
        language: 'rust',
        page: 3,
        source: 'wal.append(key, val)?;\nmem.put(key, val);',
        notes: [{ lines: '1', why: 'The log write can fail.' }],
      },
    ],
  };
}

const finding = {
  severity: 'deprecated',
  title: 'Single-node flush is no longer enough',
  claim: 'A write is durable once the log is on disk.',
  page: 2,
  reason: 'Current deployments also wait for a replica.',
  suggestion: 'Say that the write waits for the log and one replica.',
};

const changed = {
  summary: 'The rule now also waits for two replicas.',
  changes: [
    {
      kind: 'changed',
      title: 'Durability rule',
      before: 'Flush the log before changing memory.',
      after: 'Flush the log and wait for two replicas before changing memory.',
      impact: 'Writers must wait for replication.',
    },
  ],
};

const added = {
  summary: 'A new section on crash recovery.',
  changes: [
    { kind: 'added', title: 'Replay from the last checkpoint', before: '', after: 'Replay stops at a bad checksum.', impact: '' },
  ],
};

async function distilled(
  dir: string,
  script: Record<string, unknown>,
): Promise<{ app: ElectronApplication; window: Page; folder: string; openLog: string }> {
  const agent = path.join(dir, 'agent.json');
  const openLog = path.join(dir, 'open.log');
  await writeFile(
    agent,
    JSON.stringify({
      sectionReplies: {
        'a-numbered-rule': JSON.stringify(numberedRuleBoard()),
        'a-listing': JSON.stringify(listingBoard()),
      },
      ...script,
    }),
  );
  const launched = await launchReady(dir, {
    BOOK_DISTILLER_STANDIN_AGENT: agent,
    BOOK_DISTILLER_OPEN_LOG: openLog,
    BOOK_DISTILLER_TODAY: '2026-12-08',
  });
  await launched.window.getByRole('button', { name: 'Confirm' }).click();
  const viewer = launched.window.getByRole('region', { name: 'Viewer' });
  await expect(viewer.getByText('done')).toHaveCount(2);
  return { ...launched, openLog };
}

test('Review lists what is out of date on the section and writes the report', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-update-'));
  const { app, window, folder } = await distilled(dir, {
    promptReplies: [
      {
        contains: 'reviewing one section',
        reply: [JSON.stringify({ findings: [finding] }), JSON.stringify({ findings: [] })],
      },
    ],
  });
  try {
    await window.getByRole('button', { name: 'Review', exact: true }).click();
    const sheet = window.getByRole('dialog', { name: 'Review' });
    await expect(sheet.getByText('1 finding in 1 section.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);

    const viewer = window.getByRole('region', { name: 'Viewer' });
    await expect(viewer.getByText('1 to update')).toBeVisible();
    await viewer.getByRole('button', { name: 'A numbered rule' }).click();
    const panel = viewer.getByRole('region', { name: 'Update review' });
    await expect(panel.getByText('Single-node flush is no longer enough')).toBeVisible();
    await expect(panel.getByText('Say that the write waits for the log and one replica.')).toBeVisible();
    await viewer.getByRole('button', { name: 'A listing' }).click();
    await expect(viewer.getByText('Nothing to update was found in this section.')).toBeVisible();

    const report = await readFile(path.join(folder, 'update-review.md'), 'utf8');
    expect(report).toContain('1 finding in 2 sections. Reviewed 2026-12-08.');
    expect(report).toContain('### Deprecated: Single-node flush is no longer enough');
    const stored = JSON.parse(
      await readFile(path.join(folder, 'reviews', 'a-numbered-rule.review.json'), 'utf8'),
    ) as { findings: unknown[]; modelId: string };
    expect(stored.findings).toHaveLength(1);
    expect(stored.modelId).toBe('north-model');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a second Review asks nothing about a section whose board has not changed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-update-'));
  const events = path.join(dir, 'events.jsonl');
  process.env.BOOK_DISTILLER_AGENT_EVENTS = events;
  const { app, window } = await distilled(dir, {
    promptReplies: [{ contains: 'reviewing one section', reply: JSON.stringify({ findings: [] }) }],
  });
  delete process.env.BOOK_DISTILLER_AGENT_EVENTS;
  const sends = async (): Promise<number> =>
    (await readFile(events, 'utf8')).split('\n').filter((line) => line.includes('"event":"send"')).length;
  try {
    const sheet = window.getByRole('dialog', { name: 'Review' });
    await window.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(sheet.getByText('Nothing to update was found.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).click();
    const after = await sends();
    expect(after).toBe(4);
    await window.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(sheet.getByText('Nothing to update was found.')).toBeVisible();
    expect(await sends()).toBe(after);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a review reply with a page outside the section is asked again, then the section fails', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-update-'));
  const outside = JSON.stringify({ findings: [{ ...finding, page: 9 }] });
  const { app, window, folder } = await distilled(dir, {
    promptReplies: [
      { contains: 'reviewing one section', reply: [outside, outside, JSON.stringify({ findings: [] })] },
    ],
  });
  try {
    await window.getByRole('button', { name: 'Review', exact: true }).click();
    const sheet = window.getByRole('dialog', { name: 'Review' });
    await expect(sheet.getByText('Failed')).toBeVisible();
    await expect(sheet.getByText('Nothing to update was found.')).toBeVisible();
    await expect(readFile(path.join(folder, 'reviews', 'a-numbered-rule.review.json'), 'utf8')).rejects.toThrow();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Export writes Markdown, a web page and a Word file with the review findings', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-update-'));
  const { app, window, folder, openLog } = await distilled(dir, {
    promptReplies: [
      {
        contains: 'reviewing one section',
        reply: [JSON.stringify({ findings: [finding] }), JSON.stringify({ findings: [] })],
      },
    ],
  });
  try {
    await window.getByRole('button', { name: 'Review', exact: true }).click();
    const sheet = window.getByRole('dialog', { name: 'Review' });
    await expect(sheet.getByText('1 finding in 1 section.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).click();

    const exportAs = async (item: string): Promise<void> => {
      await window.getByRole('button', { name: 'Export' }).click();
      await window.getByRole('menuitem', { name: item }).click();
      await expect(window.getByText('Exported.')).toBeVisible();
    };

    await exportAs('Markdown');
    const markdown = await readFile(path.join(folder, 'Distiller Booklet.md'), 'utf8');
    expect(markdown).toContain('# Distiller Booklet');
    expect(markdown).toContain('## A numbered rule');
    expect(markdown).toContain('**Flush the log before memory** (page 2)');
    expect(markdown).toContain('> **Deprecated: Single-node flush is no longer enough (page 2)**');
    expect(markdown).toContain('```rust\nwal.append(key, val)?;\nmem.put(key, val);\n```');

    await window.getByRole('button', { name: 'Show in folder' }).click();
    await expect.poll(async () => readFile(openLog, 'utf8').catch(() => '')).toContain('Distiller Booklet.md');
    await window.getByRole('button', { name: 'Dismiss' }).click();

    await exportAs('Web page');
    const html = await readFile(path.join(folder, 'Distiller Booklet.html'), 'utf8');
    expect(html).toContain('<h2>A listing</h2>');
    expect(html).toContain('wal.append(key, val)?;');

    await exportAs('Word');
    const word = await readFile(path.join(folder, 'Distiller Booklet.docx'));
    expect(word.subarray(0, 2).toString('latin1')).toBe('PK');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Compare asks only about the sections whose text differs and writes the change report', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-update-'));
  const events = path.join(dir, 'events.jsonl');
  process.env.BOOK_DISTILLER_AGENT_EVENTS = events;
  const { app, window, folder } = await distilled(dir, {
    promptReplies: [
      { contains: 'comparing two versions', reply: [JSON.stringify(changed), JSON.stringify(added)] },
    ],
  });
  delete process.env.BOOK_DISTILLER_AGENT_EVENTS;
  try {
    await window
      .getByLabel('Other version')
      .setInputFiles(path.join(process.cwd(), 'fixtures/booklet-v2.pdf'));
    const sheet = window.getByRole('dialog', { name: 'Compare' });
    await expect(sheet.getByText('1 changed · 1 added · 0 removed · 2 unchanged')).toBeVisible();
    await expect(sheet.getByText('Durability rule')).toBeVisible();
    await expect(sheet.getByText('Flush the log and wait for two replicas before changing memory.')).toBeVisible();
    await expect(sheet.getByText('Replay from the last checkpoint')).toBeVisible();
    await expect(sheet.getByText('Preface')).toHaveCount(0);

    const compares = (await readFile(events, 'utf8'))
      .split('\n')
      .filter((line) => line.includes('comparing two versions')).length;
    expect(compares).toBe(2);

    const report = await readFile(path.join(folder, 'comparisons', 'booklet-v2.md'), 'utf8');
    expect(report).toContain('Compared with **booklet-v2.pdf** on 2026-12-08.');
    expect(report).toContain('### Changed: Durability rule');
    expect(report).toContain('## Recovery');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
