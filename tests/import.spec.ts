import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';

const require = createRequire(import.meta.url);
const electronPath = require('electron') as string;

async function launchApp(): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [path.join(process.cwd(), 'out/main/index.js')],
    env: { ...process.env } as Record<string, string>,
  });
  return { app, window: await app.firstWindow() };
}

const filler =
  'The service keeps one write-ahead log per shard, and a write is acknowledged only after the log record is on disk.';

test('a Markdown file is laid out as pages and takes its title from the first heading', async () => {
  const { app, window } = await launchApp();
  try {
    await window.locator('input[type=file]').setInputFiles(path.join(process.cwd(), 'fixtures/runbook.md'));
    await expect(window.getByText('Deploy Runbook', { exact: true })).toBeVisible();
    await expect(window.getByText(/^\d+ pages?$/)).toBeVisible();
    await expect(window).toHaveTitle('Deploy Runbook');
  } finally {
    await app.close();
  }
});

test('a Word file is accepted', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-import-test-'));
  const { app, window } = await launchApp();
  try {
    const file = path.join(dir, 'storage-notes.docx');
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({ text: 'Storage Notes', heading: HeadingLevel.HEADING_1 }),
            new Paragraph(filler),
            new Paragraph({ text: 'Recovery', heading: HeadingLevel.HEADING_2 }),
            new Paragraph(filler),
          ],
        },
      ],
    });
    await writeFile(file, await Packer.toBuffer(doc));
    await window.locator('input[type=file]').setInputFiles(file);
    await expect(window.getByText('Storage Notes', { exact: true })).toBeVisible();
    await expect(window.getByText('1 page')).toBeVisible();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a file that is not a document is refused with the supported types', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-import-test-'));
  const { app, window } = await launchApp();
  try {
    const file = path.join(dir, 'archive.zip');
    await writeFile(file, 'PK not a document');
    await window.locator('input[type=file]').setInputFiles(file);
    await expect(window.getByText(/This file type is not supported/)).toBeVisible();
    await expect(window.getByRole('button', { name: 'Start' })).toBeDisabled();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a broken PDF is refused instead of failing silently', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-import-test-'));
  const { app, window } = await launchApp();
  try {
    const file = path.join(dir, 'broken.pdf');
    await writeFile(file, '%PDF-1.7 this is not a real pdf');
    await window.locator('input[type=file]').setInputFiles(file);
    await expect(window.getByText('This PDF could not be opened.')).toBeVisible();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
