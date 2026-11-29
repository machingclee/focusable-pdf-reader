import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

/**
 * Credentials for the local backend.
 *
 * Kept in memory only on purpose. The packaged app generates a fresh token on
 * every launch (`src-tauri/src/lib.rs`) and the sidecar listens on an
 * OS-chosen port, so persisting either would be stale — and localStorage is
 * the wrong place for a secret. `baseApi` fills this in the first time it
 * resolves the target, so components can read it with `useAppSelector`.
 */
export type BackendCredentials = {
  baseUrl: string;
  token: string | null;
};

/**
 * The reading band as one scroll mark had it.
 *
 * A place is where the page is **and** what the reader was doing there: the band's
 * height, the saved strip it stood for, and the passage it was locked to. Walking
 * back to a mark with the offset alone would leave the band wherever the reader
 * last put it — over a passage that has since scrolled away, or naming the wrong
 * card — which is why a step restores this beside the scroll.
 */
export type PdfScrollBand = {
  /** The band's height, in PDF points. */
  heightPt: number;
  /** The saved strip it stood for, or null when the band was the reader's own. */
  stripId: number | null;
  /** The passage it was locked to, in page points, or null for open stage. */
  lock: { page: number; fracY: number } | null;
  /**
   * Its centre as a fraction of the stage's height, when it had no lock.
   *
   * A fraction rather than pixels: a mark outlives the window size it was taken at,
   * and the band should come back at the same place in the reading area.
   */
  centerFrac: number | null;
};

/**
 * The notes column as one scroll mark had it.
 *
 * A place is not only the page. Clicking a card in "Notes of this PDF" takes the
 * reader to that strip's passage, and the click is a place they *left*: the list was
 * scrolled to wherever they had found that card, in a column standing beside the
 * page. Walking back has to put the column back there too — otherwise the page
 * returns to the passage while the column stays on the card they have just come
 * away from, which reads as a step that only half worked.
 */
export type PdfNotesPlace = {
  /** The notes list's resting vertical offset, in CSS px. */
  top: number;
};

/**
 * One resting place in the open PDF, and the place it was reached from.
 *
 * `current` is the scroller's vertical offset in CSS pixels. `prev` is the
 * `current` of the mark before it (or the same value, for the first mark of a
 * document, which is only there so the next move has something to point back at).
 * The back button walks to `prev`; the forward button walks to a later `current`.
 * `band` is the reading band this place was read with, or null when focus mode was
 * off there; `notes` is where the notes column stood, or null when it was not part
 * of the place (closed, in a window of its own, or no list yet).
 */
export type PdfScrollMark = {
  prev: number;
  current: number;
  band: PdfScrollBand | null;
  notes: PdfNotesPlace | null;
};

/** One resting place, as the scroller reports it. */
export type PdfScrollRecord = {
  /** The scroller's offset at rest, in CSS px. */
  top: number;
  /** The reading band at that offset, or null when it was not drawn. */
  band: PdfScrollBand | null;
  /** The notes column's place at that offset, or null when it has none. */
  notes: PdfNotesPlace | null;
};

/**
 * The notes column coming to rest, and the page place it came to rest at.
 *
 * A list offset means nothing on its own — it belongs to the page place it was
 * measured at — so the page's offset travels with it. A record whose page has moved
 * since (the reader clicked a card, and the jump landed while this was still waiting
 * out its debounce) is dropped rather than written over the place they are at now.
 */
export type PdfNotesRecord = {
  /** The notes list's offset at rest, in CSS px. */
  top: number;
  /** The page area's offset when the list stopped. */
  pageTop: number;
};

/** How many resting positions a document keeps. Older marks fall off the front. */
export const PDF_SCROLL_HISTORY_LIMIT = 100;

