import { _electron as electron } from '@playwright/test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(path.join(process.cwd(), 'x.js'));
const out = process.argv[2];
const dir = await mkdtemp(path.join(tmpdir(), 'shots-'));
const userData = path.join(dir, 'ud'); const output = path.join(dir, 'out');
await mkdir(userData); await mkdir(output);
const catalog = path.join(dir, 'catalog.json');
await writeFile(catalog, JSON.stringify({ models: [{ id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', parameters: [{ id: 'effort', displayName: 'Effort', values: [{ value: 'low', displayName: 'Low' }, { value: 'medium', displayName: 'Medium' }, { value: 'high', displayName: 'High' }] }], variants: [{ params: [{ id: 'effort', value: 'high' }], displayName: '', isDefault: true }] }, { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', parameters: [], variants: [] }] }));
const board = (id, title, page) => JSON.stringify({ schemaVersion: 1, sectionId: id, sectionTitle: title, pageStart: page, pageEnd: page,
  points: [
    { kind: 'must-remember', title: 'Flush the log before memory', explanation: 'A write is durable only after the log record is on disk. Use `fsync` on the log file before the in-memory table is changed.', page, example: { text: 'During the outage the log still held the write, and memory did not.', page } },
    { kind: 'mechanics', title: 'Group commit batches syncs', explanation: 'Writers that arrive within 2 ms share one sync, which trades a little latency for much higher throughput.', page },
    { kind: 'useful-later', title: 'Checksums per record', explanation: 'Each record carries a CRC32 so a torn write is detected at recovery.', page },
  ],
  code: [{ title: 'Write path', language: 'rust', page, source: 'wal.append(key, val)?;\nmem.put(key, val);', notes: [{ lines: '1', why: 'The log write comes first and can fail.' }] }] });
const agent = path.join(dir, 'agent.json');
await writeFile(agent, JSON.stringify({ sectionReplies: { 'a-numbered-rule': board('a-numbered-rule', 'A numbered rule', 2), 'a-listing': board('a-listing', 'A listing', 3), 'pages-4-4': '{"schemaVersion":1,"sectionId":"pages-4-4","sectionTitle":"Pages 4–4","pageStart":4,"pageEnd":4,"points":[],"code":[]}' }, usage: [1200, 4100, 9000, 12000], promptReplies: [
  { contains: 'reviewing one section', reply: [JSON.stringify({ findings: [{ severity: 'deprecated', title: 'Single-node flush is no longer enough', claim: 'A write is durable once the log is on disk.', page: 2, reason: 'Current deployments also wait for a replica before acknowledging.', suggestion: 'Say that the write waits for the log and one replica.' }, { severity: 'verify', title: 'Group commit window', claim: 'Writers within 2 ms share one sync.', page: 2, reason: 'The default window has changed between releases; confirm against the version you run.', suggestion: 'State the version the 2 ms figure applies to.' }] }), JSON.stringify({ findings: [] })] },
  { contains: 'comparing two versions', reply: [JSON.stringify({ summary: 'The rule now also waits for two replicas.', changes: [{ kind: 'changed', title: 'Durability rule', before: 'Flush the log before changing memory.', after: 'Flush the log and wait for two replicas before changing memory.', impact: 'Writers must wait for replication.' }] }), JSON.stringify({ summary: 'A new section on crash recovery.', changes: [{ kind: 'added', title: 'Replay from the last checkpoint', before: '', after: 'Replay stops at a bad checksum.', impact: '' }] })] } ] }));
const app = await electron.launch({ executablePath: require('electron'), args: [path.join(process.cwd(), 'out/main/index.js')],
  env: { ...process.env, BOOK_DISTILLER_VAULT: 'memory', BOOK_DISTILLER_USER_DATA: userData, BOOK_DISTILLER_CATALOG_FILE: catalog, BOOK_DISTILLER_STANDIN_AGENT: agent, BOOK_DISTILLER_TODAY: '2026-12-08', BOOK_DISTILLER_OPEN_LOG: path.join(dir, 'open.log') } });
const w = await app.firstWindow();
await w.setViewportSize({ width: 1180, height: 760 });
const shot = async (name) => { await w.waitForTimeout(350); await w.screenshot({ path: path.join(out, name + '.png') }); };
await shot('1-launchpad');
await w.locator('input[type=file]').setInputFiles(path.join(process.cwd(), 'fixtures/booklet.pdf'));
await w.getByRole('button', { name: 'Settings' }).click();
await shot('2-settings-empty');
await w.getByLabel('API key').fill('sk-ant-test');
await w.getByRole('button', { name: 'Save' }).click();
await app.evaluate(({ dialog }, chosen) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] }); }, output);
await w.getByRole('button', { name: 'Choose a folder' }).click();
await shot('3-settings-ready');
await w.keyboard.press('Escape');
await w.waitForTimeout(100);
await shot('4-launchpad-ready');
await w.getByRole('button', { name: 'Start' }).click();
await shot('5-checklist');
await w.getByRole('button', { name: /Confirm|Distill/ }).click();
await w.waitForTimeout(2500);
await shot('6-study');
await w.getByRole('button', { name: 'Page 3' }).first().click();
await shot('7-study-page');
if (process.argv[3]) { const fn = (await import(process.argv[3])).default; await fn(w, shot, app, dir); }
await app.close();
