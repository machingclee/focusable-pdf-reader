/**
 * When a lazily painted strip preview is close enough to be worth painting.
 *
 * A note card paints itself as soon as it is mounted (`StripThumbnail`'s `eager`):
 * a column of notes is read by scrolling, and a picture that arrives only when it is
 * reached is the card flickering in front of the reader. This file is the other
 * case — a preview standing on its own, which is painted lazily because painting one
 * means reading a PDF page and running pdf.js, and a row that scrolls past should
 * not cost that. Two questions decide it, and they live here rather than in the
 * thumbnail because both are about the *list* moving, not about one card:
 *
 * - **Is this row near the screen?** `previewInReach` reads the box the row is laid
 *   out in right now, and asks whether that box is in the window — grown by
 *   `PREVIEW_PRELOAD_PX`, so the answer is true slightly before the row is read.
 *   Measuring the window rather than the list is deliberate: the list is a scroller
 *   inside it that fills most of it anyway, and a row the list clips while the window
 *   still shows it costs one early picture — where missing a row the reader is
 *   looking at costs a blank card.
 * - **When should the question be asked again?** `whenScrollingRests` is that. An
 *   `IntersectionObserver` answers it too, and that is what the thumbnail uses
 *   first — but an observer only speaks when a row's intersection *changes*, and a
 *   flick of the wheel can carry the list past a whole row between two frames. Such
 *   a row was never intersecting while anything was sampled, so no entry is ever
 *   queued for it: it keeps its reserved, unpainted box until the reader happens to
 *   scroll it back in. Asking once the list comes to rest is what makes that
 *   impossible — a blank card is then blank only while the list is still moving.
 *
 * One listener serves every card: the checks are a handful of box reads per rest,
 * where a listener per thumbnail would be one per card on every scroll event.
 */

/**
 * How far outside the window's edge a row still counts as worth painting.
 *
 * The same margin the thumbnail's observer uses, so the two ways of being asked
 * agree about which rows are due. Wide enough to cover a screenful of slow
 * trackpad scrolling, narrow enough that a long list does not paint its whole self.
 */
export const PREVIEW_PRELOAD_PX = 240;

/**
 * How long the list has to sit still before the waiting previews look again.
 *
 * Short enough to be part of the same gesture — the reader stops, the pictures are
 * already coming — and long enough that a flick's dozens of scroll events collapse
 * into one look.
 */
const REST_MS = 120;

/** A box in viewport coordinates: `getBoundingClientRect` without the sides. */
export type Span = { top: number; bottom: number };

/**
 * Whether `box` overlaps the `viewport` band, both grown by `marginPx`.
 *
 * Pure, so the rule can be held still in the tests without a window: everything the
 * browser knows is passed in.
 */
export function boxWithinViewport(box: Span, viewport: Span, marginPx: number): boolean {
  return box.bottom > viewport.top - marginPx && box.top < viewport.bottom + marginPx;
}

/**
 * Whether this element is in view, or close enough that a small scroll would show it.
 *
 * A box with no height is not on screen at all — the notes column is hidden, not
 * unmounted, while it is closed — and painting it would paint nothing.
 */
export function previewInReach(element: Element, marginPx: number = PREVIEW_PRELOAD_PX): boolean {
  const box = element.getBoundingClientRect();
  if (!(box.height > 0)) return false;
  const height = window.innerHeight || document.documentElement.clientHeight;
  return boxWithinViewport(box, { top: 0, bottom: height }, marginPx);
}

/** The previews waiting for the list to come to rest. */
const waiting = new Set<() => void>();
/** The debounce that is still counting down, if any. */
let timer = 0;
/** Whether the one scroll listener is attached. */
let listening = false;

function lookAgain(): void {
  timer = 0;
  // A copy: a check that paints unregisters itself, and the set must not change
  // while it is being walked.
  for (const check of [...waiting]) check();
}

function onScroll(): void {
  if (timer !== 0) window.clearTimeout(timer);
  timer = window.setTimeout(lookAgain, REST_MS);
}

/**
 * Ask `check` to look again every time the list comes to rest, until the returned
 * function is called (the row was painted, or it went away).
 *
 * Captured, because the thing that scrolls is the list and not the window: its
 * scroll events do not bubble up to the window, and the list is one scroller among
 * several in the app. Passive, because nothing here can cancel a scroll.
 */
export function whenScrollingRests(check: () => void): () => void {
  waiting.add(check);
  if (!listening) {
    listening = true;
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  }

  let done = false;
  return () => {
    if (done) return;
    done = true;
    waiting.delete(check);
    // The last row that was waiting is painted or gone: nothing is left to ask.
    if (waiting.size > 0 || !listening) return;
    listening = false;
    window.removeEventListener("scroll", onScroll, { capture: true });
    if (timer !== 0) window.clearTimeout(timer);
    timer = 0;
  };
}
