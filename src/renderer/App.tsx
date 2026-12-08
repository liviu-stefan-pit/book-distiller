import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { Comparison } from '../main/compare';
import type { ComposeProgress, ComposeSection } from '../main/compose';
import type { ExportFormat } from '../main/exportDocument';
import type { SectionReview } from '../main/review';
import type { Board, DistillSlice } from '../main/distill';
import type { PdfDecision } from '../main/inspectPdf';
import type { Slice } from '../main/slicePdf';
import {
  defaultParams,
  isFlagParameter,
  resolveSelection,
  type CatalogModel,
  type ModelParameterValue,
} from '../modelSelection';
import { productName } from '../product';
import { BoardView } from './Board';
import { Dialog } from './Dialog';
import { ComparisonView, comparisonSummary, ReviewPanel } from './Findings';
import { pagePhrase, pageRange } from './format';
import { PageDrawer } from './PageDrawer';

function writingLine(slice: DistillSlice): string {
  const again = slice.attempt === 2 ? ' again' : '';
  return `Writing ${slice.title}${again}, ${pagePhrase(slice.pageStart, slice.pageEnd)}`;
}

function missingStepLine(decision: PdfDecision | null, hasKey: boolean, modelId: string, folderPath: string): string {
  if (decision === null) {
    return 'Choose a document.';
  }
  if (!decision.accepted) {
    // The refusal is already on screen and says why this PDF cannot start.
    return '';
  }
  if (!hasKey) {
    return 'Save an API key in Settings.';
  }
  if (modelId === '') {
    return 'Choose a model in Settings.';
  }
  if (folderPath === '') {
    return 'Choose an output folder in Settings.';
  }
  return '';
}

function sendSentence(slices: Slice[]): string {
  const checked = slices.filter((slice) => slice.checked);
  const pages = checked.reduce((sum, slice) => sum + (slice.pageEnd - slice.pageStart + 1), 0);
  const sliceWord = checked.length === 1 ? 'section' : 'sections';
  const pageWord = pages === 1 ? 'page' : 'pages';
  return `Confirm will send ${checked.length} ${sliceWord}, ${pages} ${pageWord}.`;
}

type JobKind = 'compose' | 'review' | 'compare';

const jobTitles: Record<JobKind, string> = { compose: 'Compose', review: 'Review', compare: 'Compare' };
const jobVerbs: Record<JobKind, string> = { compose: 'Reviewing', review: 'Checking', compare: 'Comparing' };

type Theme = 'dark' | 'light' | 'system';

function savedTheme(): Theme {
  try {
    const value = window.localStorage.getItem('theme');
    return value === 'light' || value === 'system' ? value : 'dark';
  } catch {
    return 'dark';
  }
}

function findingCount(reviews: Record<string, SectionReview>): number {
  return Object.values(reviews).reduce((sum, review) => sum + review.findings.length, 0);
}

function reviewDoneLine(reviews: Record<string, SectionReview>): string {
  const total = findingCount(reviews);
  const sections = Object.values(reviews).filter((review) => review.findings.length > 0).length;
  if (total === 0) {
    return 'Nothing to update was found.';
  }
  return `${total} ${total === 1 ? 'finding' : 'findings'} in ${sections} ${sections === 1 ? 'section' : 'sections'}.`;
}

function jobStatusLine(
  kind: JobKind,
  progress: ComposeProgress,
  reviews: Record<string, SectionReview>,
  comparison: Comparison | null,
): string {
  if (kind === 'compose') {
    return composeStatusLine(progress);
  }
  if (progress.phase === 'cancelled') {
    return 'Cancelled.';
  }
  if (progress.phase === 'failed') {
    return kind === 'review' ? 'The review could not be finished.' : 'The versions could not be compared.';
  }
  if (progress.phase === 'done') {
    if (kind === 'review') {
      return reviewDoneLine(reviews);
    }
    return comparison ? comparisonSummary(comparison) : '';
  }
  if (progress.activeTitles.length === 1) {
    return `${jobVerbs[kind]} ${progress.activeTitles[0]}`;
  }
  if (progress.activeTitles.length > 1) {
    return `${jobVerbs[kind]} ${progress.activeTitles.length} sections`;
  }
  return '';
}

function composeStatusLine(progress: ComposeProgress): string {
  if (progress.phase === 'typesetting') {
    return 'Setting the type';
  }
  if (progress.phase === 'done' && progress.pagesDone > 0) {
    return 'The document is ready.';
  }
  if (progress.phase === 'failed') {
    return 'The type could not be set.';
  }
  if (progress.phase === 'cancelled') {
    return 'Cancelled.';
  }
  if (progress.activeTitles.length === 1) {
    return `Reviewing ${progress.activeTitles[0]}`;
  }
  if (progress.activeTitles.length > 1) {
    return `Reviewing ${progress.activeTitles.length} sections`;
  }
  return '';
}

function composePagesLine(pagesDone: number, pagesTotal: number): string {
  return `${pagesDone} of ${pagesTotal} pages`;
}

function composeElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  if (total < 60) {
    return `${total}s`;
  }
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
}

function composeSectionWord(state: ComposeSection['state']): string {
  if (state === 'reviewing') {
    return 'Reviewing';
  }
  if (state === 'done') {
    return 'Done';
  }
  if (state === 'failed') {
    return 'Failed';
  }
  return 'Waiting';
}

function composeRunTokens(total: number | null, baseline: number | null): number | null {
  if (total === null) {
    return null;
  }
  if (baseline === null) {
    return total;
  }
  return Math.max(0, total - baseline);
}

function boardHasContent(board: Board | undefined): boolean {
  return (
    board !== undefined && (board.points.length > 0 || board.code.length > 0 || (board.figures ?? []).length > 0)
  );
}

function sliceMatches(slice: DistillSlice, needle: string): boolean {
  const has = (text: string | undefined): boolean => text !== undefined && text.toLowerCase().includes(needle);
  if (has(slice.title)) {
    return true;
  }
  const board = slice.board;
  if (!board) {
    return false;
  }
  return (
    board.points.some((point) => has(point.title) || has(point.explanation) || has(point.example?.text)) ||
    board.code.some((block) => has(block.title) || has(block.source) || block.notes.some((note) => has(note.why)))
  );
}

