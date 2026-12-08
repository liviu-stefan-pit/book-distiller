import { app, safeStorage } from 'electron';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  parseCatalogBody,
  parseModelList,
  parseSavedParams,
  resolveSelection,
  type CatalogModel,
  type ModelParameterValue,
  type ModelSelection,
} from '../modelSelection';

export type SaveKeyResult =
  | { status: 'saved'; models: CatalogModel[]; modelId: string; modelParams: ModelParameterValue[] }
  | { status: 'error'; message: string };

export type Session = {
  hasKey: boolean;
  models: CatalogModel[];
  modelId: string;
  modelParams: ModelParameterValue[];
  folderPath: string;
};

type Settings = {
  models: CatalogModel[];
  modelId: string;
  modelParams: ModelParameterValue[];
  folderPath: string;
};

const defaultModelId = 'claude-opus-5-5';
let settingsChain = Promise.resolve();

export async function saveApiKey(apiKey: string): Promise<SaveKeyResult> {
  const listed = await listCatalog(apiKey);
  if ('message' in listed) {
    return { status: 'error', message: listed.message };
  }
  const previous = await storedKey();
  let saved: Settings;
  try {
    await storeKey(apiKey);
    saved = await updateSettings((settings) => {
      settings.models = listed.models;
      reconcile(settings);
    });
  } catch {
    if (previous === undefined) {
      await removeStoredKey();
    } else {
      await storeKey(previous);
    }
    return { status: 'error', message: 'The key could not be saved.' };
  }
  return { status: 'saved', models: saved.models, modelId: saved.modelId, modelParams: saved.modelParams };
}

export async function forgetApiKey(): Promise<void> {
  await removeStoredKey();
  await updateSettings((settings) => {
    settings.models = [];
    settings.modelId = '';
    settings.modelParams = [];
  });
}

/** Saves the model and its params together. Returns what was kept after checking the catalog. */
export async function rememberModel(modelId: string, modelParams: ModelParameterValue[]): Promise<ModelSelection> {
  const saved = await updateSettings((settings) => {
    const selection = resolveSelection(settings.models, modelId, Array.isArray(modelParams) ? modelParams : []);
    settings.modelId = selection.modelId;
    settings.modelParams = selection.modelParams;
  });
  return { modelId: saved.modelId, modelParams: saved.modelParams };
}

/** Keeps the saved model and params only as far as the catalog allows them. */
function reconcile(settings: Settings): void {
  if (settings.modelId === '' && settings.models.some((model) => model.id === defaultModelId)) {
    settings.modelId = defaultModelId;
  }
  const selection = resolveSelection(settings.models, settings.modelId, settings.modelParams);
  settings.modelId = selection.modelId;
  settings.modelParams = selection.modelParams;
}

export async function rememberFolder(folderPath: string): Promise<void> {
  await updateSettings((settings) => {
    settings.folderPath = folderPath;
  });
}

