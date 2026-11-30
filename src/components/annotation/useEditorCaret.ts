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
 *   the caret unless it is told to let go (`editorCaret.ts` is the whole of that story);
 * - the box's own pane is **not there yet** when the box mounts. Monaco is a lazy
 *   chunk, so on the opening there is a `<textarea>` standing in for it, and on every
 *   opening after that there is nothing at all until Monaco has created its editor a
 *   frame or two later. Whichever it is, the box can only ask for a field that exists;
 * - and the caret can leave again with nobody asking it to. A pane mounted somewhere
 *   else takes it as it opens, WebKit moves it to `<body>` when a node that held it is
 *   taken out of the page, and the removed menu item the box was opened from is
 *   exactly such a node. None of those is a press, so nothing here is told about them.
 *
 * A box that paints itself and takes nothing is a box the reader types into nowhere:
 * the letters land in the parked field — or in `<body>`, where they are the viewer's
 * bare-letter tools instead of a sentence. That is the bug this hook exists for, so the
 * question is asked:
 *
 * 1. at mount, again on the next two frames, and once more after the frame the
 *    measure has settled, which is when Monaco's pane has usually stood up;
 * 2. a frame after a press inside the box, however the caret got lost;
 * 3. and whenever the document's caret **leaves** the box on its own — a box nobody has
 *    written in yet keeps asking, because a box that was just opened and takes nothing
 *    is the failure, not a reader who has moved on (`shouldTakeCaret`). What it takes the
 *    caret back from is another Monaco pane or from nothing at all, and never from a
 *    field the reader has asked for: pressing the find box while a pin is being written
 *    must leave the writing where it was;
 * 4. and on the first stroke of a sentence, if that stroke would otherwise land where
 *    there is no field at all. Taking the caret during the press is what keeps the
 *    letter: the browser types into whatever is focused when the handlers are done.
 *
 * Each ask is made *against the document's caret*, not against a click: a caret that
 * is already inside the box is nobody's to take, so a press that has landed in the
 * field — the way a click puts one in a text box — is left exactly where the reader put
 * it, and a reader who has moved on in the meantime is not overruled.
 */
import { useEffect, useRef, type RefObject } from "react";
import { caretInside, shouldTakeCaret, takeCaret } from "../../editorCaret";
import { isTypingTarget } from "../../isTypingTarget";
import type { MonacoEditor } from "../../markdown/monaco";

/** Monaco's own input element: the one it types into, hidden behind every pane. */
const MONACO_INPUT_CLASS = "inputarea";

/**
 * How long after mounting the box asks once more, in ms.
 *
 * Two frames cover the press that opened it; this covers the pane. Monaco creates its
 * editor in an effect of its own and focuses it there, and a box opened for the first
 * time waits for a chunk first — so the last ask is made after both have had their
 * turn, and before a reader could have typed a sentence into a field that is not
 * taking one.
 */
const SETTLE_MS = 80;

/**
 * How many times in a row the box may ask without getting the caret.
 *
 * Something that takes the caret back every frame must not be fought forever: a box
 * that spins on `focus()` is worse than one that gives up and leaves the press — which
 * always asks again — to fix it.
 */
const MAX_ATTEMPTS = 8;

export type EditorCaretOptions = {
  /**
   * The box's own identity, when one box is reused for more than one pin: a new one is
   * a new thing to be typed into. Absent, the box is typed into once, at mount.
   */
  openedOn?: unknown;
  /**
   * Nothing has been written in the box yet — it is still the one just opened, waiting
   * to be written in.
   *
   * This is what lets the hook keep asking for the caret while the box is empty and
   * stop as soon as the reader has written something or a save is in flight (see
   * `shouldTakeCaret`): a box nobody has typed in yet has no reader's caret in it to
   * protect, and a box whose words are already on their way has nothing left to ask
   * for.
   */
  untouched?: boolean;
};