function unfinishedLine(done: number, failed: number, left: number): string {
  const parts = [
    done > 0 ? `${done} done` : '',
    failed > 0 ? `${failed} failed` : '',
    left > 0 ? `${left} left` : '',
  ].filter((part) => part !== '');
  return parts.join(' \u00b7 ');
}

export function App() {
  const [decision, setDecision] = useState<PdfDecision | null>(null);
  const [pdfPath, setPdfPath] = useState('');
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [study, setStudy] = useState<DistillSlice[]>([]);
  const [drawer, setDrawer] = useState<{ page: number; pageStart: number; pageEnd: number } | null>(null);
  const [slices, setSlices] = useState<Slice[]>([]);
  const [folderPath, setFolderPath] = useState('');
  const [bookPath, setBookPath] = useState('');
  const [folderMessage, setFolderMessage] = useState('');
  const [openMessage, setOpenMessage] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [modelId, setModelId] = useState('');
  const [modelParams, setModelParams] = useState<ModelParameterValue[]>([]);
  const [keyMessage, setKeyMessage] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [bookTitle, setBookTitle] = useState('');
  const [showAllSlices, setShowAllSlices] = useState(false);
  const [pdfMissing, setPdfMissing] = useState(false);
  const [showMissingPdf, setShowMissingPdf] = useState(false);
  const [screen, setScreen] = useState<'launchpad' | 'checklist' | 'study'>('launchpad');
  const [queueRunning, setQueueRunning] = useState(false);
  const [queueKind, setQueueKind] = useState<'run' | 'redo' | null>(null);
  const [redoFailure, setRedoFailure] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [tokenTotal, setTokenTotal] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeRunning, setComposeRunning] = useState(false);
  const [composeCancelling, setComposeCancelling] = useState(false);
  const [composeProgress, setComposeProgress] = useState<ComposeProgress | null>(null);
  const [hasComposedPdf, setHasComposedPdf] = useState(false);
  const [composePdfMessage, setComposePdfMessage] = useState('');
  const keyLocked = useRef(false);
  const [jobKind, setJobKind] = useState<JobKind>('compose');
  const [reviews, setReviews] = useState<Record<string, SectionReview>>({});
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [reportPath, setReportPath] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exported, setExported] = useState<{ message: string; filePath: string } | null>(null);
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const exportMenu = useRef<HTMLDivElement>(null);
  const compareInput = useRef<HTMLInputElement>(null);
  const [composeElapsedMs, setComposeElapsedMs] = useState(0);
  const composeTokenBaseline = useRef<number | null>(null);
  const composeStartedAt = useRef(0);
  const composeSectionList = useRef<HTMLUListElement>(null);
  const folderChosen = useRef(false);
  const picked = useRef(false);
  const runId = useRef(0);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return window.bookDistiller.onMaximized(setMaximized);
  }, []);

  useEffect(() => {
    return window.bookDistiller.onTokenTotal(setTokenTotal);
  }, []);

  useEffect(() => {
    if (!queueRunning) {
      setCancelling(false);
    }
  }, [queueRunning]);

  useEffect(() => {
    if (!composeRunning) {
      setComposeCancelling(false);
    }
  }, [composeRunning]);

  const composePhase = composeProgress?.phase;
  const composeReviewingId = composeProgress?.sections.find((section) => section.state === 'reviewing')?.id ?? null;

  useEffect(() => {
    if (!composeOpen) {
      return;
    }
    setComposeElapsedMs(Date.now() - composeStartedAt.current);
    if (composePhase === 'done' || composePhase === 'failed' || composePhase === 'cancelled') {
      return;
    }
    const timer = window.setInterval(() => {
      setComposeElapsedMs(Date.now() - composeStartedAt.current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [composeOpen, composePhase]);

  useEffect(() => {
    if (!composeOpen || composeReviewingId === null) {
      return;
    }
    const row = Array.from(composeSectionList.current?.children ?? []).find(
      (child) => child.getAttribute('data-section-id') === composeReviewingId,
    );
    row?.scrollIntoView({ block: 'nearest' });
  }, [composeOpen, composeReviewingId]);

  useEffect(() => {
    const dark =
      theme === 'dark' || (theme === 'system' && !window.matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try {
      window.localStorage.setItem('theme', theme);
    } catch {
      // The choice still holds for this session.
    }
  }, [theme]);

  useEffect(() => {
    if (!exportOpen) {
      return;
    }
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !exportMenu.current?.contains(event.target as Node)) {
        setExportOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [exportOpen]);

  useEffect(() => {
    if (!settingsOpen) {
      return;
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSettingsOpen(false);
        settingsButton.current?.focus();
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [settingsOpen]);

  useEffect(() => {
    if (!settingsOpen) {
      return;
    }
    const closeOnOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (settingsPanel.current?.contains(target) || settingsButton.current?.contains(target)) {
        return;
      }
      setSettingsOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [settingsOpen]);

  useEffect(() => {
    let current = true;
    void window.bookDistiller
      .session()
      .then((session) => {
        if (!current) {
          return;
        }
        if (!keyLocked.current) {
          setHasKey(session.hasKey);
          setModels(session.models);
          setModelId(session.modelId);
          setModelParams(session.modelParams);
        }
        if (!folderChosen.current) {
          setFolderPath(session.folderPath);
        }
      })
      .catch(() => {
        if (!current || keyLocked.current) {
          return;
        }
        setKeyMessage('The saved key could not be read.');
      });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    return window.bookDistiller.onComposeProgress((eventRunId, progress) => {
      if (eventRunId !== runId.current) {
        return;
      }
      setComposeProgress(progress);
      if (progress.phase === 'done' && progress.pagesDone > 0) {
        setHasComposedPdf(true);
      }
    });
  }, []);

  useEffect(() => {
    return window.bookDistiller.onDistillProgress((eventRunId, next) => {
      if (eventRunId !== runId.current) {
        return;
      }
      setStudy(next);
      if (picked.current) {
        return;
      }
      const latest = [...next].reverse().find((slice) => slice.status === 'done' && slice.board);
      if (latest) {
        setOpenId((current) => {
          if (current !== latest.id) {
            setDrawer(null);
          }
          return latest.id;
        });
      }
    });
  }, []);

  const writingId = study.find((slice) => slice.status === 'writing')?.id;
  useEffect(() => {
    if (!writingId) {
      return;
    }
    document.getElementById(`slice-${writingId}`)?.scrollIntoView({ block: 'nearest' });
  }, [writingId]);

  async function openFile(file: File): Promise<void> {
    const filePath = window.bookDistiller.pathForFile(file);
    let bytes: Uint8Array;
    let opened: PdfDecision;
    try {
      const imported = await window.bookDistiller.importDocument(
        new Uint8Array(await file.arrayBuffer()),
        file.name,
        filePath,
      );
      if (imported.status === 'refused') {
        bytes = new Uint8Array();
        opened = { accepted: false, message: imported.message };
      } else {
        bytes = imported.bytes;
        opened = await window.bookDistiller.inspectPdf(bytes, file.name);
      }
    } catch {
      bytes = new Uint8Array();
      opened = { accepted: false, message: 'This file could not be opened.' };
    }
    setPdfPath(filePath);
    setPdfBytes(opened.accepted ? bytes : null);
    setPdfMissing(false);
    setShowMissingPdf(false);
    setBookPath('');
    setHasComposedPdf(false);
    setComposeOpen(false);
    setComposeRunning(false);
    setComposeProgress(null);
    setComposePdfMessage('');
    setOpenMessage('');
    setDecision(opened);
    setSlices([]);
    setStudy([]);
    setQuery('');
    setOpenId(null);
    picked.current = false;
    setDrawer(null);
    setScreen('launchpad');
    document.title = opened.accepted ? opened.title : productName;
  }

  async function start(): Promise<void> {
    if (!pdfBytes) {
      return;
    }
    setSlices(await window.bookDistiller.slicePdf(pdfBytes));
    setScreen('checklist');
  }

  async function saveKey(): Promise<void> {
    const result = await window.bookDistiller.saveKey(draftKey);
    if (result.status === 'error') {
      setKeyMessage(result.message);
      return;
    }
    keyLocked.current = true;
    setDraftKey('');
    setHasKey(true);
    setReplacing(false);
    setModels(result.models);
    setModelId(result.modelId);
    setModelParams(result.modelParams);
    setKeyMessage('');
  }

  function beginReplace(): void {
    keyLocked.current = true;
    setDraftKey('');
    setReplacing(true);
    setKeyMessage('');
  }

  async function forgetKey(): Promise<void> {
    keyLocked.current = true;
    await window.bookDistiller.forgetKey();
    setDraftKey('');
    setHasKey(false);
    setReplacing(false);
    setModels([]);
    setModelId('');
    setModelParams([]);
    setKeyMessage('');
  }

  async function showBook(folder: string): Promise<string> {
    const opened = await window.bookDistiller.openBook(folder);
    if (opened.status === 'refused') {
      return opened.message;
    }
    if (opened.status !== 'opened') {
      return 'This project folder could not be read.';
    }
    setBookPath(folder);
    setReviews({});
    setComparison(null);
    setExported(null);
    void window.bookDistiller
      .readReviews(folder)
      .then(setReviews)
      .catch(() => undefined);
    setHasComposedPdf(opened.composedPdf);
    setComposeOpen(false);
    setComposeRunning(false);
    setComposeProgress(null);
    setComposePdfMessage('');
    setFolderMessage('');
    setOpenMessage('');
    setPdfPath(opened.pdfPath);
    setPdfBytes(opened.pdfMissing ? null : opened.pdfBytes);
    setBookTitle(opened.title);
    setPdfMissing(opened.pdfMissing);
    setShowMissingPdf(false);
    setShowAllSlices(true);
    setStudy(opened.slices);
    setQuery('');
    setDrawer(null);
    setQueueRunning(false);
    setQueueKind(null);
    const first = opened.slices.find((slice) => slice.status === 'done' && slice.board);
    setOpenId(first ? first.id : null);
    picked.current = true;
    setScreen('study');
    return '';
  }

  async function chooseFolder(): Promise<void> {
    const choice = await window.bookDistiller.chooseFolder();
    if (choice.status === 'refused') {
      folderChosen.current = true;
      setFolderPath('');
      setFolderMessage(choice.message);
      return;
    }
    if (choice.status === 'book') {
      const message = await showBook(choice.folderPath);
      if (message !== '') {
        setFolderMessage(message);
      }
      return;
    }
    if (choice.status !== 'chosen') {
      return;
    }
    folderChosen.current = true;
    setFolderPath(choice.folderPath);
    setFolderMessage('');
  }

  async function openSavedBook(): Promise<void> {
    const choice = await window.bookDistiller.chooseBook();
    if (choice.status === 'refused') {
      setOpenMessage(choice.message);
      return;
    }
    if (choice.status !== 'book') {
      return;
    }
    const message = await showBook(choice.folderPath);
    if (message !== '') {
      setOpenMessage(message);
    }
  }

  function toggleStudy(id: string): void {
    const next = study.map((slice) => (slice.id === id ? { ...slice, checked: !slice.checked } : slice));
    setStudy(next);
    if (bookPath !== '') {
      void window.bookDistiller.setChecks(
        bookPath,
        next.map((slice) => ({ id: slice.id, checked: slice.checked })),
      );
    }
  }

  function openDone(slice: DistillSlice): void {
    if (slice.status !== 'done' || !slice.board) {
      return;
    }
    picked.current = true;
    setDrawer(null);
    setOpenId(slice.id);
  }

  function nextRun(): number {
    runId.current += 1;
    return runId.current;
  }

  function leaveBook(): void {
    nextRun();
    if (queueRunning || composeRunning) {
      void window.bookDistiller.cancelDistill();
    }
    setBookPath('');
    setReviews({});
    setComparison(null);
    setExported(null);
    setExportOpen(false);
    setBookTitle('');
    setStudy([]);
    setOpenId(null);
    setSlices([]);
    setDecision(null);
    setPdfPath('');
    setPdfBytes(null);
    setDrawer(null);
    setQuery('');
    setRedoFailure('');
    setComposeOpen(false);
    setComposeProgress(null);
    setComposePdfMessage('');
    setComposeCancelling(false);
    setComposeRunning(false);
    setPdfMissing(false);
    setShowMissingPdf(false);
    setShowAllSlices(false);
    setHasComposedPdf(false);
    setQueueRunning(false);
    setQueueKind(null);
    setCancelling(false);
    setOpenMessage('');
    picked.current = false;
    setScreen('launchpad');
    document.title = productName;
  }

  // A run that threw leaves nothing writing: those sections go back to failed so Continue can take them.
  function settleInterrupted(): void {
    setStudy((current) =>
      current.map((slice) =>
        slice.status === 'writing'
          ? { ...slice, status: 'failed', failureReason: 'network', failureDetail: 'the run stopped unexpectedly' }
          : slice,
      ),
    );
  }

  async function confirm(): Promise<void> {
    if (!decision || !decision.accepted || !pdfBytes) {
      return;
    }
    const id = nextRun();
    let resolved = '';
    try {
      resolved = await window.bookDistiller.resolveBookFolder(folderPath, pdfPath, decision.title);
    } catch {
      if (runId.current === id) {
        setFolderMessage('Could not create a project folder.');
      }
      return;
    }
    if (runId.current !== id) {
      return;
    }
    setBookPath(resolved);
    setReviews({});
    setComparison(null);
    setExported(null);
    setHasComposedPdf(false);
    setComposeOpen(false);
    setComposeProgress(null);
    setComposePdfMessage('');
    setDrawer(null);
    picked.current = false;
    setOpenId(null);
    setBookTitle(decision.title);
    setShowAllSlices(false);
    setQuery('');
    setQueueRunning(true);
    setQueueKind('run');
    setScreen('study');
    setStudy(slices.map((slice) => ({ ...slice, status: 'queued' })));
    try {
      const result = await window.bookDistiller.distill(
        {
          folderPath: resolved,
          pdfPath,
          title: decision.title,
          modelId,
          modelParams,
          pdfBytes,
          slices,
        },
        id,
      );
      if (runId.current !== id) {
        return;
      }
      setStudy(result.slices);
      if (!picked.current) {
        const latest = [...result.slices].reverse().find((slice) => slice.status === 'done' && slice.board);
        setOpenId(latest ? latest.id : null);
      }
    } catch {
      if (runId.current === id) {
        settleInterrupted();
      }
    } finally {
      if (runId.current === id) {
        setQueueRunning(false);
        setQueueKind(null);
      }
    }
  }

  async function continueBook(): Promise<void> {
    if (pdfMissing) {
      setShowMissingPdf(true);
      return;
    }
    const id = nextRun();
    let title = bookTitle;
    if (title === '' && decision?.accepted) {
      title = decision.title;
    }
    setQueueRunning(true);
    setQueueKind('run');
    try {
      const result = await window.bookDistiller.distill(
        {
          folderPath: bookPath,
          pdfPath,
          title,
          modelId,
          modelParams,
          pdfBytes: pdfBytes ?? new Uint8Array(),
          slices: study.map((slice) => ({
            id: slice.id,
            title: slice.title,
            pageStart: slice.pageStart,
            pageEnd: slice.pageEnd,
            checked: slice.checked,
            status: slice.status,
            modelId: slice.modelId,
            failureReason: slice.failureReason,
            failureDetail: slice.failureDetail,
            board: slice.board,
          })),
        },
        id,
      );
      if (runId.current !== id) {
        return;
      }
      setStudy(result.slices);
    } catch {
      if (runId.current === id) {
        settleInterrupted();
      }
    } finally {
      if (runId.current === id) {
        setQueueRunning(false);
        setQueueKind(null);
      }
    }
  }

  async function redoOpen(): Promise<void> {
    if (!openId) {
      return;
    }
    if (pdfMissing) {
      setShowMissingPdf(true);
      return;
    }
    const id = nextRun();
    let title = bookTitle;
    if (title === '' && decision?.accepted) {
      title = decision.title;
    }
    const sectionId = openId;
    setRedoFailure('');
    setQueueRunning(true);
    setQueueKind('redo');
    try {
      const result = await window.bookDistiller.redo(
        {
          folderPath: bookPath,
          pdfPath,
          title,
          modelId,
          modelParams,
          pdfBytes: pdfBytes ?? new Uint8Array(),
          slices: study.map((slice) => ({
            id: slice.id,
            title: slice.title,
            pageStart: slice.pageStart,
            pageEnd: slice.pageEnd,
            checked: slice.checked,
          })),
        },
        sectionId,
        id,
      );
      if (runId.current !== id) {
        return;
      }
      if (result.status === 'replaced') {
        setStudy(result.slices);
        setOpenId(sectionId);
        return;
      }
      if (result.failure) {
        setRedoFailure(result.failureDetail ? `${result.failure}: ${result.failureDetail}` : result.failure);
      }
    } catch {
      if (runId.current === id) {
        setRedoFailure('The section could not be written again.');
      }
    } finally {
      if (runId.current === id) {
        setQueueRunning(false);
        setQueueKind(null);
      }
    }
  }

  function beginJob(kind: JobKind): number {
    const id = nextRun();
    setJobKind(kind);
    setComposePdfMessage('');
    setComposeCancelling(false);
    composeTokenBaseline.current = tokenTotal;
    composeStartedAt.current = Date.now();
    setComposeElapsedMs(0);
    setComposeProgress({
      phase: 'reviewing',
      pagesDone: 0,
      pagesTotal: 0,
      activeTitles: [],
      failedTitles: [],
      sections: [],
    });
    setComposeOpen(true);
    setComposeRunning(true);
    return id;
  }

  function failJob(id: number): void {
    if (runId.current !== id) {
      return;
    }
    setComposeProgress((current) => ({
      phase: 'failed',
      pagesDone: current?.pagesDone ?? 0,
      pagesTotal: current?.pagesTotal ?? 0,
      activeTitles: [],
      failedTitles: current?.failedTitles ?? [],
      sections: current?.sections ?? [],
    }));
  }

  function endJob(id: number): void {
    if (runId.current === id) {
      setComposeRunning(false);
    }
  }

  async function startCompose(): Promise<void> {
    const id = beginJob('compose');
    try {
      const result = await window.bookDistiller.compose({ folderPath: bookPath, modelId, modelParams }, id);
      if (runId.current !== id) {
        return;
      }
      setComposeProgress(result);
      if (result.phase === 'done' && result.pagesDone > 0) {
        setHasComposedPdf(true);
      }
    } catch {
      failJob(id);
    } finally {
      endJob(id);
    }
  }

  async function startReview(): Promise<void> {
    const id = beginJob('review');
    try {
      const result = await window.bookDistiller.review({ folderPath: bookPath, modelId, modelParams }, id);
      const next = await window.bookDistiller.readReviews(bookPath);
      if (runId.current !== id) {
        return;
      }
      setReviews(next);
      setComposeProgress(result);
    } catch {
      failJob(id);
    } finally {
      endJob(id);
    }
  }

  async function startCompare(file: File): Promise<void> {
    const id = beginJob('compare');
    setComparison(null);
    setReportPath('');
    try {
      const imported = await window.bookDistiller.importDocument(
        new Uint8Array(await file.arrayBuffer()),
        file.name,
        window.bookDistiller.pathForFile(file),
      );
      if (imported.status === 'refused') {
        if (runId.current === id) {
          setComposePdfMessage(imported.message);
        }
        failJob(id);
        return;
      }
      const result = await window.bookDistiller.compare(
        { folderPath: bookPath, modelId, modelParams, otherBytes: imported.bytes, otherName: file.name },
        id,
      );
      if (runId.current !== id) {
        return;
      }
      setComparison(result.comparison ?? null);
      setReportPath(result.reportPath ?? '');
      setComposeProgress(result.progress);
    } catch {
      failJob(id);
    } finally {
      endJob(id);
    }
  }

  async function runExport(format: ExportFormat): Promise<void> {
    setExportOpen(false);
    try {
      const result = await window.bookDistiller.exportDocument(bookPath, format);
      setExported(
        result.status === 'written'
          ? { message: 'Exported.', filePath: result.filePath }
          : { message: result.message, filePath: '' },
      );
    } catch {
      setExported({ message: 'The export could not be written.', filePath: '' });
    }
  }

  function closeCompose(): void {
    setComposeOpen(false);
    setComposeCancelling(false);
  }

  async function revealComposedPdf(): Promise<void> {
    const message = await window.bookDistiller.openComposedPdf(bookPath);
    setComposePdfMessage(message);
  }

  function toggleSlice(id: string): void {
    setSlices((current) =>
      current.map((slice) => (slice.id === id ? { ...slice, checked: !slice.checked } : slice)),
    );
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (file) {
      void openFile(file);
    }
  }

  function onChoose(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (file) {
      void openFile(file);
    }
  }

  const confirmEnabled = slices.some((slice) => slice.checked);
  const chosenModel = models.find((model) => model.id === modelId);
  const resolvedParams = chosenModel ? resolveSelection(models, modelId, modelParams).modelParams : [];
  const startEnabled = decision?.accepted === true && hasKey && modelId !== '' && folderPath !== '';
  const missingStep = startEnabled ? '' : missingStepLine(decision, hasKey, modelId, folderPath);
  const sendLine = sendSentence(slices);
  const canContinue = study.some(
    (slice) => slice.checked && (slice.status === 'failed' || slice.status === 'queued'),
  );
  const canCompose = study.some((slice) => slice.status === 'done' && boardHasContent(slice.board));
  const openSlice = study.find((slice) => slice.id === openId);
  const canRedo = openSlice?.status === 'done' && openSlice.board !== undefined;
  const checkedSlices = study.filter((slice) => slice.checked);
  const doneCount = checkedSlices.filter((slice) => slice.status === 'done').length;
  const failedCount = checkedSlices.filter((slice) => slice.status === 'failed').length;
  const leftCount = checkedSlices.filter(
    (slice) => slice.status === 'queued' || slice.status === 'writing',
  ).length;
  const writingSlices = study.filter((slice) => slice.status === 'writing');
  const writingSlice = writingSlices[0];
  // One writing slice is named. Several are counted, never named by the first one alone.
  const writingStatus =
    writingSlices.length > 1 ? `Writing ${writingSlices.length} sections` : writingSlice ? writingLine(writingSlice) : '';
  const needle = query.trim().toLowerCase();
  const searching = needle !== '';
  const listedSlices = searching
    ? study.filter((slice) => sliceMatches(slice, needle))
    : study.filter((slice) => showAllSlices || slice.checked);
  const redoing = queueKind === 'redo' && openSlice !== undefined;
  const showRun =
    !composeRunning && checkedSlices.length > 0 && (queueRunning || failedCount > 0 || leftCount > 0);
  const composeBusy =
    composeProgress !== null &&
    (composeProgress.phase === 'reviewing' || composeProgress.phase === 'typesetting');
  const composeFinished =
    composeProgress !== null &&
    (composeProgress.phase === 'done' ||
      composeProgress.phase === 'failed' ||
      composeProgress.phase === 'cancelled');
  const composeReady = composeProgress !== null && composeProgress.phase === 'done' && composeProgress.pagesDone > 0;
  const composeTokens = composeOpen ? composeRunTokens(tokenTotal, composeTokenBaseline.current) : null;
  const composePages = composeProgress
    ? composePagesLine(composeProgress.pagesDone, composeProgress.pagesTotal)
    : composePagesLine(0, 0);
  const composeMeta = [
    ...(composeProgress && composeProgress.pagesTotal > 0
      ? [
          composePages,
          `${composeProgress.sections.filter((section) => section.state === 'done').length} of ${composeProgress.sections.length} sections`,
        ]
      : []),
    ...(composeTokens !== null ? [`${composeTokens.toLocaleString('en-US')} tokens`] : []),
    composeElapsed(composeElapsedMs),
  ].join(' \u00b7 ');
  const runLine = writingSlice
    ? writingStatus
    : redoing && openSlice
      ? `Writing ${openSlice.title} again`
      : unfinishedLine(doneCount, failedCount, leftCount);

  const heading =
    screen === 'study' && bookTitle !== ''
      ? bookTitle
      : screen === 'study' && decision?.accepted
        ? decision.title
        : productName;
  const idle = !queueRunning && !composeRunning;
  const modelReady = hasKey && modelId !== '';
  const openReview = openSlice ? reviews[openSlice.id] : undefined;
  const jobLabel = jobTitles[jobKind];
  const openPage = (slice: DistillSlice, page: number): void => {
    if (pdfMissing) {
      setShowMissingPdf(true);
      setDrawer(null);
      return;
    }
    setShowMissingPdf(false);
    setDrawer({ page, pageStart: slice.pageStart, pageEnd: slice.pageEnd });
  };
  const folderName = folderPath.split(/[\\/]/).filter((part) => part !== '').pop() ?? '';
  const setupSteps = [
    { name: 'API key', done: hasKey, detail: hasKey ? 'Stored on this computer' : 'Add your Anthropic API key' },
    {
      name: 'Model',
      done: modelId !== '',
      detail: chosenModel ? chosenModel.displayName : hasKey ? 'Choose a model' : 'Listed after you add a key',
    },
    {
      name: 'Projects folder',
      done: folderPath !== '',
      detail: folderPath !== '' ? `Kept in “${folderName}”` : 'Choose where projects are kept',
    },
  ];

  return (
    <main className={screen === 'study' ? 'app viewer-mode' : 'app'}>
      <header className="topbar">
        {screen !== 'launchpad' ? (
          <button type="button" className="back" onClick={leaveBook}>
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Back
          </button>
        ) : null}
        <h1>{heading}</h1>
        {screen === 'study' ? (
          <div className="actions">
            {queueRunning ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={() => {
                  setCancelling(true);
                  void window.bookDistiller.cancelDistill();
                }}
              >
                {cancelling ? 'Cancelling' : 'Cancel'}
              </button>
            ) : null}
            {idle && canContinue ? (
              <button type="button" className="accent" onClick={() => void continueBook()}>
                Continue
              </button>
            ) : null}
            {idle && canRedo ? (
              <button type="button" title="Write the open section again" onClick={() => void redoOpen()}>
                Redo
              </button>
            ) : null}
            {idle && modelReady && canCompose ? (
              <>
                <span className="divider" aria-hidden="true" />
                <button type="button" title="Find what is out of date" onClick={() => void startReview()}>
                  Review
                </button>
                <button type="button" title="Rewrite the sections as one PDF" onClick={() => void startCompose()}>
                  Compose
                </button>
                {!pdfMissing ? (
                  <button
                    type="button"
                    title="Compare with another version of this document"
                    onClick={() => compareInput.current?.click()}
                  >
                    Compare
                  </button>
                ) : null}
              </>
            ) : null}
            {idle && canCompose ? (
              <div className="menu" ref={exportMenu}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={exportOpen}
                  onClick={() => setExportOpen((open) => !open)}
                >
                  Export
                </button>
                {exportOpen ? (
                  <div className="menu-list" role="menu" aria-label="Export">
                    <button type="button" role="menuitem" onClick={() => void runExport('markdown')}>
                      Markdown
                    </button>
                    <button type="button" role="menuitem" onClick={() => void runExport('html')}>
                      Web page
                    </button>
                    <button type="button" role="menuitem" onClick={() => void runExport('word')}>
                      Word
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {!composeRunning && hasComposedPdf ? (
              <button type="button" onClick={() => void revealComposedPdf()}>
                Open PDF
              </button>
            ) : null}
            {redoFailure !== '' ? <span className="failure">{redoFailure}</span> : null}
          </div>
        ) : null}
        {tokenTotal !== null ? (
          <span className="token-total">{`${tokenTotal.toLocaleString('en-US')} tokens`}</span>
        ) : null}
        <button
          type="button"
          className="settings-button"
          aria-label="Settings"
          aria-expanded={settingsOpen}
          ref={settingsButton}
          onClick={() => setSettingsOpen((open) => !open)}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
            />
            <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        </button>
        <div className="window-controls">
          <button type="button" aria-label="Minimize" onClick={() => window.bookDistiller.minimizeWindow()}>
            <span className="glyph min" />
          </button>
          <button
            type="button"
            aria-label={maximized ? 'Restore' : 'Maximize'}
            onClick={() => window.bookDistiller.toggleMaximizeWindow()}
          >
            <span className={maximized ? 'glyph restore' : 'glyph max'} />
          </button>
          <button type="button" className="close" aria-label="Close" onClick={() => window.bookDistiller.closeWindow()}>
            <span className="glyph close-x" />
          </button>
        </div>
      </header>
      {screen === 'study' ? (
        <input
          type="file"
          className="visually-hidden"
          aria-label="Other version"
          tabIndex={-1}
          accept=".pdf,.docx,.md,.markdown,.html,.htm,.txt"
          ref={compareInput}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) {
              void startCompare(file);
            }
          }}
        />
      ) : null}
      {screen === 'study' && !composeOpen && composePdfMessage !== '' ? (
        <p className="notice">{composePdfMessage}</p>
      ) : null}
      {screen === 'study' && exported ? (
        <div className="banner" role="status">
          <p>{exported.message}</p>
          {exported.filePath !== '' ? (
            <>
              <p className="path">{exported.filePath}</p>
              <button type="button" onClick={() => void window.bookDistiller.revealFile(bookPath, exported.filePath)}>
                Show in folder
              </button>
            </>
          ) : null}
          <button type="button" aria-label="Dismiss" onClick={() => setExported(null)}>
            <span className="glyph close-x" />
          </button>
        </div>
      ) : null}
      {settingsOpen ? (
        <div className="overlay settings-flyout">
          <div className="sheet settings" role="dialog" aria-label="Settings" ref={settingsPanel}>
            <section>
              <h2>Anthropic account</h2>
              {hasKey && !replacing ? (
                <div className="row">
                  <p className="saved">A key is saved on this computer.</p>
                  <button type="button" onClick={beginReplace}>
                    Replace key
                  </button>
                </div>
              ) : (
                <>
                  <label>
                    API key
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="sk-ant-…"
                      value={draftKey}
                      onChange={(event) => setDraftKey(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && draftKey !== '') {
                          void saveKey();
                        }
                      }}
                    />
                  </label>
                  <p className="hint">
                    Create a key at console.anthropic.com. It is encrypted on this computer and sent only to
                    Anthropic.
                  </p>
                  <button type="button" className="primary" disabled={draftKey === ''} onClick={() => void saveKey()}>
                    Save
                  </button>
                </>
              )}
              {hasKey ? (
                <button type="button" className="quiet" onClick={() => void forgetKey()}>
                  Forget key
                </button>
              ) : null}
              {keyMessage !== '' ? <p className="notice">{keyMessage}</p> : null}
            </section>
            {models.length > 0 ? (
              <section>
                <h2>Model</h2>
                <label>
                  Model
                  <select
                    value={modelId}
                    onChange={(event) => {
                      keyLocked.current = true;
                      const next = event.target.value;
                      const model = models.find((item) => item.id === next);
                      const params = model ? defaultParams(model) : [];
                      setModelId(next);
                      setModelParams(params);
                      void window.bookDistiller.chooseModel(next, params);
                    }}
                  >
                    <option value=""></option>
                    {models.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                {chosenModel?.parameters.map((parameter) => {
                  const current = resolvedParams.find((item) => item.id === parameter.id)?.value ?? '';
                  const change = (value: string): void => {
                    keyLocked.current = true;
                    const next = resolveSelection(
                      models,
                      modelId,
                      resolvedParams.map((item) => (item.id === parameter.id ? { id: item.id, value } : item)),
                    );
                    setModelParams(next.modelParams);
                    void window.bookDistiller.chooseModel(next.modelId, next.modelParams);
                  };
                  if (isFlagParameter(parameter)) {
                    return (
                      <label key={parameter.id} className="flag">
                        <input
                          type="checkbox"
                          checked={current === 'true'}
                          onChange={(event) => change(event.target.checked ? 'true' : 'false')}
                        />
                        {parameter.displayName ?? 'Fast'}
                      </label>
                    );
                  }
                  return (
                    <label key={parameter.id}>
                      {parameter.displayName ?? parameter.id}
                      <select value={current} onChange={(event) => change(event.target.value)}>
                        {parameter.values.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.displayName ?? option.value}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </section>
            ) : null}
            <section>
              <h2>Projects</h2>
              {folderPath !== '' ? <p className="path">{folderPath}</p> : <p className="hint">Each document gets its own folder here.</p>}
              {bookPath !== '' && bookPath !== folderPath ? <p className="path">{bookPath}</p> : null}
              <button type="button" onClick={() => void chooseFolder()}>
                Choose a folder
              </button>
              {folderMessage !== '' ? <p className="notice">{folderMessage}</p> : null}
            </section>
            <section>
              <h2>Appearance</h2>
              <label>
                Theme
                <select value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">Match Windows</option>
                </select>
              </label>
            </section>
          </div>
        </div>
      ) : null}
      {screen === 'launchpad' || screen === 'checklist' ? (
        <div className="home">
          <p className="tagline">
            Turn long technical documents into checked notes, find what is out of date, and publish the update.
          </p>
          <div
            className={dragOver ? 'drop over' : 'drop'}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
                return;
              }
              setDragOver(false);
            }}
            onDrop={onDrop}
          >
            <svg className="drop-icon" width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 17v-6M9.5 13.5L12 11l2.5 2.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <p>Drop a document</p>
            <label>
              Choose a file
              <input type="file" accept=".pdf,.docx,.md,.markdown,.html,.htm,.txt" onChange={onChoose} />
            </label>
            <p className="formats">PDF, Word, Markdown, HTML or text</p>
          </div>
          {decision?.accepted ? (
            <div className="chosen">
              <p className="chosen-title">{decision.title}</p>
              <p className="meta">{decision.pageCount === 1 ? '1 page' : `${decision.pageCount} pages`}</p>
            </div>
          ) : null}
          {decision && !decision.accepted ? <p className="notice">{decision.message}</p> : null}
          {openMessage !== '' ? <p className="notice">{openMessage}</p> : null}
          <ul className="setup" aria-label="Setup">
            {setupSteps.map((step) => (
              <li key={step.name} className={step.done ? 'done' : undefined}>
                <button type="button" onClick={() => setSettingsOpen(true)}>
                  <span className="mark" aria-hidden="true" />
                  <span className="step-name">{step.name}</span>
                  <span className="step-detail">{step.detail}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="home-actions">
            <button type="button" className="primary" disabled={!startEnabled} onClick={() => void start()}>
              Start
            </button>
            <button type="button" onClick={() => void openSavedBook()}>
              Open project
            </button>
            {screen === 'launchpad' && missingStep !== '' ? <p className="meta">{missingStep}</p> : null}
          </div>
          <p className="rights">
            Only process documents you own or are licensed to use. Their pages are sent to Anthropic under your own
            API key and are stored nowhere else.
          </p>
        </div>
      ) : null}
      {screen === 'checklist' ? (
        <Dialog label="Sections" className="sections" onClose={leaveBook}>
          <div className="sheet-head">
            <h2>Sections</h2>
            <p className="hint">Untick what you do not need. Front matter starts unticked.</p>
          </div>
          <ul className="checklist">
            {slices.map((slice) => (
              <li key={slice.id}>
                <label>
                  <input type="checkbox" checked={slice.checked} onChange={() => toggleSlice(slice.id)} />
                  {slice.title} <span>{pageRange(slice.pageStart, slice.pageEnd)}</span>
                </label>
              </li>
            ))}
          </ul>
          <p>{sendLine}</p>
          <div className="sheet-footer">
            <button type="button" onClick={leaveBook}>
              Back
            </button>
            <button type="button" className="primary" disabled={!confirmEnabled} onClick={() => void confirm()}>
              Confirm
            </button>
          </div>
        </Dialog>
      ) : null}
      {composeOpen && composeProgress ? (
        <Dialog
          label={jobLabel}
          className={jobKind === 'compare' && comparison ? 'compose wide' : 'compose'}
          onClose={composeFinished ? closeCompose : undefined}
        >
          <div className="compose-head">
            <h2>{jobLabel}</h2>
            {bookTitle !== '' ? <p className="compose-book">{bookTitle}</p> : null}
          </div>
          <div role="status">
            <p className="compose-status">{jobStatusLine(jobKind, composeProgress, reviews, comparison)}</p>
          </div>
          <p className="compose-meta">{composeMeta}</p>
          {composeProgress.pagesTotal > 0 && !(jobKind === 'compare' && comparison) ? (
            <progress value={composeProgress.pagesDone} max={composeProgress.pagesTotal} aria-label={composePages} />
          ) : null}
          {jobKind === 'compare' && comparison ? (
            <ComparisonView comparison={comparison} />
          ) : composeProgress.sections.length > 0 ? (
            <ul className="compose-sections" ref={composeSectionList} aria-label="Sections">
              {composeProgress.sections.map((section) => (
                <li key={section.id} className={`compose-section ${section.state}`} data-section-id={section.id}>
                  <span className="compose-section-title">{section.title}</span>
                  <span className="compose-section-pages">{pageRange(section.pageStart, section.pageEnd)}</span>
                  <span className="compose-section-state">
                    {section.state === 'reviewing' ? jobVerbs[jobKind] : composeSectionWord(section.state)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className={composeBusy ? 'compose-footer busy' : 'compose-footer'}>
            {composeBusy ? (
              <button
                type="button"
                disabled={composeCancelling}
                onClick={() => {
                  setComposeCancelling(true);
                  void window.bookDistiller.cancelDistill();
                }}
              >
                {composeCancelling ? 'Cancelling' : 'Cancel'}
              </button>
            ) : null}
            {composeFinished ? (
              <>
                <button type="button" onClick={closeCompose}>
                  Close
                </button>
                {jobKind === 'compose' && composeReady ? (
                  <button type="button" className="primary" onClick={() => void revealComposedPdf()}>
                    Open PDF
                  </button>
                ) : null}
                {jobKind === 'compare' && reportPath !== '' ? (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void window.bookDistiller.revealFile(bookPath, reportPath)}
                  >
                    Show report
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
          {composePdfMessage !== '' ? <p className="notice">{composePdfMessage}</p> : null}
        </Dialog>
      ) : null}
      {screen === 'study' ? (
        <div className="viewer" role="region" aria-label="Viewer">
          {showMissingPdf ? <p className="notice">The PDF is missing.</p> : null}
          {showRun ? (
            <div className="run" role="status">
              <p>{runLine}</p>
              {queueRunning ? (
                <>
                  <p className="count">
                    {doneCount} of {checkedSlices.length}
                  </p>
                  <progress
                    value={doneCount}
                    max={checkedSlices.length}
                    aria-label={`${doneCount} of ${checkedSlices.length}`}
                  />
                </>
              ) : null}
            </div>
          ) : null}
          <div className={drawer && pdfBytes ? 'workspace with-page' : 'workspace'}>
            <div className="slice-list">
              <input
                type="search"
                className="search"
                aria-label="Search"
                placeholder="Search sections"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') {
                    return;
                  }
                  const target = listedSlices.find((slice) => slice.status === 'done' && slice.board);
                  if (target) {
                    openDone(target);
                  }
                }}
              />
              {searching && listedSlices.length === 0 ? <p className="no-matches">No matches.</p> : null}
              <ul>
                {listedSlices.map((slice) => {
                  const found = reviews[slice.id]?.findings.length ?? 0;
                  return (
                    <li
                      key={slice.id}
                      id={`slice-${slice.id}`}
                      className={
                        [slice.id === openId ? 'is-open' : '', slice.status === 'writing' ? 'is-writing' : '']
                          .filter((name) => name !== '')
                          .join(' ') || undefined
                      }
                    >
                      {!queueRunning && slice.status !== 'done' ? (
                        <input
                          type="checkbox"
                          aria-label={`Include ${slice.title}`}
                          checked={slice.checked}
                          onChange={() => toggleStudy(slice.id)}
                        />
                      ) : null}
                      <button type="button" title={slice.title} onClick={() => openDone(slice)}>
                        {slice.title}
                      </button>
                      <div className="meta">
                        <span className="range">{pageRange(slice.pageStart, slice.pageEnd)}</span>
                        {found > 0 ? (
                          <span className="status findings" title="Update review findings">
                            {found === 1 ? '1 to update' : `${found} to update`}
                          </span>
                        ) : null}
                        {slice.status === 'queued' ? <span className="status">queued</span> : null}
                        {slice.status === 'writing' ? <span className="status">writing</span> : null}
                        {slice.status === 'done' ? <span className="status done">done</span> : null}
                        {slice.status === 'failed' ? (
                          <span className="status failed">
                            failed {slice.failureReason}
                            {slice.failureDetail ? `: ${slice.failureDetail}` : ''}
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
            <div className="reading">
              {openSlice?.status === 'done' && openSlice.board ? (
                <>
                  {openReview ? <ReviewPanel review={openReview} onPage={(page) => openPage(openSlice, page)} /> : null}
                  <BoardView
                    board={openSlice.board}
                    bookPath={bookPath}
                    revision={openSlice.boardRevision}
                    listings={openSlice.listings}
                    onPage={(page) => openPage(openSlice, page)}
                  />
                </>
              ) : writingSlice ? (
                <div className="waiting">
                  <p>{writingStatus}</p>
                  <p>
                    {writingSlices.length > 1
                      ? 'A board opens here when its section is ready.'
                      : 'The board opens here when this section is ready.'}
                  </p>
                </div>
              ) : null}
            </div>
            {drawer && pdfBytes ? (
              <PageDrawer
                pdfBytes={pdfBytes}
                page={drawer.page}
                pageStart={drawer.pageStart}
                pageEnd={drawer.pageEnd}
                onPage={(page) => setDrawer({ ...drawer, page })}
                onClose={() => setDrawer(null)}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </main>
  );
}