/**
 * How close two offsets have to be to be the same place.
 *
 * Not equality. A webview reports `scrollTop` to fractions of a pixel — a zoom, a
 * device pixel ratio and the page column's own offsets all leave a fraction behind —
 * and a write of a whole pixel can read back a pixel away from what the mark says.
 * Read strictly, that difference is a *different place*: a step back would write a
 * mark for the place it was leaving and drop everything ahead of it, and the forward
 * button would then have nothing to go to. A place is something a reader perceives,
 * and a pixel is not: this is the same slack `restoreLanded` gives the restore.
 */
export const PDF_SCROLL_SLACK_PX = 1;

/** Is this offset the place `mark` stands on? */
function samePlace(mark: { current: number }, offset: number): boolean {
  return Math.abs(mark.current - offset) <= PDF_SCROLL_SLACK_PX;
}

interface AppState {
  backendBaseUrl: string | null;
  backendToken: string | null;
  /**
   * Resting vertical offsets for the open PDF, oldest first.
   * Session-only: a reload, and opening another document, start this over.
   * Offsets are CSS pixels of that document at the zoom they were taken, so
   * they are cleared with the document rather than kept beside the credentials.
   */
  pdfScrollPositions: PdfScrollMark[];
  /**
   * Which mark the viewer is standing on. `-1` when the list is empty.
   * Back and forward move this; a new resting offset appends (and drops any
   * marks that were ahead of here, the way a browser drops its forward stack).
   */
  pdfScrollIndex: number;
}

const initialState: AppState = {
  backendBaseUrl: null,
  backendToken: null,
  pdfScrollPositions: [],
  pdfScrollIndex: -1,
};

function scrollOffset(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value));
}

/**
 * A notes column's place, as it is kept.
 *
 * A list offset is turned into the same whole-pixel, non-negative number the page's
 * is, and a place that is not a number is no place at all — the column had no
 * readable offset, which is a mark that leaves the column alone.
 */
function notesPlace(value: PdfNotesPlace | null | undefined): PdfNotesPlace | null {
  if (!value) return null;
  const top = scrollOffset(value.top);
  return top === null ? null : { top };
}

