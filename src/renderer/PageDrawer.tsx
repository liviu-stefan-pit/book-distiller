import { useEffect, useRef } from 'react';

export function PageDrawer({
  pdfBytes,
  page,
  pageStart,
  pageEnd,
  onPage,
  onClose,
}: {
  pdfBytes: Uint8Array;
  page: number;
  pageStart: number;
  pageEnd: number;
  onPage: (page: number) => void;
  onClose: () => void;
}) {
  const frameRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const frame = frameRef.current;
    const canvas = canvasRef.current;
    if (!frame || !canvas) {
      return;
    }
    let cancelled = false;
    let destroyed = false;
    const bytes = pdfBytes.slice();
    let loading: { destroy: () => Promise<void> } | undefined;
    const destroy = (): void => {
      if (destroyed || !loading) {
        return;
      }
      destroyed = true;
      void loading.destroy();
    };
    void (async () => {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
      (globalThis as { pdfjsWorker?: { WorkerMessageHandler: unknown } }).pdfjsWorker = {
        WorkerMessageHandler: worker.WorkerMessageHandler,
      };
      const opened = pdfjs.getDocument({ data: bytes, verbosity: 0 });
      loading = opened;
      try {
        const pdf = await opened.promise;
        if (cancelled) {
          return;
        }
        const pdfPage = await pdf.getPage(page);
        const width = frame.clientWidth;
        const unscaled = pdfPage.getViewport({ scale: 1 });
        const viewport = pdfPage.getViewport({ scale: width > 0 ? width / unscaled.width : 1 });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const context = canvas.getContext('2d');
        if (!context || cancelled) {
          return;
        }
        await pdfPage.render({ canvas, canvasContext: context, viewport }).promise;
      } finally {
        destroy();
      }
    })();
    return () => {
      cancelled = true;
      destroy();
    };
  }, [pdfBytes, page]);

  return (
    <aside className="drawer" aria-label={`Page ${page}`} ref={frameRef}>
      <div className="drawer-nav">
        <span className="drawer-page">{`Page ${page}`}</span>
        <button type="button" disabled={page <= pageStart} onClick={() => onPage(Math.max(pageStart, page - 1))}>
          Previous
        </button>
        <button type="button" disabled={page >= pageEnd} onClick={() => onPage(Math.min(pageEnd, page + 1))}>
          Next
        </button>
        <button type="button" aria-label="Close page" onClick={onClose}>
          <span className="glyph close-x" />
        </button>
      </div>
      <canvas ref={canvasRef} role="img" aria-label={`Original page ${page}`} />
    </aside>
  );
}

