/**
 * The box a **new** pin is written in, at the pointer that placed it.
 *
 * What it holds is markdown, the same writing a note holds: the content beside the
 * pin is rendered by the note card's pipeline, so a heading, a list or a
 * `[note:<id>]` written here appears as that on the page. So the field is the app's
 * markdown editor — the pane a note is written in, `AnnotationCodeEditor`, worn dark
 * because this box is chrome standing over the page rather than paper lying on it.
 * What is written here can be marked up as it is written there: a selection wrapped in
 * `*` or backticks, a picture pasted in, the native IME path. Retyping markdown into a
 * plain field, blind to its own markup, is the one thing a pin's writing should not be.
 *
 * The box opens on a few lines and grows with the writing, up to the room the window
 * leaves below it (`annotationDraftBox.ts`). It is measured **once**, at the press that
 * placed it: a box that moved its own top edge as lines were added would be a box
 * sliding out from under the reader's hand, so what changes with the writing is its
 * bottom.
 *
 * Its type is the **page's**, not the chrome's: `annotationDraftFontPx` gives the size
 * the pin will be drawn at on this page — 9 pt times the zoom — so the sentence typed
 * here is the sentence pinned there. The header and the footer around it keep the
 * window's own 13px, because they are controls rather than writing.
 *
 * It is opened by a click on empty paper with the annotation tool armed, and by that
 * alone. A pin that already exists is *changed* rather than written: double-clicking
 * it turns its own words into an editor standing on the page
 * (`AnnotationInlineEditor`), because there is a place to write in and a paragraph
 * around it that should not be covered by a box.
 *
 * Portalled to `document.body` for the reason every menu in this app is: the page it
 * opens over lives inside a scroller, a zoomed column and a stacking context of its
 * own, and a box positioned against the pointer means the same coordinates in the
 * viewport's space. It is anchored where the pointer was, kept on screen at the
 * window's edge, and dismissed by a press outside it or by Escape.
 *
 * Escape is answered by `App`, not here: the key handler that owns the page's own
 * Escape layers runs before this box is reached (and in the capture phase, ahead of
 * Monaco), and two handlers cancelling the same draft would be one too many. `⌘↵` /
 * `Ctrl+↵` and `⌘S` / `Ctrl+S` save, as on every markdown surface in the app — Enter
 * cannot, because Enter is how a markdown line is started.
 */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  annotationDraftFloor,
  annotationDraftHeight,
  annotationDraftLineHeight,
} from "../../annotationDraftBox";
import { useMarkdownShortcuts } from "../../markdown/useMarkdownShortcuts";
import { SHORTCUT } from "../../shortcutHints";

/**
 * The pane itself, in its own chunk: Monaco has no business in the bundle of a viewer
 * that may never pin anything. It is the same module a pin's in-place editor loads, so
 * a reader who has opened one already has the other.
 */
const AnnotationCodeEditor = lazy(() =>
  import("./AnnotationCodeEditor").then((module) => ({
    default: module.AnnotationCodeEditor,
  })),
);

/** How far the box keeps from the window's edge, in CSS px. */
const EDGE_PX = 8;

/** How far it opens from the pointer, so the click itself is not covered. */
const ANCHOR_OFFSET_PX = 10;

export type AnnotationEditorProps = {
  /** Viewport coordinates of the press that opened it. */
  x: number;
  y: number;
  /** The page the pin is on, said in the box so a far-away one is not a mystery. */
  page: number;
  /**
   * The type the box writes in, in CSS px: the size the pin will be **drawn** at on
   * this page (`annotationDraftFontPx`).
   *
   * The box is not a document of its own — it is the first look at the writing that
   * is about to stand on the page — so its type is the page's type, not the chrome's.
   * A box that typed at its own size made the reader shrink the pin after every save
   * to undo a jump they never asked for.
   */
  fontSize: number;
  /** What the box starts with. */
  text: string;
  /** A write is in flight: the box stays put and says so. */
  saving: boolean;
  /** Why the last write did not land, if it did not. */
  error: string | null;
  onSave: (text: string) => void;
  onCancel: () => void;
};

