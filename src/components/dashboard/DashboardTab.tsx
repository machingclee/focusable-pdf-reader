/**
 * The Dashboard tab: the app's own two columns — the saved documents with their
 * notes, and the strips of the one that is open — behind a chrome row of their
 * own.
 *
 * The tab stays mounted once opened and is hidden while the PDF view is on
 * screen, the way the PDF view is kept under this one: browsing is a place, and
 * a tab switch that threw that place away would be a tab switch the reader has to
 * make twice. `visible` is what says whether the tab is the one drawn.
 *
 * The row is `DashboardToolbar`'s; this tab only says which build is running, so
 * the row's backend tools (the flow diagram and the event log) are shown in a
 * development build and left out of a packaged one. Everything else is
 * `DashboardView`'s own: the viewer's callbacks pass through untouched
 * (`DashboardViewProps` is the contract) rather than being restated here.
 */
import { DashboardView, type DashboardViewProps } from "../DashboardView";
import { DashboardToolbar } from "./DashboardToolbar";
import { useAppSelector } from "../../store/hooks";
import { selectError } from "../../store/slices/documentSlice";

export type DashboardTabProps = {
  /**
   * On screen, or kept mounted behind the PDF view.
   *
   * The tab is hidden rather than unmounted when the PDF view is showing — its
   * selection, its folded folders, its filter and its split are the reader's place
   * in it (see `ViewerWindow`), and the place a list is scrolled to is part of
   * that. `.dashboard.is-hidden` takes it out of the row; `DashboardView` puts away
   * what follows the pointer instead of the tab.
   */
  visible: boolean;
  eventLogOpen: boolean;
  onToggleEventLog: () => void;
} & Pick<
  DashboardViewProps,
  | "onOpenDocument"
  | "onOpenDocumentInNewWindow"
  | "onOpenStrip"
  | "onRevealNote"
  | "onRevealAnnotation"
  | "onDocumentDeleted"
  | "onStatus"
  | "pendingEditId"
  | "onPendingEditHandled"
>;

export function DashboardTab({ visible, eventLogOpen, onToggleEventLog, ...view }: DashboardTabProps) {
  // The window's error line is the tab's own business: nothing above it needs to
  // know about it.
  const error = useAppSelector(selectError);
  return (
    <div className={`dashboard${visible ? "" : " is-hidden"}`}>
      <DashboardToolbar
        showBackendTools={import.meta.env.DEV}
        eventLogOpen={eventLogOpen}
        onToggleEventLog={onToggleEventLog}
        error={error}
      />
      <DashboardView {...view} visible={visible} />
    </div>
  );
}
