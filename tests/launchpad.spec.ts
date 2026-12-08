import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const electronPath = require('electron') as string;

async function launchApp(
  extraEnv: Record<string, string> = {},
): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [path.join(process.cwd(), 'out/main/index.js')],
    env: { ...process.env, ...extraEnv } as Record<string, string>,
  });
  const window = await app.firstWindow();
  return { app, window };
}

async function dropPdf(window: Page, pdfPath: string, fileName: string): Promise<void> {
  const bytes = await readFile(pdfPath);
  await window.evaluate(
    ({ base64, name }) => {
      const binary = atob(base64);
      const data = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        data[index] = binary.charCodeAt(index);
      }
      const file = new File([data], name, { type: 'application/pdf' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const target = [...document.querySelectorAll('body *')].find((element) => element.textContent === 'Drop a document');
      if (!target) {
        throw new Error('missing drop target');
      }
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    },
    { base64: bytes.toString('base64'), name: fileName },
  );
}

test('the drop target is a tall well', async () => {
  const { app, window } = await launchApp();
  try {
    await expect(window.getByText('Drop a document')).toBeVisible();
    const height = await window.evaluate(() => {
      const label = [...document.querySelectorAll('body *')].find((element) => element.textContent === 'Drop a document');
      const target = label?.closest('.drop') ?? null;
      if (!target) {
        throw new Error('missing drop target');
      }
      return target.getBoundingClientRect().height;
    });
    expect(height).toBeGreaterThanOrEqual(160);
  } finally {
    await app.close();
  }
});

test('dropping the booklet shows its title and page count', async () => {
  const { app, window } = await launchApp();
  try {
    await expect(window.getByText('Drop a document')).toBeVisible();
    await dropPdf(window, path.join(process.cwd(), 'fixtures/booklet.pdf'), 'booklet.pdf');
    await expect(window.getByText('Distiller Booklet')).toBeVisible();
    await expect(window.getByText('4 pages')).toBeVisible();
    await expect(window).toHaveTitle('Distiller Booklet');
  } finally {
    await app.close();
  }
});

test('an empty launchpad asks for a PDF and keeps Start off', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'book-distiller-'));
  const userData = path.join(dir, 'user-data');
  await mkdir(userData);
  const { app, window } = await launchApp({
    BOOK_DISTILLER_VAULT: 'memory',
    BOOK_DISTILLER_USER_DATA: userData,
  });
  try {
    await expect(window.getByText('Drop a document')).toBeVisible();
    await expect(window.getByText('Choose a document.', { exact: true })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Start' })).toBeDisabled();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a PDF with too little text says so and does not ask for a PDF', async () => {
  const { app, window } = await launchApp();
  try {
    await expect(window.getByText('Drop a document')).toBeVisible();
    await dropPdf(window, path.join(process.cwd(), 'fixtures/mostly-page-numbers.pdf'), 'mostly-page-numbers.pdf');
    await expect(window.getByText('This PDF has too little text to read.', { exact: true })).toBeVisible();
    await expect(window.getByText('This file is incompatible.')).toHaveCount(0);
    await expect(window.getByText('Choose a document.', { exact: true })).toHaveCount(0);
    await expect(window.getByText('Scanned Notes')).toHaveCount(0);
    await expect(window.getByText(/\d+ pages?/)).toHaveCount(0);
    await expect(window).toHaveTitle('Doc Distiller');
  } finally {
    await app.close();
  }
});

test('an accepted PDF with no title shows the file name', async () => {
  const { app, window } = await launchApp();
  try {
    await expect(window.getByText('Drop a document')).toBeVisible();
    await dropPdf(window, path.join(process.cwd(), 'fixtures/untitled.pdf'), 'untitled.pdf');
    await expect(window.getByText('untitled.pdf')).toBeVisible();
    await expect(window.getByText('1 page')).toBeVisible();
    await expect(window).toHaveTitle('untitled.pdf');
  } finally {
    await app.close();
  }
});

test('choosing the booklet shows its title and page count', async () => {
  const { app, window } = await launchApp();
  try {
    await expect(window.getByText('Choose a file', { exact: true })).toBeVisible();
    await window.locator('input[type=file]').setInputFiles(path.join(process.cwd(), 'fixtures/booklet.pdf'));
    await expect(window.getByText('Distiller Booklet')).toBeVisible();
    await expect(window.getByText('4 pages')).toBeVisible();
    await expect(window).toHaveTitle('Distiller Booklet');
  } finally {
    await app.close();
  }
});

test('starting the app opens one English drop zone', async () => {
  const { app, window } = await launchApp();
  try {
    expect(app.windows()).toHaveLength(1);
    await expect(window.locator('html')).toHaveAttribute('lang', 'en');
    await expect(window).toHaveTitle('Doc Distiller');
    await expect(window.getByText('Drop a document')).toBeVisible();
    await expect(window.getByText('Choose a file', { exact: true })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Start' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Settings' })).toBeVisible();
    await expect(window.getByLabel('API key')).toHaveCount(0);
    await expect(window.getByRole('combobox', { name: 'Model' })).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'Choose a folder' })).toHaveCount(0);
    await expect(window.getByRole('region', { name: 'Viewer' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});
