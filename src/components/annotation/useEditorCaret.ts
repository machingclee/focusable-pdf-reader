/**
 * The caret belongs to the box that was opened to be typed in.
 *
 * Both of the boxes a pin is written in are created by a press — the sheet that stands
 * where the writing stands (`AnnotationInlineEditor`), and the box a **new** pin is
 * written in (`AnnotationEditor`) — and both open to be typed into, so both have to own
 * the caret before the reader starts writing. It is not enough to ask once:
 *
 * - the press that opened the box has not finished when the box mounts, and the rest of
 *   it can take the caret back (`MarkdownCodeEditor`'s own retry, for the same reason);
 * - another field may still be letting go. The notes column's card editor is *moved*
 *   off-screen rather than unmounted, so cancelling a note can leave its pane holding
 *   the caret unless it is told to let go (`editorCaret.ts` is the whole of that story).
 *
 * A box that paints itself and takes nothing is a box the reader types into nowhere:
 * the letters land in the parked field, and from the reader's side the editor simply
 * does not accept typing. That is the bug this hook exists for — and it is why the
 * question is asked again on the next two frames rather than once at mount.
 *
 * It is asked *against the document's caret*, not against a click: a caret that is
 * already inside the box is nobody's to take, so a press that has landed in the field —
 * the way a click puts one in a text box — is left exactly where the reader put it, and
 * a reader who has moved on in the meantime is not overruled.
 */
import { useEffect, type RefObject } from "react";
import { takeCaret } from "../../editorCaret";
import type { MonacoEditor } from "../../markdown/monaco";

/** Monaco's own input element: the one it types into, hidden behind every pane. */
const MONACO_INPUT_CLASS = "inputarea";

export function useEditorCaret(
  /** The box: everything the caret may land in is inside it. */
  boxRef: RefObject<HTMLElement | null>,
  /** The pane Monaco gave this box, once it has mounted. */
  paneRef: RefObject<MonacoEditor | null>,
  /**
   * The box's own identity, when one box is reused for more than one pin: a new one is
   * a new thing to be typed into. Absent, the box is typed into once, at mount.
   */
  openedOn?: unknown,
): void {
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;

    /**
     * Take the caret, and take it *from* whatever else has it.
     *
     * Asking nicely is not enough when the field that has the caret is one nobody can
     * see. The notes column's card editor is moved off-screen rather than closed, and
     * Monaco's input is a `<textarea>` per editor: while that hidden one is the
     * document's active element, every letter the reader types lands in it and the box
     * in front of them looks like it takes no typing. So a Monaco input outside this
     * box is given up first — `blur()` is what tells Monaco, and the browser, that the
     * keyboard is free.
     */
    const take = () => {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        !box.contains(active) &&
        active.classList.contains(MONACO_INPUT_CLASS)
      ) {
        active.blur();
      }
      takeCaret(
        box,
        () => document.activeElement,
        paneRef.current,
        // The field standing in for the pane while Monaco's chunk is on its way — and
        // the same words, answering the same keys, if the pane never stood up.
        box.querySelector<HTMLElement>("textarea"),
      );
    };

    take();
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      take();
      second = window.requestAnimationFrame(take);
    });

    /* A press inside the box is the box's, however the caret got lost: when the other
       editor closed, when this one was opened by the press that also opened that one,
       or when the reader came back to it after typing somewhere else. Asking again a
       frame after the press costs nothing when the caret is already right (`takeCaret`
       stops at the first "the caret is mine"), and it is the difference between a field
       that answers the next keystroke and one that does not. */
    const onPress = () => {
      window.requestAnimationFrame(take);
    };
    box.addEventListener("pointerdown", onPress, true);

    return () => {
      box.removeEventListener("pointerdown", onPress, true);
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [boxRef, paneRef, openedOn]);
}