export function useEditorCaret(
  /** The box: everything the caret may land in is inside it. */
  boxRef: RefObject<HTMLElement | null>,
  /** The pane Monaco gave this box, once it has mounted. */
  paneRef: RefObject<MonacoEditor | null>,
  options: EditorCaretOptions = {},
): void {
  const { openedOn, untouched = false } = options;
  // Read by the listeners below, which are installed once: the writing that fills the
  // box must not re-install them, and a frame that runs after a keystroke still has to
  // see whether the box is empty *now*.
  const untouchedRef = useRef(untouched);
  untouchedRef.current = untouched;

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;

    /** The document's caret, as the browser reports it. */
    const caret = () => document.activeElement;
    /** The field standing in for the pane while Monaco's chunk is on its way. */
    const field = () => box.querySelector<HTMLElement>("textarea");
    /** The box's own writing is holding the caret. */
    const holds = () => caretInside(box, caret());

    /**
     * The caret is gone, and it went somewhere the box may take it back from.
     *
     * Two of those: another Monaco pane — the notes column's card editor is moved
     * off-screen rather than closed, so its input can be the document's active element
     * with the reader looking at a box that takes nothing (`editorCaret.ts`) — and
     * nothing at all, which is where WebKit puts the caret when the node that held it is
     * taken out of the page. The field the box itself came from is exactly such a node.
     *
     * Anything else is a field the reader asked for: the find box, a tag filter, a
     * menu's own text field. Taking the caret back from one of those would be the box
     * overruling a press nobody made on it, which is why the question is not "has the
     * caret left" but "did it leave to a thief".
     */
    const lostToAThief = (): boolean => {
      if (holds()) return false;
      const active = caret();
      if (!(active instanceof HTMLElement)) return true;
      if (active === document.body) return true;
      return active.classList.contains(MONACO_INPUT_CLASS);
    };

    let frame = 0;
    let timer = 0;
    /** Asks in a row that did not take; a loop that never wins must stop asking. */
    let attempts = 0;
    /** A press is waiting for the next frame, which is where the caret is retaken. */
    let pressed = false;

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
    const take = (reason: "open" | "press" | "wander"): boolean => {
      // A listener can still be called for the press that is closing the box: the
      // event's listeners were collected before the unmount, and a detached box must
      // not blur anything on its way out.
      if (!box.isConnected) return false;
      if (!shouldTakeCaret({ inside: holds(), reason, untouched: untouchedRef.current })) {
        attempts = 0;
        return true;
      }
      if (reason === "wander" && !lostToAThief()) {
        attempts = 0;
        return false;
      }
      if (reason === "press") attempts = 0;
      if (attempts >= MAX_ATTEMPTS) return holds();
      attempts += 1;

      const active = caret();
      if (
        active instanceof HTMLElement &&
        !box.contains(active) &&
        active.classList.contains(MONACO_INPUT_CLASS)
      ) {
        active.blur();
      }
      takeCaret(
        box,
        caret,
        paneRef.current,
        // The field standing in for the pane while Monaco's chunk is on its way — and
        // the same words, answering the same keys, if the pane never stood up.
        field(),
      );

      if (!holds()) return false;
      attempts = 0;
      return true;
    };

    /**
     * Ask on the next frame, once.
     *
     * A frame rather than a tick: the press that opened the box is still being
     * dispatched, the menu it came from is still being taken out of the page, and a
     * focus moved in the middle of that dispatch can be moved back by the rest of it.
     */
    const schedule = (press = false) => {
      if (press) pressed = true;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const fromPress = pressed;
        pressed = false;
        take(fromPress ? "press" : "wander");
      });
    };

    take("open");
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      take("open");
      second = window.requestAnimationFrame(() => take("open"));
    });
    timer = window.setTimeout(() => take("open"), SETTLE_MS);

    /* The caret has left the box on its own — the pane's own `focus` event is not this
       hook's business (it is inside the box), so what is watched is the going. The
       question is put to the document a frame later, because a `focusout` is followed
       by the `focusin` that says where it went. */
    const onFocusOut = () => schedule();

    /* Something outside the box has taken the caret as it opened, or after it: a pane
       mounted somewhere else, a card's editor being moved back onto its card. Only the
       thieves named in `lostToAThief` are taken back from — the find box and the other
       fields a press can reach are the reader's. */
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Node && box.contains(target)) return;
      schedule();
    };

    /* A press inside the box is the box's, however the caret got lost: when the other
       editor closed, when this one was opened by the press that also opened that one,
       or when the reader came back to it after typing somewhere else. Asking again a
       frame after the press costs nothing when the caret is already right
       (`shouldTakeCaret` stops at the first "the caret is mine"), and it is the
       difference between a field that answers the next keystroke and one that does
       not. */
    const onPress = () => schedule(true);

    /* The stroke that would otherwise be lost.
       A key press with no caret in a field goes to the document — the viewer's own bare
       letters, or nowhere — so the first letter of a sentence is the one a box that
       failed to take the caret eats. Taking the caret *during* the press lets that same
       stroke land in the field, because what the browser types into is decided after
       the handlers have run. A field the reader is writing in keeps its keys; a Monaco
       pane outside the box is the thief, and the stroke there was the box's. */
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.isComposing || event.repeat) return;
      if (holds()) return;
      const target = event.target;
      const thief = target instanceof HTMLElement && target.classList.contains(MONACO_INPUT_CLASS);
      if (!thief && isTypingTarget(target)) return;
      take("wander");
    };

    box.addEventListener("pointerdown", onPress, true);
    box.addEventListener("focusout", onFocusOut);
    document.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      box.removeEventListener("pointerdown", onPress, true);
      box.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
      if (frame) window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [boxRef, paneRef, openedOn]);
}
