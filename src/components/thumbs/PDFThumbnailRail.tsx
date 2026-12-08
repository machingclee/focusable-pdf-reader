/**
 * The pages rail: every page of each open document down the left side, with the
 * page the reader is on marked, plus the backend's status line at its foot.
 *
 * Like `PDFPages`, every open PDF keeps its own thumbnail rail mounted so
 * switching tabs shows rendered thumbnails immediately without re-painting or
 * losing the rail's scroll position.
 */
import { memo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { BackendStatusChip } from "../BackendStatusBar";
import { ThumbnailView } from "../pdf-page/ThumbnailView";
import { sameSpread, type PageLayout } from "../../pageLayout";
import type { OpenPdfEntry } from "../../openPdfPool";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import {
  railWidthChanged,
  selectCurrentPage,
  selectPageLayout,
  selectPdfDarkMode,
  selectRailOpen,
  selectRailWidth,
} from "../../store/slices/viewerSlice";
import { endDragOnBlur } from "../../windowDrag";
import { useViewerCommands } from "../app/viewerCommands";

/** Rail chrome around a thumbnail: 12px pane padding each side, 8px `.thumb`
 * inner padding each side, plus the 1px border — used as the bitmap render
 * width target while CSS sizes `.thumb-shell` to `.thumb`'s content box. */
const RAIL_CHROME = 42;

export type ThumbnailRailProps = {
  openDocs: readonly OpenPdfEntry[];
  activeKey: string | null;
};

const PdfThumbnailPane = memo(function PdfThumbnailPane({
  entry,
  paneActive,
  currentPage,
  layout,
  thumbWidth,
  onSelect,
}: {
  entry: OpenPdfEntry;
  paneActive: boolean;
  currentPage: number;
  layout: PageLayout;
  thumbWidth: number;
  onSelect: (index: number) => void;
}) {
  return (
    <nav
      className={paneActive ? "thumbs" : "thumbs is-inactive"}
      aria-label="Page thumbnails"
      aria-hidden={!paneActive || undefined}
      inert={!paneActive || undefined}
    >
      {entry.pdf.pages.map((page) => (
        <ThumbnailView
          key={`${entry.key}-thumb-${page.index}`}
          page={page}
          width={thumbWidth}
          active={sameSpread(page.index, currentPage, layout)}
          lead={page.index === currentPage}
          paneActive={paneActive}
          onSelect={onSelect}
        />
      ))}
    </nav>
  );
});

export function PDFThumbnailRail({ openDocs, activeKey }: ThumbnailRailProps) {
  const dispatch = useAppDispatch();
  const open = useAppSelector(selectRailOpen);
  const width = useAppSelector(selectRailWidth);
  const viewerCurrentPage = useAppSelector(selectCurrentPage);
  const layout = useAppSelector(selectPageLayout);
  const pdfDarkMode = useAppSelector(selectPdfDarkMode);
  const { goToPage } = useViewerCommands();
  const paneRef = useRef<HTMLElement>(null);
  const thumbWidth = Math.max(72, width - RAIL_CHROME);

  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pane = paneRef.current;
    if (!pane) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    handle.setPointerCapture(pointerId);
    const startX = event.clientX;
    const startWidth = pane.getBoundingClientRect().width;

    const onMove = (move: PointerEvent) => {
      dispatch(railWidthChanged(startWidth + (move.clientX - startX)));
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      stopOnBlur();
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    // A drag cut short by the window going away has no `pointerup`; see
    // `endDragOnBlur`. The width already followed the pointer, so ending is enough.
    const stopOnBlur = endDragOnBlur(onUp);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  if (!open || activeKey === null) return null;

  return (
    <aside className={pdfDarkMode ? "thumbs-pane is-dark" : "thumbs-pane"} ref={paneRef} style={{ width }}>
      <div className="thumbs-stack">
        {openDocs.map((entry) => {
          const paneActive = entry.key === activeKey;
          return (
            <PdfThumbnailPane
              key={entry.key}
              entry={entry}
              paneActive={paneActive}
              currentPage={paneActive ? viewerCurrentPage : entry.currentPage}
              layout={layout}
              thumbWidth={thumbWidth}
              onSelect={goToPage}
            />
          );
        })}
      </div>
      <div className="rail-status">
        <BackendStatusChip compact />
      </div>
      <div
        className="thumbs-resizer"
        onPointerDown={onResizeStart}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize page thumbnails"
      />
    </aside>
  );
}
