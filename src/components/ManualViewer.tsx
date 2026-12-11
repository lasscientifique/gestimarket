import { useEffect, useRef, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, ExternalLink, ZoomIn, ZoomOut } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { getLang, tl, type Lang } from "../lib/i18n";
import { helpUrl, manualFile } from "../lib/videos";
import { openManualExternal } from "./Help";
import { Modal } from "./ui";

/**
 * Édition d'un manuel : sa date de fabrication (« AAAAMMJJhhmmss », dans les premiers octets du PDF fait par
 * Chrome), vide si elle est introuvable.
 */
function manualEdition(buf: ArrayBuffer): string {
  const head = new TextDecoder("latin1").decode(new Uint8Array(buf.slice(0, 4096)));
  return /\/CreationDate\s*\(D:(\d{14})/.exec(head)?.[1] ?? "";
}

/**
 * Lecteur du manuel d'utilisation (PDF) dans GestiMarket, page par page, sans Internet : le manuel est rangé
 * dans l'application (dossier « manuel ») et peut aussi être dans l'aide hors ligne de ce poste ou du poste
 * serveur. La copie la plus récente est lue : une aide téléchargée avant une mise à jour ne cache pas le manuel
 * de la nouvelle version, et une aide téléchargée après une correction ne reste pas cachée par une copie plus
 * ancienne rangée dans l'application. À défaut, il s'ouvre en ligne dans le lecteur PDF de l'appareil.
 */
async function loadManual(lang: Lang): Promise<ArrayBuffer | null> {
  const file = manualFile(lang);
  const urls = [`/manuel/${file}`, helpUrl(file)].filter((url) => !/^https:\/\/github\.com\//.test(url)); // en ligne : bouton « Ouvrir dans un lecteur PDF »
  const copies = await Promise.all(
    urls.map(async (url) => {
      try {
        const r = await fetch(url);
        if (!r.ok) return null;
        const buf = await r.arrayBuffer();
        // Fichier absent : le serveur peut répondre par la page de l'application.
        return new TextDecoder().decode(new Uint8Array(buf.slice(0, 5))) === "%PDF-" ? buf : null;
      } catch {
        return null;
      }
    }),
  );
  let best: ArrayBuffer | null = null;
  for (const buf of copies) if (buf && (!best || manualEdition(buf) > manualEdition(best))) best = buf;
  return best;
}

/** pdf.js (version compatible avec les anciens Android et iOS) et son « worker », propre à ce lecteur. */
async function pdfjs(): Promise<{ lib: typeof import("pdfjs-dist"); worker: Worker }> {
  const lib = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as typeof import("pdfjs-dist");
  const { default: PdfWorker } = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker");
  const worker = new PdfWorker();
  lib.GlobalWorkerOptions.workerPort = worker;
  return { lib, worker };
}

export default function ManualViewer({ onClose }: { onClose: () => void }) {
  const lang: Lang = getLang() === "en" ? "en" : "fr";
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [missing, setMissing] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let worker: Worker | null = null;
    let loaded: PDFDocumentProxy | null = null;
    (async () => {
      const data = await loadManual(lang);
      if (!data) return alive && setMissing(true);
      const pdf = await pdfjs();
      worker = pdf.worker;
      loaded = await pdf.lib.getDocument({ data: new Uint8Array(data), isEvalSupported: false }).promise;
      if (alive) setDoc(loaded);
    })().catch(() => alive && setMissing(true));
    return () => {
      alive = false;
      void loaded?.destroy();
      worker?.terminate();
    };
  }, [lang]);

  // Page à la largeur de la fenêtre (netteté selon l'écran), puis zoom. Chaque page est dessinée à part, puis
  // copiée d'un coup à l'écran une fois finie : une page abandonnée (page suivante cliquée pendant le dessin)
  // ne peut pas se mêler à la suivante, et la page précédente reste visible jusque-là.
  useEffect(() => {
    if (!doc || !canvas.current || !box.current) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    (async () => {
      const p = await doc.getPage(page);
      if (cancelled || !box.current) return;
      const base = p.getViewport({ scale: 1 });
      const css = (Math.max(280, box.current.clientWidth - 8) / base.width) * zoom;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = p.getViewport({ scale: css * ratio });
      const off = document.createElement("canvas");
      off.width = Math.floor(viewport.width);
      off.height = Math.floor(viewport.height);
      const offCtx = off.getContext("2d");
      if (!offCtx) return;
      task = p.render({ canvasContext: offCtx, viewport });
      const done = await task.promise.then(
        () => true,
        () => false,
      );
      const c = canvas.current;
      const ctx = c?.getContext("2d");
      if (!done || cancelled || !c || !ctx) return;
      c.width = off.width;
      c.height = off.height;
      c.style.width = `${Math.floor(off.width / ratio)}px`;
      c.style.height = `${Math.floor(off.height / ratio)}px`;
      ctx.drawImage(off, 0, 0);
      c.dataset.page = String(page);
      box.current?.scrollTo({ top: 0 });
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, zoom]);

  const pages = doc?.numPages ?? 0;
  const go = (n: number) => setPage(Math.min(Math.max(1, n), pages || 1));

  return (
    <Modal title={<><BookOpen size={18} />  {tl("Manuel d'utilisation")}</>} onClose={onClose} width={900}>
      <div className="manual-viewer">
        <div className="manual-bar">
          <button type="button" className="btn btn-sm" onClick={() => go(page - 1)} disabled={!doc || page <= 1} aria-label={tl("Page précédente")}><ChevronLeft size={16} /></button>
          <span className="manual-page">{doc ? tl("Page {0} / {1}", [page, pages]) : missing ? "" : tl("Chargement…")}</span>
          <button type="button" className="btn btn-sm" onClick={() => go(page + 1)} disabled={!doc || page >= pages} aria-label={tl("Page suivante")}><ChevronRight size={16} /></button>
          <button type="button" className="btn btn-sm" onClick={() => setZoom((z) => Math.max(0.6, z - 0.2))} disabled={!doc} aria-label={tl("Réduire")}><ZoomOut size={16} /></button>
          <button type="button" className="btn btn-sm" onClick={() => setZoom((z) => Math.min(2.4, z + 0.2))} disabled={!doc} aria-label={tl("Agrandir")}><ZoomIn size={16} /></button>
          <button type="button" className="btn btn-sm manual-external" onClick={() => void openManualExternal()}><ExternalLink size={15} />  {tl("Ouvrir dans un lecteur PDF")}</button>
        </div>
        {missing ? (
          <div className="alert alert-info">
            {tl("Le manuel n'est pas encore sur cet appareil. Ouvrez-le en ligne, ou téléchargez l'aide hors ligne (Paramètres → Aide, conditions et licence).")}
          </div>
        ) : (
          <div className="manual-canvas" ref={box}>
            <canvas ref={canvas} />
          </div>
        )}
      </div>
    </Modal>
  );
}
