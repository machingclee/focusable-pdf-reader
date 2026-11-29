/**
 * The notes column's place, kept for the scroll history.
 *
 * The column is its own scroller, in its own box, inside a component the viewer does
 * not own (`StripList`). Two things are wanted of it: the place it is at when a mark
 * is written, and putting it back at a mark's place when the reader steps. Both are
 * here, beside each other, because they are the same idea read in two directions.
 *
 * The scroller is registered rather than referenced: the list only exists while its
 * document has strips, so the box arrives and leaves with them, and a ref object
 * handed down would be a value the viewer keeps checking instead of a message saying
 * "here it is". `register` is that message, and it is what `StripList` passes to the
 * scroller's `ref`.
 *
 * Where the place is *read* matters as much as how:
 *
 * - The live offset is the truth while the list is laid out, and it is what a click
 *   in the column must record — a card can be clicked a moment after the list stopped
 *   scrolling, inside the debounce below, and the offset that click leaves must be the
 *   one on screen.
 * - When the column is closed (hidden, not unmounted) the box has no layout, so the
 *   last place it *had* is kept and used instead. That is what the column still says
 *   when it is reopened, and it is what the mark should carry.
 * - A list that has never been on screen has no place at all, and a mark written then
 *   keeps the column out of it (`null`), which leaves the column alone on the way back.
 *
 * A reader's own scrolling is recorded against the page place it happened at
 * (`recordNotesScrollPosition`), rewritten in place rather than appended: the page has
 * not moved, so the passage is the one already in the list and only the column's
 * offset is news. It waits for the list to rest, for the same reason the page's own
 * recorder does — a flick through the notes is one place, not thirty.
 */
import { useCallback, useEffect, useRef } from "react";
import { notesPlaceChanged, notesPlaceOffset, notesPlaceSnapshot } from "../../notesPlace";
import { useAppDispatch } from "../../store/hooks";
import {
  recordNotesScrollPosition,
  type PdfNotesPlace,
} from "../../store/slices/appSlice";

/**
 * How long the notes list has to sit still before its offset is written to the place.
 *
 * The same beat as the page's (`PDF_SCROLL_RECORD_MS`), because they are the two
 * halves of one place: a step should read a column that had come to rest, not the
 * middle of a flick.
 */
const NOTES_PLACE_RECORD_MS = 300;

export type NotesScrollPlaceOptions = {
  /**
   * The page area's offset, read when the list is recorded.
   *
   * A list offset belongs to the page place it was measured at, and the store drops a
   * record whose page has moved since (`recordNotesScrollPosition`).
   */
  pageTop: () => number;
  /**
   * Whether the column's offset may be written down at all right now.
   *
   * False while a jump is in flight — a card just clicked, the page about to move —
   * because the list is scrolling to the card the press asked for and that offset
   * belongs to the place being *arrived at*, not the one being left. Writing it now
   * would put the card's line on the place the reader came from, and the step back
   * would then land with the column already showing the card they were leaving.
   */
  canRecord: () => boolean;
};

export type NotesScrollPlace = {
  /**
   * Where the column stands, as a mark should remember it — or null when it has never
   * been on screen, which keeps the column out of the mark.
   */
  read: () => PdfNotesPlace | null;
  /**
   * Put the column at a mark's place.
   *
   * `null` — a mark read with the column closed — leaves it exactly where it is: the
   * place says nothing about the list, so there is nothing to put back.
   */
  apply: (place: PdfNotesPlace | null) => void;
  /** The list's scroller, handed over by `StripList`'s `ref`. */
  register: (node: HTMLDivElement | null) => void;
};

export function useNotesScrollPlace({ pageTop, canRecord }: NotesScrollPlaceOptions): NotesScrollPlace {
  const dispatch = useAppDispatch();
  /** The box that is the list, while there is one. */
  const node = useRef<HTMLDivElement | null>(null);
  /** The last place the column is known to have been at. */
  const known = useRef<PdfNotesPlace | null>(null);
  /** The recording debounce. */
  const timer = useRef(0);
  /** Read at the moment of the write, so the handlers never capture a stale page. */
  const latestPageTop = useRef(pageTop);
  latestPageTop.current = pageTop;
  const latestCanRecord = useRef(canRecord);
  latestCanRecord.current = canRecord;

  const read = useCallback((): PdfNotesPlace | null => {
    const scroller = node.current;
    if (scroller) {
      const place = notesPlaceSnapshot({
        top: scroller.scrollTop,
        viewportHeight: scroller.clientHeight,
      });
      // Closed is the case this falls back for: a hidden box reports no height and no
      // offset, and the place it last had is the one it will have again.
      if (place) known.current = place;
    }
    return known.current;
  }, []);

  const apply = useCallback((place: PdfNotesPlace | null) => {
    const scroller = node.current;
    if (!place || !scroller) return;
    // Nothing to write into: the column is closed (hidden, so no layout box) and the
    // offset would be dropped. It keeps the place it has, and the mark it came from
    // keeps its own.
    if (scroller.clientHeight <= 0) return;
    const wanted = notesPlaceOffset(place, scroller.scrollHeight - scroller.clientHeight);
    if (wanted === null) return;
    // Already there: the write would only emit a scroll event for a place the reader
    // is standing on.
    if (!notesPlaceChanged({ top: scroller.scrollTop }, wanted)) return;
    scroller.scrollTop = wanted;
    // What the list took, not what it was asked for: the row heights of a list that has
    // changed shape since can clamp the write, and a later mark should agree with what
    // is on screen.
    const landed = notesPlaceSnapshot({
      top: scroller.scrollTop,
      viewportHeight: scroller.clientHeight,
    });
    if (landed) known.current = landed;
  }, []);

  /**
   * The reader scrolled the list. Record the place it comes to rest at, against the
   * page place it is resting beside.
   */
  const onScroll = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      // A jump in flight means this offset belongs to a place the reader is arriving
      // at. The mark for it is written when the page rests there, and it reads the
      // column again at that point.
      if (!latestCanRecord.current()) return;
      const place = read();
      if (!place) return;
      dispatch(recordNotesScrollPosition({ top: place.top, pageTop: latestPageTop.current() }));
    }, NOTES_PLACE_RECORD_MS);
  }, [dispatch, read]);

  /** Stable, so the list's `ref` is not detached and reattached on every render. */
  const register = useCallback(
    (scroller: HTMLDivElement | null) => {
      const previous = node.current;
      if (previous === scroller) return;
      if (previous) previous.removeEventListener("scroll", onScroll);
      node.current = scroller;
      if (!scroller) {
        // No list: the place belonged to the document it was listing, and the next
        // one starts with a list of its own.
        window.clearTimeout(timer.current);
        known.current = null;
        return;
      }
      scroller.addEventListener("scroll", onScroll, { passive: true });
      // A list that arrives already scrolled (a rebuilt list, a column reopened) is a
      // place at once, without waiting for a scroll nobody made.
      const place = notesPlaceSnapshot({ top: scroller.scrollTop, viewportHeight: scroller.clientHeight });
      if (place) known.current = place;
      // And the place it arrives at is written down, through the same debounce: a
      // document opens on a place whose column is at the top of a list the reader has
      // not scrolled yet, and that is still where the column was.
      onScroll();
    },
    [onScroll],
  );

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      node.current?.removeEventListener("scroll", onScroll);
    },
    [onScroll],
  );

  return { read, apply, register };
}
