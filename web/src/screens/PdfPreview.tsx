// Перша сторінка доданого PDF: людина бачить, що вибрала саме той файл.
// Малюємо з копії на телефоні — сервер для цього документ не віддає.

import { useEffect, useRef, useState } from "react";

import { t } from "../i18n";
import { loadPdfJs } from "./PdfViewer";

export function PdfPreview({ file }: { file: Blob }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    (async () => {
      try {
        const lib = await loadPdfJs();
        const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        try {
          const page = await pdf.getPage(1);
          const target = canvas.current;
          if (cancelled || !target) return;
          const width = (target.parentElement?.clientWidth || 340) * Math.min(window.devicePixelRatio || 1, 2);
          const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
          target.width = Math.floor(viewport.width);
          target.height = Math.floor(viewport.height);
          const ctx = target.getContext("2d");
          if (!ctx) throw new Error("no canvas");
          await page.render({ canvasContext: ctx, viewport }).promise;
          if (cancelled) return;
          setPages(pdf.numPages);
          setState("ready");
        } finally {
          void pdf.destroy();
        }
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  if (state === "error") return <p className="error small">{t("own_preview_failed")}</p>;
  return (
    <>
      <button
        type="button"
        className={`pdf-preview${open ? " open" : ""}`}
        aria-expanded={open}
        aria-label={t(open ? "own_preview_less" : "own_preview_more")}
        disabled={state === "loading"}
        onClick={() => setOpen(!open)}
      >
        <canvas ref={canvas} />
      </button>
      {state === "ready" && (
        <p className="hint small">
          {t(open ? "own_preview_less" : "own_preview_more")}
          {pages > 1 && ` · ${t("pdf_page", { n: "1", total: String(pages) })}`}
        </p>
      )}
    </>
  );
}
