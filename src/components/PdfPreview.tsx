import { ConvexError } from "convex/values";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useMemo, useRef, useState } from "react";

const wasmUrl = import.meta.env.DEV ? "/node_modules/pdfjs-dist/wasm/" : `${import.meta.env.BASE_URL}pdfjs-wasm/`;

type PdfFile = { bytes: Uint8Array<ArrayBuffer>; url: string; filename: string };

export function PdfPreview({ id, loadPdf }: {
  id: string;
  loadPdf: () => Promise<{ filename: string; base64: string }>;
}) {
  const [file, setFile] = useState<PdfFile>();
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let url: string | undefined;
    void loadPdf().then((result) => {
      if (cancelled) return;
      const bytes = Uint8Array.from(atob(result.base64), (character) => character.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      setFile({ bytes, url, filename: result.filename });
    }).catch((err: unknown) => {
      if (!cancelled) {
        setError(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Couldn’t open the PDF preview. Close it and try again.");
      }
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [loadPdf]);

  return (
    <section className="surface constitution-section constitution-pdf" id={id} aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`}>PDF preview</h3>
      {file ? (
        <>
          <PdfPages bytes={file.bytes} />
          <a className="btn-secondary constitution-download" href={file.url} download={file.filename}>Download PDF</a>
        </>
      ) : error ? <p role="alert">{error}</p> : <p role="status">Loading PDF preview…</p>}
    </section>
  );
}

function PdfPages({ bytes }: { bytes: Uint8Array<ArrayBuffer> }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [width, setWidth] = useState(0);
  const request = useMemo(() => ({ page, pdf, width }), [page, pdf, width]);
  const [completed, setCompleted] = useState<typeof request>();
  const rendered = completed === request;
  const [error, setError] = useState("");
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    let loading: PDFDocumentLoadingTask | undefined;
    void import("pdfjs-dist/legacy/build/pdf.mjs").then(async ({ getDocument, GlobalWorkerOptions }) => {
      if (cancelled) return;
      GlobalWorkerOptions.workerSrc = workerUrl;
      loading = getDocument({ data: bytes.slice(), wasmUrl });
      const loaded = await loading.promise;
      if (!cancelled) setPdf(loaded);
    }).catch(() => {
      if (!cancelled) setError("Couldn’t display the PDF. A download is available below.");
    });
    return () => {
      cancelled = true;
      void loading?.destroy().catch(() => undefined);
    };
  }, [bytes]);

  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const { page, pdf, width } = request;
    const target = canvas.current;
    if (!pdf || !target || width === 0) return;
    let cancelled = false;
    let rendering: RenderTask | undefined;
    setError("");
    void pdf.getPage(page).then(async (pdfPage) => {
      if (cancelled) return;
      const scale = width / pdfPage.getViewport({ scale: 1 }).width;
      const viewport = pdfPage.getViewport({ scale: scale * Math.min(window.devicePixelRatio || 1, 2) });
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      rendering = pdfPage.render({ canvas: target, viewport });
      await rendering.promise;
      if (!cancelled) setCompleted(request);
    }).catch(() => {
      if (!cancelled) setError("Couldn’t display this page. A download is available below.");
    });
    return () => {
      cancelled = true;
      rendering?.cancel();
    };
  }, [request]);

  return (
    <>
      {pdf && pdf.numPages > 1 && (
        <nav className="constitution-pdf-controls" aria-label="PDF pages">
          <button type="button" className="btn-secondary" aria-label="Previous PDF page" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <p role="status">Page {page} of {pdf.numPages}</p>
          <button type="button" className="btn-secondary" aria-label="Next PDF page" disabled={page >= pdf.numPages} onClick={() => setPage(page + 1)}>Next</button>
        </nav>
      )}
      <div className="constitution-pdf-frame" ref={frame}>
        <canvas ref={canvas} hidden={!rendered || Boolean(error)} role="img" aria-label={`PDF page ${page}`} />
        {error ? <p role="alert">{error}</p> : !rendered && <p role="status">Rendering PDF page…</p>}
      </div>
    </>
  );
}