export async function loadSession(): Promise<Session> {
  if (process.env.BOOK_DISTILLER_SESSION === 'fail') {
    throw new Error('The saved key could not be read.');
  }
  const delay = Number(process.env.BOOK_DISTILLER_SESSION_DELAY_MS);
  if (Number.isInteger(delay) && delay >= 0) {
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  const settings = await readSettings();
  const hasKey = await keyIsStored();
  if (!hasKey) {
    return { hasKey: false, models: [], modelId: '', modelParams: [], folderPath: settings.folderPath };
  }
  const fresh = await refreshedCatalog();
  let current: Settings;
  try {
    current = await updateSettings(
      (next) => {
        if (fresh) {
          next.models = fresh;
        }
        reconcile(next);
      },
      { skipUnchanged: true },
    );
  } catch {
    // A launch must still work when the reconciled selection cannot be written.
    current = { ...settings, models: fresh ?? settings.models };
    reconcile(current);
  }
  return {
    hasKey: true,
    models: current.models,
    modelId: current.modelId,
    modelParams: current.modelParams,
    folderPath: current.folderPath,
  };
}

/** The live catalog for the stored key, or undefined when it cannot be had. The cached catalog then stays. */
async function refreshedCatalog(): Promise<CatalogModel[] | undefined> {
  try {
    const listed = await listCatalog(await readApiKey());
    return 'models' in listed ? listed.models : undefined;
  } catch {
    return undefined;
  }
}

async function listCatalog(apiKey: string): Promise<{ models: CatalogModel[] } | { message: string }> {
  const catalogFile = process.env.BOOK_DISTILLER_CATALOG_FILE;
  if (catalogFile) {
    try {
      const body = JSON.parse(await readFile(catalogFile, 'utf8')) as { error?: unknown };
      if (typeof body === 'object' && body !== null && typeof body.error === 'string') {
        return { message: body.error };
      }
      const models = parseCatalogBody(body);
      if (!models) {
        return { message: 'The key could not be saved.' };
      }
      return { models };
    } catch {
      return { message: 'The key could not be saved.' };
    }
  }
  try {
    const { listClaudeModels } = await import('./claudeAgent');
    const models = await listClaudeModels(apiKey);
    if (models.length === 0) {
      return { message: 'This API key has no model that can read pages.' };
    }
    return { models };
  } catch (error) {
    const { describeApiError } = await import('./claudeAgent');
    return { message: describeApiError(error) };
  }
}

async function storeKey(apiKey: string): Promise<void> {
  if (process.env.BOOK_DISTILLER_VAULT === 'memory') {
    await mkdir(app.getPath('userData'), { recursive: true });
    await writeFile(memoryVaultPath(), JSON.stringify({ key: apiKey }), 'utf8');
    return;
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('The key could not be saved.');
  }
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(keyPath(), safeStorage.encryptString(apiKey));
}

export async function readApiKey(): Promise<string> {
  if (process.env.BOOK_DISTILLER_VAULT === 'memory') {
    const body = JSON.parse(await readFile(memoryVaultPath(), 'utf8')) as { key?: unknown };
    if (typeof body.key !== 'string' || body.key === '') {
      throw new Error('The key could not be read.');
    }
    return body.key;
  }
  let key = '';
  try {
    key = safeStorage.decryptString(await readFile(keyPath()));
  } catch {
    key = '';
  }
  if (key === '') {
    throw new Error('The key could not be read.');
  }
  return key;
}

async function keyIsStored(): Promise<boolean> {
  if (process.env.BOOK_DISTILLER_VAULT === 'memory') {
    try {
      const body = JSON.parse(await readFile(memoryVaultPath(), 'utf8')) as { key?: unknown };
      return typeof body.key === 'string' && body.key !== '';
    } catch {
      return false;
    }
  }
  try {
    await access(keyPath());
    return true;
  } catch {
    return false;
  }
}

// The key is encrypted with the operating system's per-user protection (DPAPI on Windows).
function keyPath(): string {
  return join(app.getPath('userData'), 'api-key.bin');
}

function memoryVaultPath(): string {
  return join(app.getPath('userData'), 'memory-vault.json');
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

async function readSettings(): Promise<Settings> {
  try {
    const body = JSON.parse(await readFile(settingsPath(), 'utf8')) as {
      models?: unknown;
      modelIds?: unknown;
      modelId?: unknown;
      modelParams?: unknown;
      folderPath?: unknown;
    };
    // Older files only have modelIds, which are models without parameters.
    const models = parseModelList(body.models) ?? parseModelList(body.modelIds) ?? [];
    return {
      models,
      modelId: typeof body.modelId === 'string' ? body.modelId : '',
      modelParams: parseSavedParams(body.modelParams),
      folderPath: typeof body.folderPath === 'string' ? body.folderPath : '',
    };
  } catch {
    return { models: [], modelId: '', modelParams: [], folderPath: '' };
  }
}

async function writeSettings(settings: Settings): Promise<void> {
  if (process.env.BOOK_DISTILLER_SETTINGS_FAIL === '1') {
    delete process.env.BOOK_DISTILLER_SETTINGS_FAIL;
    throw new Error('The key could not be saved.');
  }
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(settingsPath(), JSON.stringify(settings), 'utf8');
}

async function storedKey(): Promise<string | undefined> {
  if (process.env.BOOK_DISTILLER_VAULT === 'memory') {
    try {
      const body = JSON.parse(await readFile(memoryVaultPath(), 'utf8')) as { key?: unknown };
      if (typeof body.key === 'string' && body.key !== '') {
        return body.key;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }
  if (!(await keyIsStored())) {
    return undefined;
  }
  return readApiKey();
}

async function removeStoredKey(): Promise<void> {
  if (process.env.BOOK_DISTILLER_VAULT === 'memory') {
    await rm(memoryVaultPath(), { force: true });
    return;
  }
  await rm(keyPath(), { force: true });
}

function updateSettings(
  change: (settings: Settings) => void,
  options: { skipUnchanged?: boolean } = {},
): Promise<Settings> {
  const run = settingsChain.then(async (): Promise<Settings> => {
    const settings = await readSettings();
    const before = JSON.stringify(settings);
    change(settings);
    if (!options.skipUnchanged || JSON.stringify(settings) !== before) {
      await writeSettings(settings);
    }
    return settings;
  });
  settingsChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