export const appSlice = createSlice({
  name: "app",
  initialState,
  reducers: {
    setBackend: (state, action: PayloadAction<BackendCredentials>) => {
      state.backendBaseUrl = action.payload.baseUrl;
      state.backendToken = action.payload.token;
    },
    clearBackend: (state) => {
      state.backendBaseUrl = null;
      state.backendToken = null;
    },
    /**
     * Remember a resting vertical offset, the band it was read with, and where the
     * notes column stood.
     *
     * The new mark's `prev` is the latest `current` (the place we were standing),
     * and its `current` is the offset passed in. The same place twice — within
     * {@link PDF_SCROLL_SLACK_PX}, because a webview's offsets carry fractions — is
     * not a new place: what the band was doing there *is* the latest answer, so a
     * saved strip parked without the page moving rewrites that mark's band instead of
     * appending a second place, and the column's place is rewritten with it for the
     * same reason. A mark recorded after stepping backward replaces the marks that
     * were ahead of the step, and the list never grows past
     * {@link PDF_SCROLL_HISTORY_LIMIT}.
     */
    recordPdfScrollPosition: (state, action: PayloadAction<PdfScrollRecord>) => {
      const current = scrollOffset(action.payload.top);
      if (current === null) return;
      const band = action.payload.band ?? null;
      const notes = notesPlace(action.payload.notes);

      const index = state.pdfScrollIndex;
      const active = index >= 0 ? state.pdfScrollPositions[index] : undefined;
      if (active && samePlace(active, current)) {
        active.band = band;
        active.notes = notes;
        return;
      }

      if (index >= 0 && index < state.pdfScrollPositions.length - 1) {
        state.pdfScrollPositions.splice(index + 1);
      }

      const prev =
        state.pdfScrollPositions[state.pdfScrollPositions.length - 1]?.current ?? current;
      state.pdfScrollPositions.push({ prev, current, band, notes });
      const overflow = state.pdfScrollPositions.length - PDF_SCROLL_HISTORY_LIMIT;
      if (overflow > 0) state.pdfScrollPositions.splice(0, overflow);
      state.pdfScrollIndex = state.pdfScrollPositions.length - 1;
    },
    /**
     * The notes column came to rest while the page stood still: that is where the
     * column was at the place the reader is standing on.
     *
     * Never a new mark. A list offset on its own is not a place in the document —
     * the page has not moved, so the passage is the one already recorded; what
     * changed is where the reader was looking in the column beside it. The record is
     * dropped when the page has moved since it was measured, because then it belongs
     * to a place the reader has left and the mark it would rewrite is a different one.
     */
    recordNotesScrollPosition: (state, action: PayloadAction<PdfNotesRecord>) => {
      const top = scrollOffset(action.payload.top);
      const pageTop = scrollOffset(action.payload.pageTop);
      if (top === null || pageTop === null) return;
      const index = state.pdfScrollIndex;
      const mark = index >= 0 ? state.pdfScrollPositions[index] : undefined;
      if (!mark || !samePlace(mark, pageTop)) return;
      if (mark.notes?.top === top) return;
      mark.notes = { top };
    },
    /** Step onto the previous mark. The view then scrolls to that mark's `current`. */
    goToPreviousPdfScroll: (state) => {
      if (state.pdfScrollIndex > 0) state.pdfScrollIndex -= 1;
    },
    /** Step onto the next mark. The view then scrolls to that mark's `current`. */
    goToNextPdfScroll: (state) => {
      if (state.pdfScrollIndex >= 0 && state.pdfScrollIndex < state.pdfScrollPositions.length - 1) {
        state.pdfScrollIndex += 1;
      }
    },
    /**
     * The scroller could not take the offset we just stepped to (the document
     * is shorter than the stored place). Rewrite that mark so the clamped
     * offset is the place we are standing, without appending a new one.
     */
    settleActivePdfScroll: (state, action: PayloadAction<number>) => {
      const current = scrollOffset(action.payload);
      const index = state.pdfScrollIndex;
      const mark = index >= 0 ? state.pdfScrollPositions[index] : undefined;
      if (current === null || !mark || mark.current === current) return;
      mark.current = current;
      const next = state.pdfScrollPositions[index + 1];
      if (next) next.prev = current;
    },
    clearPdfScrollPositions: (state) => {
      state.pdfScrollPositions = [];
      state.pdfScrollIndex = -1;
    },
  },
});

export const {
  setBackend,
  clearBackend,
  recordPdfScrollPosition,
  recordNotesScrollPosition,
  goToPreviousPdfScroll,
  goToNextPdfScroll,
  settleActivePdfScroll,
  clearPdfScrollPositions,
} = appSlice.actions;

/** The vertical offset the back/forward step just landed on, if the list has one. */
export function activePdfScrollOffset(state: AppState): number | null {
  const mark = state.pdfScrollPositions[state.pdfScrollIndex];
  return mark ? mark.current : null;
}

/**
 * The band that offset was read with.
 *
 * `null` means focus mode was off at that place — a step turns the band off, the
 * same way it turns it back on for a mark that had one: the mark is the place as
 * the reader left it, not the place as they are standing now.
 */
export function activePdfScrollBand(state: AppState): PdfScrollBand | null {
  const mark = state.pdfScrollPositions[state.pdfScrollIndex];
  return mark ? mark.band : null;
}

/**
 * Where the notes column stood at that place, or null when it was not part of it.
 *
 * The same rule as the band: the column is put back where the reader left it, and a
 * place read with no column on screen leaves the column alone rather than dragging it
 * somewhere the reader never had it.
 */
export function activePdfScrollNotes(state: AppState): PdfNotesPlace | null {
  const mark = state.pdfScrollPositions[state.pdfScrollIndex];
  return mark ? mark.notes : null;
}

export default appSlice;
