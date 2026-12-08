/**
 * The open PDFs, in a strip under the PDF view's toolbar.
 *
 * One window, several documents: choosing a tab shows that PDF and the notes
 * that belong to it. A single open PDF has no strip — unless a detached PDF
 * window is dragged onto the strip, collapsing into a sortable tab in the row.
 * The strip is the PDF view's — the Library has no tabs.
 *
 * A horizontal drag reorders tabs; dragging a tab out of the strip tears it off
 * into a window of its own. The middle button, and the control at the tab's
 * right edge, close one. ⌘W closes the one on screen — the same close, from the
 * keyboard (`closeCommand.ts`). ⌘⇧T brings the closed ones back, last closed
 * first; that chord is the viewer's, not this strip's.
 */
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ExternalLink, X } from "lucide-react";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import {
  selectActivePdfId,
  selectPdfTabs,
  tabsReordered,
  type PdfTab,
} from "../../store/slices/pdfTabsSlice";
import {
  libraryTabsReordered,
  selectActiveLibraryTabId,
  selectLibraryTabs,
} from "../../store/slices/libraryTabsSlice";
import { isTabDraggedOutOfBar, type TabBarRect } from "../../pdfTabDrag";

export type PdfTabDockPreview = {
  /** Library id of the dragged PDF if known, so an already-open tab moves instead of duplicating. */
  documentId: number | null;
  documentName: string;
  /** Target slot (`0..otherTabs.length`) in the sortable row. */
  insertIndex: number;
  /** Floating tab horizontal offset in px from the strip's left edge. */
  overlayLeft: number;
  /** Floating tab width in px (one equal slot of the spread strip). */
  overlayWidth: number;
};

export type PdfTabBarProps = {
  /** Which tab strip state to bind to (`"pdf"` by default, or `"library"`). */
  scope?: "pdf" | "library";
  /** Minimum open tabs before the strip renders (unless a dock preview is active). */
  minTabs?: number;
  /** Accessible label for the tablist. */
  ariaLabel?: string;
  onSelect: (documentId: number) => void;
  onClose: (documentId: number) => void;
  onReorder?: (orderedIds: number[]) => void;
  /** Tear a tab out of this window into a new viewer window when dragged off the strip. */
  onDetach?: (documentId: number, clientPoint: { x: number; y: number }) => void;
  /** Live collapsed tab preview while a detached PDF window is dragged along the strip. */
  dockPreview?: PdfTabDockPreview | null;
  /** Optional ref to the `.pdf-tabs` strip element for dock hit-testing. */
  barRef?: RefObject<HTMLDivElement | null>;
};

function pointerFromActivator(event: Event | null | undefined): { x: number; y: number } | null {
  if (!event || typeof event !== "object") return null;
  if ("clientX" in event && "clientY" in event) {
    const x = (event as MouseEvent).clientX;
    const y = (event as MouseEvent).clientY;
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y };
    }
  }
  return null;
}

