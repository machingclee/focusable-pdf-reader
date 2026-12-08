/**
 * One page of the pages rail: a button, the page drawn small, its number.
 *
 * Two things keep a long document from rendering itself: the canvas is only
 * started when the thumb comes near the rail's viewport, and it is drawn at the
 * rail's width rather than at the reader's zoom, so a zoom tick never touches
 * the rail. Only the page the counter names scrolls the rail — an automatic
 * scroll on every thumb the reader passes would fight them for the scrollbar.
 *
 * The bitmap is also *given back* when the thumb leaves, the same way a page is:
 * a thumb is small, but a 382-page rail is 382 of them, and the rail scrolls
 * with the reader for as long as the document is open. Coming back repaints;
 * the band is wide enough (1200px, some eight thumbs) that a scroll has to mean
 * to leave it.
 */
import { memo, useEffect, useRef, useState } from "react";
import { renderPageToCanvas, type LoadedPage } from "../../pdf";
import { distanceFromReader } from "../../renderScheduler";

/** How far outside the rail a thumb is painted, and how far it keeps its bitmap. */
const THUMB_BAND = "1200px 0px";

export const ThumbnailView = memo(function ThumbnailView({
  page,
  active,
  lead = false,
  paneActive = true,
  width,
  onSelect,
}: {
  page: LoadedPage;
  active: boolean;
  /** The page the counter names. Only this thumb scrolls the rail. */
  lead?: boolean;
  /** Whether this thumbnail's PDF is the currently visible tab. */
  paneActive?: boolean;
  width: number;
  onSelect: (index: number) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [shouldRender, setShouldRender] = useState(false);
  /** In the band around the rail, two-way: it paints on the way in, releases on the way out. */
  const [near, setNear] = useState(false);
  const paneActiveRef = useRef(paneActive);
  paneActiveRef.current = paneActive;
  const wasLeadRef = useRef(false);
  const scale = width / page.width;

  useEffect(() => {
    const node = buttonRef.current;
    if (!node) return;
    const root = node.closest(".thumbs");
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry?.isIntersecting ?? false),
      { root: root instanceof Element ? root : null, rootMargin: THUMB_BAND },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!paneActive) return;
    if (near) setShouldRender(true);
  }, [near, paneActive]);

  useEffect(() => {
    if (!paneActive) return;
    if (near) return;
    setShouldRender(false);
  }, [near, paneActive]);

  useEffect(() => {
    if (!shouldRender) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Thumbs are the last thing admitted: after every page render and every layer, and
    // only once the scroll has gone quiet. Inactive tabs sit behind everything active.
    const task = renderPageToCanvas(page.pdfPage, canvas, scale, () =>
      paneActiveRef.current ? 2_000 + distanceFromReader(page.index) : 20_000 + page.index,
    );
    return () => task.cancel();
  }, [page, scale, shouldRender]);

  /* The give-back: a canvas holds its bitmap until it is resized, so the thumb goes to
     nothing. Left out of `cleanup()` on purpose — the page's pdf.js cache is shared with
     the viewer, and a thumb leaving the rail is no reason to drop it under the reader. */
  useEffect(() => {
    if (shouldRender) return;
    const canvas = canvasRef.current;
    if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
      canvas.width = 0;
      canvas.height = 0;
      delete canvas.dataset.painted;
    }
  }, [shouldRender]);

  useEffect(() => {
    const wasLead = wasLeadRef.current;
    wasLeadRef.current = lead;
    if (!lead || !paneActive) return;
    if (wasLead) return;
    buttonRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [lead, paneActive]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={active ? "thumb active" : "thumb"}
      onClick={() => onSelect(page.index)}
      aria-current={lead ? "page" : undefined}
      aria-label={`Go to page ${page.index}`}
    >
      <span
        className="thumb-shell"
        style={{ aspectRatio: `${page.width} / ${page.height}` }}
      >
        <canvas ref={canvasRef} />
      </span>
      <span className="thumb-label">{page.index}</span>
    </button>
  );
});
