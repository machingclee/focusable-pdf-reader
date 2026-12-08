/**
 * The Library tab: the app's own two columns — the saved documents with their
 * notes, and the strips of the one that is open — behind a chrome row and tab
 * strip of their own.
 *
 * The tab stays mounted once opened and is hidden while the PDF view is on
 * screen, the way the PDF view is kept under this one: browsing is a place, and
 * a tab switch that threw that place away would be a tab switch the reader has to
 * make twice. `visible` is what says whether the tab is the one drawn.
 */
import type { RefObject } from "react";
import { LibraryView, type LibraryViewProps } from "../LibraryView";
import { LibraryToolbar } from "./LibraryToolbar";
import { PdfTabBar, type PdfTabDockPreview } from "../tabs/PdfTabBar";
import { useAppSelector } from "../../store/hooks";
import { selectError } from "../../store/slices/documentSlice";

export type LibraryTabProps = {
  /**
   * On screen, or kept mounted behind the PDF view.
   *
   * The tab is hidden rather than unmounted when the PDF view is showing — its
   * selection, its folded folders, its filter and its split are the reader's place
   * in it (see `ViewerWindow`), and the place a list is scrolled to is part of
   * that. `.library.is-hidden` takes it out of the row; `LibraryView` puts away
   * what follows the pointer instead of the tab.
   */
  visible: boolean;
  eventLogOpen: boolean;
  onToggleEventLog: () => void;
  /** Tab bar handlers mirroring the PDF view's tab strip. */
  tabBarRef?: RefObject<HTMLDivElement | null>;
  onSelectTab: (documentId: number) => void;
  onCloseTab: (documentId: number) => void;
  onReorderTabs?: (orderedIds: number[]) => void;
  onDetachTab?: (documentId: number, clientPoint: { x: number; y: number }) => void;
  dockPreview?: PdfTabDockPreview | null;
} & Pick<
  LibraryViewProps,
  | "onOpenDocument"
  | "onSelectDocument"
  | "selectedDocumentId"
  | "onOpenDocumentInNewWindow"
  | "onOpenStrip"
  | "onRevealNote"
  | "onRevealAnnotation"
  | "onDocumentDeleted"
  | "onStatus"
  | "revealDocumentId"
  | "onRevealDocumentHandled"
  | "pendingEditId"
  | "onPendingEditHandled"
>;

export function LibraryTab({
  visible,
  eventLogOpen,
  onToggleEventLog,
  tabBarRef,
  onSelectTab,
  onCloseTab,
  onReorderTabs,
  onDetachTab,
  dockPreview = null,
  ...view
}: LibraryTabProps) {
  // The window's error line is the tab's own business: nothing above it needs to
  // know about it.
  const error = useAppSelector(selectError);
  return (
    <div className={`library${visible ? "" : " is-hidden"}`}>
      <LibraryToolbar
        showBackendTools={import.meta.env.DEV}
        eventLogOpen={eventLogOpen}
        onToggleEventLog={onToggleEventLog}
        error={error}
      />
      <PdfTabBar
        scope="library"
        minTabs={1}
        ariaLabel="Library PDFs"
        barRef={tabBarRef}
        onSelect={onSelectTab}
        onClose={onCloseTab}
        onReorder={onReorderTabs}
        onDetach={onDetachTab}
        dockPreview={dockPreview}
      />
      <LibraryView {...view} visible={visible} />
    </div>
  );
}
