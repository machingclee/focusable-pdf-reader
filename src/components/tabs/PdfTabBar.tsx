/**
 * The open PDFs, in a strip under the PDF view's toolbar.
 *
 * One window, several documents: choosing a tab shows that PDF and the notes
 * that belong to it. A single open PDF has no strip. The strip is the PDF
 * view's — the Library has no tabs.
 * A drag reorders them. The middle button, and the control at the tab's right
 * edge, close one. ⌘W closes the one on screen — the same close, from the
 * keyboard (`closeCommand.ts`). ⌘⇧T brings the closed ones back, last closed
 * first; that chord is the viewer's, not this strip's.
 */
import { useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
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
import { X } from "lucide-react";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import {
  selectActivePdfId,
  selectPdfTabs,
  tabsReordered,
  type PdfTab,
} from "../../store/slices/pdfTabsSlice";

export type PdfTabBarProps = {
  onSelect: (documentId: number) => void;
  onClose: (documentId: number) => void;
};

export function PdfTabBar({ onSelect, onClose }: PdfTabBarProps) {
  const dispatch = useAppDispatch();
  const tabs = useAppSelector(selectPdfTabs);
  const activeId = useAppSelector(selectActivePdfId);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const dragging = tabs.find((tab) => tab.documentId === draggingId) ?? null;

  if (tabs.length < 2) return null;

  const onDragStart = (event: DragStartEvent) => {
    const id = event.active.id;
    setDraggingId(typeof id === "number" ? id : null);
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setDraggingId(null);
    if (!over || active.id === over.id) return;
    const from = tabs.findIndex((tab) => tab.documentId === active.id);
    const to = tabs.findIndex((tab) => tab.documentId === over.id);
    if (from < 0 || to < 0) return;
    dispatch(tabsReordered(arrayMove(tabs, from, to).map((tab) => tab.documentId)));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDraggingId(null)}
    >
      <div
        className="pdf-tabs is-spread"
        role="tablist"
        aria-label="Open PDFs"
      >
        <SortableContext items={tabs.map((tab) => tab.documentId)} strategy={horizontalListSortingStrategy}>
          {tabs.map((tab) => (
            <PdfTabButton
              key={tab.documentId}
              tab={tab}
              selected={tab.documentId === activeId}
              onSelect={onSelect}
              onClose={onClose}
            />
          ))}
        </SortableContext>
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging ? (
          <div
            className={`pdf-tab pdf-tab-overlay${dragging.documentId === activeId ? " is-active" : ""}`}
          >
            <PdfTabFace
              tab={dragging}
              selected={dragging.documentId === activeId}
              onClose={onClose}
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
}: {
  tab: PdfTab;
  selected: boolean;
  onClose?: (documentId: number) => void;
}) {
  return (
    <span className={`pdf-tab-face${selected ? " is-active" : ""}`}>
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