export function AnnotationEditor({
  x,
  y,
  page,
  fontSize,
  text,
  saving,
  error,
  onSave,
  onCancel,
}: AnnotationEditorProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  /** The clipped frame around the pane: this is the height the text needs. */
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState(text);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [position, setPosition] = useState({ left: x + ANCHOR_OFFSET_PX, top: y + ANCHOR_OFFSET_PX });
  /**
   * The measurements the height rules are read against: the text's own height as last
   * reported, and the room the window leaves below the box. Both are refs because the
   * height arrives from a Monaco callback that must read the current numbers without
   * being rebuilt, and because neither may cause a render: a state write per line
   * re-rendered the box and the pane with it.
   */
  const measured = useRef({ content: 0, room: 0 });
  const savingRef = useRef(saving);
  savingRef.current = saving;

  /**
   * The height the frame needs for `contentHeight`, written straight onto the element.
   *
   * The pane inside is given the frame's own height, so the frame growing is the editor
   * growing — no relayout of Monaco's model, and no state to re-render the pane with.
   */
  const applyHeight = useCallback(
    (contentHeight: number) => {
      const frame = frameRef.current;
      if (!frame) return;
      measured.current.content = contentHeight;
      const next = annotationDraftHeight(contentHeight, fontSize, measured.current.room);
      // Sub-pixel reports would still cost a layout; only a real change is worth one.
      if (Math.abs(frame.getBoundingClientRect().height - next) < 0.5) return;
      frame.style.height = `${next}px`;
    },
    [fontSize],
  );

  /**
   * Place the box, and decide how far it may grow, from the press that opened it.
   *
   * The frame is put back on its floor first, so the room left below the box is a
   * function of where the window is and not of what has been typed since: a long
   * first sentence must not shrink the space the sentence after it is written in.
   * The floor is computed from the box's own type, so a zoom that changes the type
   * while the box is open takes the floor with it.
   */
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const frame = frameRef.current;
    const floor = annotationDraftFloor(fontSize);
    if (frame) frame.style.height = `${floor}px`;

    const rect = box.getBoundingClientRect();
    const left = Math.min(x + ANCHOR_OFFSET_PX, window.innerWidth - rect.width - EDGE_PX);
    const top = Math.min(y + ANCHOR_OFFSET_PX, window.innerHeight - rect.height - EDGE_PX);
    // Above and left of the pointer when the window has no room below and right:
    // a box with half of itself outside the window cannot be written in.
    const placedLeft = Math.max(EDGE_PX, left < EDGE_PX ? x - rect.width - ANCHOR_OFFSET_PX : left);
    const placedTop = Math.max(EDGE_PX, top < EDGE_PX ? y - rect.height - ANCHOR_OFFSET_PX : top);
    setPosition({ left: placedLeft, top: placedTop });

    // Everything about the box that is not the frame: the header, the footer, the hint
    // and the padding around them. The frame may have all the rest of the window.
    const chrome = rect.height - (frame?.getBoundingClientRect().height ?? 0);
    measured.current.room = window.innerHeight - placedTop - EDGE_PX - chrome;
    applyHeight(measured.current.content);
  }, [applyHeight, fontSize, x, y]);

  /**
   * Write the draft, unless there is nothing to write.
   *
   * A pin with no words is a mark with nothing to read, so an empty draft is refused
   * rather than stored, and the box stays open on it.
   */
  const commit = useCallback(() => {
    if (savingRef.current) return;
    const value = draftRef.current.trim();
    if (!value) return;
    onSave(value);
  }, [onSave]);

  // Bound at the window: Monaco handles several of these keys itself and stops them
  // from bubbling, so a handler on the box would never see them.
  useMarkdownShortcuts({ onSave: commit, onSubmit: commit });

  // A press anywhere else puts the box away, the way the other menus are
  // dismissed. The draft goes with it: this box is a note being written on paper,
  // and a click that leaves the paper is the reader putting the pen down.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (boxRef.current?.contains(event.target as Node)) return;
      onCancel();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [onCancel]);

  const trimmed = draft.trim();
  const canSave = trimmed.length > 0 && !saving;

  return createPortal(
    <div
      ref={boxRef}
      className="ann-editor"
      style={{ left: position.left, top: position.top }}
      role="dialog"
      aria-label="New annotation"
      // The page under the box has its own press handlers; a press inside the box
      // is the box's, not the page's.
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <header className="ann-editor-head">
        <span className="ann-editor-title">New annotation</span>
        <span className="ann-editor-page">p.{page}</span>
      </header>
      <div className="ann-editor-frame" ref={frameRef}>
        <Suspense
          fallback={
            // While Monaco's chunk is on its way the words are still editable: a plain
            // field in the same type and the same grey, which grows with what is typed
            // into it. It is the shape a card's editor falls back to as well.
            <textarea
              className="ann-editor-field"
              value={draft}
              spellCheck
              aria-label="Annotation text"
              autoFocus
              // The box's type, on the field as well as in the pane: it stands in for
              // the pane while the chunk arrives, and the swap must cost no jump.
              style={{
                fontSize: `${fontSize}px`,
                lineHeight: `${annotationDraftLineHeight(fontSize)}px`,
              }}
              onChange={(event) => {
                setDraft(event.target.value);
                applyHeight(event.currentTarget.scrollHeight);
              }}
            />
          }
        >
          <AnnotationCodeEditor
            value={draft}
            fontSize={fontSize}
            appearance="chrome"
            // The name the field it replaced carried, so the swap costs no label.
            ariaLabel="Annotation text"
            onChange={setDraft}
            onContentHeightChange={applyHeight}
          />
        </Suspense>
      </div>
      {error && (
        <p className="ann-editor-error" role="status">
          {error}
        </p>
      )}
      <footer className="ann-editor-foot">
        <button type="button" className="primary" disabled={!canSave} onClick={commit}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
      </footer>
      <p className="ann-editor-hint">
        {SHORTCUT.chord(SHORTCUT.mod, "↵")} saves · Enter starts a line · Esc cancels
      </p>
    </div>,
    document.body,
  );
}