export function PdfTabBar({
  scope = "pdf",
  minTabs = 2,
  ariaLabel = "Open PDFs",
  onSelect,
  onClose,
  onReorder,
  onDetach,
  dockPreview = null,
  barRef,
}: PdfTabBarProps) {
  const dispatch = useAppDispatch();
  const tabs = useAppSelector(scope === "library" ? selectLibraryTabs : selectPdfTabs);
  const activeId = useAppSelector(scope === "library" ? selectActiveLibraryTabId : selectActivePdfId);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [detaching, setDetaching] = useState(false);
  const internalBarRef = useRef<HTMLDivElement | null>(null);
  const startPointerRef = useRef<{ x: number; y: number } | null>(null);
  const barRectRef = useRef<TabBarRect | null>(null);
  const detachingRef = useRef(false);
  /** Previous left edge per tab id, used to FLIP-animate siblings as a docked subwindow slides past. */
  const prevTabLeftRef = useRef<Map<number, number>>(new Map());
  const wasDockingRef = useRef(false);

  const setBarNode = useCallback(
    (node: HTMLDivElement | null) => {
      internalBarRef.current = node;
      if (barRef) barRef.current = node;
    },
    [barRef],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const dragging = tabs.find((tab) => tab.documentId === draggingId) ?? null;

  const collisionDetection = useCallback<CollisionDetection>((args) => {
    // Once the tab is pulled out of the strip into the tear-off zone, let the
    // remaining tabs settle back into their original order instead of shifting.
    if (detachingRef.current) return [];
    return closestCenter(args);
  }, []);

  const dockActive = dockPreview !== null;
  const dockSlot = dockPreview?.insertIndex ?? -1;

  // Smoothly slide sibling tabs into their new slots when a collapsed subwindow
  // enters, moves across, or leaves the tab strip — matching @dnd-kit's motion.
  useLayoutEffect(() => {
    const bar = internalBarRef.current;
    if (!bar) {
      prevTabLeftRef.current.clear();
      wasDockingRef.current = false;
      return;
    }
    const nodes = bar.querySelectorAll<HTMLElement>("[data-pdf-tab-id]");
    const nextLeft = new Map<number, number>();
    const shouldAnimate = dockActive || wasDockingRef.current;

    for (const node of nodes) {
      const id = Number(node.dataset.pdfTabId);
      if (!Number.isFinite(id)) continue;
      const left = node.getBoundingClientRect().left;
      nextLeft.set(id, left);
      if (shouldAnimate) {
        const previous = prevTabLeftRef.current.get(id);
        if (previous !== undefined) {
          const deltaX = previous - left;
          if (Math.abs(deltaX) > 1 && typeof node.animate === "function") {
            node.animate(
              [{ transform: `translateX(${deltaX}px)` }, { transform: "translateX(0)" }],
              { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
            );
          }
        }
      }
    }
    prevTabLeftRef.current = nextLeft;
    wasDockingRef.current = dockActive;
  }, [dockActive, dockSlot, tabs.length]);

  if (tabs.length < minTabs && !dockPreview) return null;

  const clearDrag = () => {
    setDraggingId(null);
    detachingRef.current = false;
    setDetaching(false);
    startPointerRef.current = null;
    barRectRef.current = null;
  };

  const onDragStart = (event: DragStartEvent) => {
    const id = event.active.id;
    setDraggingId(typeof id === "number" ? id : null);
    detachingRef.current = false;
    setDetaching(false);
    startPointerRef.current = onDetach ? pointerFromActivator(event.activatorEvent) : null;
    const rect = internalBarRef.current?.getBoundingClientRect();
    barRectRef.current = rect
      ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
      : null;
  };

  const onDragMove = (event: DragMoveEvent) => {
    if (!onDetach || !startPointerRef.current || !barRectRef.current) return;
    const pointer = {
      x: startPointerRef.current.x + event.delta.x,
      y: startPointerRef.current.y + event.delta.y,
    };
    const next = isTabDraggedOutOfBar(pointer, barRectRef.current);
    if (next !== detachingRef.current) {
      detachingRef.current = next;
      setDetaching(next);
    }
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over, delta } = event;
    const start = startPointerRef.current;
    const barRect = barRectRef.current;
    clearDrag();

    if (onDetach && start && barRect && typeof active.id === "number") {
      const pointer = { x: start.x + delta.x, y: start.y + delta.y };
      if (isTabDraggedOutOfBar(pointer, barRect)) {
        onDetach(active.id, pointer);
        return;
      }
    }

    if (!over || active.id === over.id) return;
    const from = tabs.findIndex((tab) => tab.documentId === active.id);
    const to = tabs.findIndex((tab) => tab.documentId === over.id);
    if (from < 0 || to < 0) return;
    const orderedIds = arrayMove(tabs, from, to).map((tab) => tab.documentId);
    dispatch(scope === "library" ? libraryTabsReordered(orderedIds) : tabsReordered(orderedIds));
    onReorder?.(orderedIds);
  };

  const visibleTabs =
    dockPreview && dockPreview.documentId !== null
      ? tabs.filter((tab) => tab.documentId !== dockPreview.documentId)
      : tabs;

  const rowItems: ReactNode[] = visibleTabs.map((tab) => (
    <PdfTabButton
      key={tab.documentId}
      tab={tab}
      selected={tab.documentId === activeId}
      onSelect={onSelect}
      onClose={onClose}
    />
  ));

  if (dockPreview) {
    const clampedSlot = Math.max(0, Math.min(rowItems.length, dockPreview.insertIndex));
    rowItems.splice(
      clampedSlot,
      0,
      <div
        key="__dock-slot__"
        className="pdf-tab pdf-tab-dock-slot"
        aria-hidden="true"
      />,
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={onDragStart}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={clearDrag}
    >
      <div className="pdf-tabs-host">
        <div
          ref={setBarNode}
          className={`pdf-tabs is-spread${dockPreview ? " is-dock-target" : ""}`}
          role="tablist"
          aria-label={ariaLabel}
        >
          <SortableContext
            items={visibleTabs.map((tab) => tab.documentId)}
            strategy={horizontalListSortingStrategy}
          >
            {rowItems}
          </SortableContext>
        </div>
        {dockPreview && (
          <div
            className="pdf-tab pdf-tab-overlay is-active is-dock-collapsed"
            style={{
              left: `${dockPreview.overlayLeft}px`,
              width: `${dockPreview.overlayWidth}px`,
            }}
            aria-hidden="true"
          >
            <span className="pdf-tab-face is-active">
              <span className="pdf-tab-name">{dockPreview.documentName}</span>
            </span>
          </div>
        )}
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging ? (
          <div
            className={`pdf-tab pdf-tab-overlay${dragging.documentId === activeId ? " is-active" : ""}${detaching ? " is-detaching" : ""}`}
          >
            <PdfTabFace
              tab={dragging}
              selected={dragging.documentId === activeId}
              onClose={detaching ? undefined : onClose}
              detaching={detaching}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function PdfTabButton({
  tab,
  selected,
  onSelect,
  onClose,
}: {
  tab: PdfTab;
  selected: boolean;
  onSelect: (documentId: number) => void;
  onClose: (documentId: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.documentId,
    data: { type: "pdf-tab", tab },
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-pdf-tab-id={tab.documentId}
      className={`pdf-tab${selected ? " is-active" : ""}`}
      title={tab.name}
      {...attributes}
      {...listeners}
      role="tab"
      aria-selected={selected}
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        onClose(tab.documentId);
      }}
      onClick={() => onSelect(tab.documentId)}
    >
      <PdfTabFace tab={tab} selected={selected} onClose={onClose} />
    </div>
  );
}

function PdfTabFace({
  tab,
  selected,
  onClose,
  detaching = false,
}: {
  tab: PdfTab;
  selected: boolean;
  onClose?: (documentId: number) => void;
  detaching?: boolean;
}) {
  return (
    <span className={`pdf-tab-face${selected ? " is-active" : ""}`}>
      {detaching && <ExternalLink size={12} className="pdf-tab-detach-icon" aria-hidden />}
      <span className="pdf-tab-name">{tab.name}</span>
      {onClose && (
        <button
          type="button"
          className="pdf-tab-close"
          aria-label={`Close ${tab.name}`}
          title="Close"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onClose(tab.documentId);
          }}
        >
          <X size={12} aria-hidden />
        </button>
      )}
    </span>
  );
}
