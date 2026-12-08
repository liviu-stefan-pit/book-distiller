import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { access, appendFile, readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { chooseExistingBook, chooseOutputFolder, resolveBookFolder } from './bookFolder';
import { composedPdfReady } from './bookManifest';
import { composeBook, type ComposeInput } from './compose';
import { forgetApiKey, loadSession, rememberFolder, rememberModel, saveApiKey } from './apiKey';
import { distillQueue, openBook, redoSlice, requestCancel, writeChecks, type DistillInput } from './distill';
import { disposeAgent, hasHeldState, onTokenTotal } from './heldAgent';
import { compareVersions, type CompareInput } from './compare';
import { exportDocument, type ExportFormat } from './exportDocument';
import { importDocument } from './importDocument';
import { inspectPdf } from './inspectPdf';
import type { ModelParameterValue } from '../modelSelection';
import { readReviews, reviewDocument } from './review';
import { slicePdf } from './slicePdf';

const noComposedPdf = 'This project has no composed PDF.';

async function openComposedPdf(folderPath: string): Promise<string> {
  const pdfPath = join(folderPath, 'composed.pdf');
  let fileExists = false;
  try {
    await access(pdfPath);
    fileExists = true;
  } catch {
    fileExists = false;
  }
  let manifestText: string;
  try {
    manifestText = await readFile(join(folderPath, 'book-manifest.json'), 'utf8');
  } catch {
    return noComposedPdf;
  }
  if (!composedPdfReady(manifestText, fileExists)) {
    return noComposedPdf;
  }
  const openLog = process.env.BOOK_DISTILLER_OPEN_LOG;
  if (openLog) {
    await appendFile(openLog, `${pdfPath}\n`, 'utf8');
    return '';
  }
  return shell.openPath(pdfPath);
}

// Shows a file the app wrote, selected in its folder. Only a file inside the document folder is shown.
async function revealFile(folderPath: string, filePath: string): Promise<void> {
  const root = resolve(folderPath);
  const target = resolve(filePath);
  if (typeof folderPath !== 'string' || folderPath === '' || !target.startsWith(`${root}${sep}`)) {
    return;
  }
  const openLog = process.env.BOOK_DISTILLER_OPEN_LOG;
  if (openLog) {
    await appendFile(openLog, `${target}\n`, 'utf8');
    return;
  }
  shell.showItemInFolder(target);
}

// The window shows a board figure from the book folder; the data URL never goes back into a board file.
async function readFigure(folderPath: string, file: string): Promise<string> {
  if (typeof folderPath !== 'string' || typeof file !== 'string' || !/^figures\/[^/\\]+\.jpg$/.test(file)) {
    return '';
  }
  try {
    const jpeg = await readFile(join(folderPath, file));
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    return '';
  }
}

const sectionIdShape = /^[a-z0-9-]+$/;

// Section ids become file names in the document folder, so nothing shaped like a path gets through.
function checkedInput<T extends { folderPath: string; slices?: Array<{ id: string }> }>(input: T): T {
  if (typeof input?.folderPath !== 'string' || input.folderPath === '') {
    throw new Error('No document folder was given.');
  }
  for (const slice of input.slices ?? []) {
    if (typeof slice?.id !== 'string' || !sectionIdShape.test(slice.id)) {
      throw new Error('A section id is not valid.');
    }
  }
  return input;
}

let jobTail: Promise<void> = Promise.resolve();

function oneJob<T>(run: () => Promise<T>): Promise<T> {
  const next = jobTail.then(run, run);
  jobTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const userData = process.env.BOOK_DISTILLER_USER_DATA;
if (userData) {
  app.setPath('userData', userData);
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 960,
    height: 720,
    backgroundColor: '#131314',
    roundedCorners: true,
    frame: false,
    thickFrame: true,
    resizable: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const tellMaximized = (maximized: boolean): void => {
    window.webContents.send('window-maximized', maximized);
  };
  window.on('maximize', () => tellMaximized(true));
  window.on('unmaximize', () => tellMaximized(false));

  // The window only ever shows the app's own page. Links and pop-ups go nowhere.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
}

void app.whenReady().then(() => {
  onTokenTotal((total) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send('token-total', total);
    }
  });
  ipcMain.handle('inspect-pdf', (_event, data: Uint8Array, fileName: string) => inspectPdf(data, fileName));
  ipcMain.handle('import-document', (_event, data: Uint8Array, fileName: string, filePath: string) =>
    importDocument(data, String(fileName), typeof filePath === 'string' ? filePath : ''),
  );
  ipcMain.handle('slice-pdf', (_event, data: Uint8Array) => slicePdf(data));
  ipcMain.handle('choose-folder', async () => {
    const choice = await chooseOutputFolder();
    if (choice.status === 'chosen') {
      await rememberFolder(choice.folderPath);
    } else if (choice.status === 'refused') {
      await rememberFolder('');
    }
    return choice;
  });
  ipcMain.handle('choose-book', () => chooseExistingBook());
  ipcMain.handle('resolve-book-folder', (_event, outputPath: string, pdfPath: string, title: string) =>
    resolveBookFolder(outputPath, pdfPath, title),
  );
  ipcMain.handle('save-key', async (_event, apiKey: string) => {
    const result = await saveApiKey(apiKey);
    if (result.status === 'saved') {
      await disposeAgent('key');
    }
    return result;
  });
  ipcMain.handle('forget-key', async () => {
    await forgetApiKey();
    await disposeAgent('key');
  });
  ipcMain.handle('session', () => loadSession());
  ipcMain.handle('choose-model', (_event, modelId: string, modelParams: ModelParameterValue[]) =>
    rememberModel(modelId, modelParams),
  );
  ipcMain.handle('open-book', (_event, folderPath: string) => openBook(folderPath));
  ipcMain.handle(
    'set-checks',
    (_event, folderPath: string, checks: Array<{ id: string; checked: boolean }>) =>
      writeChecks(folderPath, checks),
  );
  ipcMain.handle('redo', (_event, input: DistillInput, sectionId: string, _runId: number) =>
    oneJob(() => redoSlice(checkedInput(input), sectionId)),
  );
  ipcMain.handle('distill', (event, input: DistillInput, runId: number) =>
    oneJob(() =>
      distillQueue(checkedInput(input), (slices) => {
        event.sender.send('distill-progress', runId, slices);
      }),
    ),
  );
  ipcMain.handle('compose', (event, input: ComposeInput, runId: number) =>
    oneJob(() =>
      composeBook(checkedInput(input), (progress) => {
        event.sender.send('compose-progress', runId, progress);
      }),
    ),
  );
  ipcMain.handle('review', (event, input: ComposeInput, runId: number) =>
    oneJob(() =>
      reviewDocument(checkedInput(input), (progress) => {
        event.sender.send('compose-progress', runId, progress);
      }),
    ),
  );
  ipcMain.handle('read-reviews', (_event, folderPath: string) => readReviews(String(folderPath)));
  ipcMain.handle('compare', (event, input: CompareInput, runId: number) =>
    oneJob(() =>
      compareVersions(checkedInput(input), (progress) => {
        event.sender.send('compose-progress', runId, progress);
      }),
    ),
  );
  ipcMain.handle('export-document', (_event, folderPath: string, format: ExportFormat) =>
    oneJob(() => exportDocument(String(folderPath), format)),
  );
  ipcMain.handle('reveal-file', (_event, folderPath: string, filePath: string) =>
    revealFile(folderPath, String(filePath)),
  );
  ipcMain.handle('open-composed-pdf', (_event, folderPath: string) => openComposedPdf(folderPath));
  ipcMain.handle('read-figure', (_event, folderPath: string, file: string) => readFigure(folderPath, file));
  ipcMain.handle('cancel-distill', () => requestCancel());
  ipcMain.on('window-minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on('window-toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      return;
    }
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });
  ipcMain.on('window-close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

let quitDisposed = false;

app.on('before-quit', (event) => {
  if (quitDisposed || !hasHeldState()) {
    return;
  }
  event.preventDefault();
  quitDisposed = true;
  const settled = Promise.race([
    disposeAgent('quit'),
    new Promise<void>((resolve) => setTimeout(resolve, 5000)),
  ]);
  void settled.finally(() => app.quit());
});
