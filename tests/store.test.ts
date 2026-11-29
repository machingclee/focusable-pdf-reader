import { describe, expect, test } from "bun:test";
import { apiErrorMessage } from "../src/store/api/baseApi";
import appSlice, {
  PDF_SCROLL_HISTORY_LIMIT,
  PDF_SCROLL_SLACK_PX,
  activePdfScrollBand,
  activePdfScrollNotes,
  activePdfScrollOffset,
  clearBackend,
  clearPdfScrollPositions,
  goToNextPdfScroll,
  goToPreviousPdfScroll,
  recordNotesScrollPosition,
  recordPdfScrollPosition,
  setBackend,
  settleActivePdfScroll,
  type PdfNotesPlace,
  type PdfScrollBand,
} from "../src/store/slices/appSlice";

const emptyScroll = { pdfScrollPositions: [], pdfScrollIndex: -1 };

/**
 * A resting offset, as the scroller reports one.
 *
 * The band and the notes column are parts of a mark, but most of what the slice does
 * is about offsets, so the cases that are not about them say `null` here and get on
 * with it.
 */
const at = (top: number, band: PdfScrollBand | null = null, notes: PdfNotesPlace | null = null) =>
  recordPdfScrollPosition({ top, band, notes });

/** A band locked to a passage on page 1, standing for saved strip 7. */
const bandOnStrip = (fracY: number): PdfScrollBand => ({
  heightPt: 120,
  stripId: 7,
  lock: { page: 1, fracY },
  centerFrac: null,
});

describe("appSlice", () => {
  test("starts without backend credentials", () => {
    expect(appSlice.reducer(undefined, { type: "@@init" })).toEqual({
      backendBaseUrl: null,
      backendToken: null,
      ...emptyScroll,
    });
  });

  test("keeps the resolved address and token, and can clear them", () => {
    const withBackend = appSlice.reducer(
      undefined,
      setBackend({ baseUrl: "http://127.0.0.1:4317", token: "abc123" }),
    );
    expect(withBackend).toEqual({
      backendBaseUrl: "http://127.0.0.1:4317",
      backendToken: "abc123",
      ...emptyScroll,
    });

    expect(appSlice.reducer(withBackend, clearBackend())).toEqual({
      backendBaseUrl: null,
      backendToken: null,
      ...emptyScroll,
    });
  });

  test("accepts a backend without a token (dev mode)", () => {
    const withBackend = appSlice.reducer(undefined, setBackend({ baseUrl: "http://127.0.0.1:4317", token: null }));
    expect(withBackend.backendToken).toBeNull();
  });

  test("appends a scroll mark whose prev is the previous current", () => {
    const seeded = appSlice.reducer(undefined, at(0));
    expect(seeded.pdfScrollPositions).toEqual([{ prev: 0, current: 0, band: null, notes: null }]);
    expect(seeded.pdfScrollIndex).toBe(0);

    const moved = appSlice.reducer(seeded, at(480));
    expect(moved.pdfScrollPositions).toEqual([
      { prev: 0, current: 0, band: null, notes: null },
      { prev: 0, current: 480, band: null, notes: null },
    ]);
    expect(moved.pdfScrollIndex).toBe(1);

    const again = appSlice.reducer(moved, at(1200.4));
    expect(again.pdfScrollPositions[2]).toEqual({ prev: 480, current: 1200, band: null, notes: null });
    expect(again.pdfScrollIndex).toBe(2);
  });

  test("does not record the same resting offset, or a value that is not a number", () => {
    const seeded = appSlice.reducer(undefined, at(80));
    const same = appSlice.reducer(seeded, at(80.2));
    expect(same.pdfScrollPositions).toHaveLength(1);

    const nan = appSlice.reducer(same, at(Number.NaN));
    expect(nan).toBe(same);
  });

  test("walks backward and forward across the marks", () => {
    let state = appSlice.reducer(undefined, at(0));
    state = appSlice.reducer(state, at(100));
    state = appSlice.reducer(state, at(250));

    state = appSlice.reducer(state, goToPreviousPdfScroll());
    expect(state.pdfScrollIndex).toBe(1);
    expect(state.pdfScrollPositions[state.pdfScrollIndex]?.current).toBe(100);

    state = appSlice.reducer(state, goToNextPdfScroll());
    expect(state.pdfScrollIndex).toBe(2);
    expect(state.pdfScrollPositions[state.pdfScrollIndex]?.current).toBe(250);

    const stuckBack = appSlice.reducer(
      appSlice.reducer(state, goToPreviousPdfScroll()),
      goToPreviousPdfScroll(),
    );
    expect(appSlice.reducer(stuckBack, goToPreviousPdfScroll()).pdfScrollIndex).toBe(0);
    expect(appSlice.reducer(state, goToNextPdfScroll()).pdfScrollIndex).toBe(2);
  });

  test("a new offset after stepping back drops the marks ahead of it", () => {
    let state = appSlice.reducer(undefined, at(0));
    state = appSlice.reducer(state, at(100));
    state = appSlice.reducer(state, at(200));
    state = appSlice.reducer(state, at(300));
    state = appSlice.reducer(state, goToPreviousPdfScroll());
    state = appSlice.reducer(state, goToPreviousPdfScroll());
    state = appSlice.reducer(state, at(150));

    expect(state.pdfScrollPositions.map((mark) => mark.current)).toEqual([0, 100, 150]);
    expect(state.pdfScrollPositions[2]).toEqual({ prev: 100, current: 150, band: null, notes: null });
    expect(state.pdfScrollIndex).toBe(2);
  });

  test("keeps at most 100 marks, dropping the oldest", () => {
    let state = appSlice.reducer(undefined, { type: "@@init" });
    for (let i = 0; i <= PDF_SCROLL_HISTORY_LIMIT + 5; i += 1) {
      state = appSlice.reducer(state, at(i * 10));
    }
    const newest = (PDF_SCROLL_HISTORY_LIMIT + 5) * 10;
    expect(state.pdfScrollPositions).toHaveLength(PDF_SCROLL_HISTORY_LIMIT);
    expect(state.pdfScrollPositions[0]?.current).toBe(60);
    expect(state.pdfScrollPositions.at(-1)).toEqual({
      prev: newest - 10,
      current: newest,
      band: null,
      notes: null,
    });
    expect(state.pdfScrollIndex).toBe(PDF_SCROLL_HISTORY_LIMIT - 1);
  });

  test("settles the active mark when the scroller clamps, and can clear the list", () => {
    let state = appSlice.reducer(undefined, at(0));
    state = appSlice.reducer(state, at(4000));
    state = appSlice.reducer(state, goToPreviousPdfScroll());
    state = appSlice.reducer(state, settleActivePdfScroll(12));
    expect(state.pdfScrollPositions[0]).toEqual({ prev: 0, current: 12, band: null, notes: null });
    expect(state.pdfScrollPositions[1]?.prev).toBe(12);
    expect(state.pdfScrollPositions).toHaveLength(2);

    const cleared = appSlice.reducer(state, clearPdfScrollPositions());
    expect(cleared.pdfScrollPositions).toEqual([]);
    expect(cleared.pdfScrollIndex).toBe(-1);
  });

  test("a mark remembers the band it was read with, and walking back finds it", () => {
    let state = appSlice.reducer(undefined, at(0));
    state = appSlice.reducer(state, at(900, bandOnStrip(0.42)));

    expect(state.pdfScrollPositions[1]?.band).toEqual(bandOnStrip(0.42));
    expect(activePdfScrollBand(state)).toEqual(bandOnStrip(0.42));

    state = appSlice.reducer(state, goToPreviousPdfScroll());
    expect(activePdfScrollBand(state)).toBeNull();

    state = appSlice.reducer(state, goToNextPdfScroll());
    expect(activePdfScrollBand(state)).toEqual(bandOnStrip(0.42));
  });

  test("the same offset rewritten by a band is one place, not two", () => {
    // A saved strip parked without the page moving: the place is the one already
    // in the list, and what the band was doing there is the latest answer.
    let state = appSlice.reducer(undefined, at(300));
    state = appSlice.reducer(state, at(300, bandOnStrip(0.25)));

    expect(state.pdfScrollPositions).toEqual([
      { prev: 300, current: 300, band: bandOnStrip(0.25), notes: null },
    ]);
    expect(state.pdfScrollIndex).toBe(0);
  });

  test("a pixel is not a different place, so stepping never swallows the forward marks", () => {
    // A webview reports fractional offsets, and a whole-pixel write can read back a
    // pixel away from what the mark says. Read strictly, the bookkeeping a step does
    // before it moves — "write down the place you are leaving" — would be a *new* place,
    // and a new place drops everything ahead of it: back would work, forward would have
    // nowhere to go.
    let state = appSlice.reducer(undefined, at(0));
    state = appSlice.reducer(state, at(800));
    state = appSlice.reducer(state, at(1600));
    state = appSlice.reducer(state, goToPreviousPdfScroll());
    expect(state.pdfScrollIndex).toBe(1);

    const drifted = appSlice.reducer(state, at(800 + PDF_SCROLL_SLACK_PX));
    expect(drifted.pdfScrollPositions).toHaveLength(3);
    expect(drifted.pdfScrollIndex).toBe(1);
    expect(appSlice.reducer(drifted, goToNextPdfScroll()).pdfScrollIndex).toBe(2);

    // The place the reader is actually on is kept, so a later step lands where they left.
    expect(drifted.pdfScrollPositions[1]?.current).toBe(800);
  });

  test("a place a whole pixel away is a place of its own", () => {
    let state = appSlice.reducer(undefined, at(400));
    state = appSlice.reducer(state, at(400 + PDF_SCROLL_SLACK_PX + 1));
    expect(state.pdfScrollPositions.map((mark) => mark.current)).toEqual([400, 402]);
  });

  test("a place keeps where the notes column stood, and walking back finds it", () => {
    // The reader scrolled the column while the page stood still, then clicked a card:
    // the place they left is the one the column was at.
    let state = appSlice.reducer(undefined, at(0, null, { top: 120 }));
    state = appSlice.reducer(state, at(900, bandOnStrip(0.42), { top: 640 }));

    expect(activePdfScrollNotes(state)).toEqual({ top: 640 });

    state = appSlice.reducer(state, goToPreviousPdfScroll());
    expect(activePdfScrollNotes(state)).toEqual({ top: 120 });

    state = appSlice.reducer(state, goToNextPdfScroll());
    expect(activePdfScrollNotes(state)).toEqual({ top: 640 });
  });

  test("the column's own scrolling rewrites the place the reader is on", () => {
    // A list offset without the page moving is not a new place in the document: the
    // passage is the one already recorded, and only the column beside it is news.
    let state = appSlice.reducer(undefined, at(300));
    state = appSlice.reducer(state, recordNotesScrollPosition({ top: 480, pageTop: 300 }));

    expect(state.pdfScrollPositions).toEqual([{ prev: 300, current: 300, band: null, notes: { top: 480 } }]);
    expect(state.pdfScrollIndex).toBe(0);

    state = appSlice.reducer(state, recordNotesScrollPosition({ top: 480.4, pageTop: 300 }));
    expect(state.pdfScrollPositions[0]?.notes).toEqual({ top: 480 });
  });

  test("the column's offset belongs to the page place it was measured at, to a pixel", () => {
    let state = appSlice.reducer(undefined, at(500, null, { top: 100 }));
    state = appSlice.reducer(
      state,
      recordNotesScrollPosition({ top: 240, pageTop: 500 + PDF_SCROLL_SLACK_PX }),
    );
    expect(state.pdfScrollPositions[0]?.notes).toEqual({ top: 240 });
  });

  test("a list offset belongs to the page place it was measured at", () => {
    // The click's jump landed while the list's own debounce was still waiting: that
    // offset was read beside the place the reader has left, so it is dropped rather
    // than written over the place they are at now.
    let state = appSlice.reducer(undefined, at(0, null, { top: 100 }));
    state = appSlice.reducer(state, at(900, null, { top: 200 }));
    state = appSlice.reducer(state, recordNotesScrollPosition({ top: 640, pageTop: 0 }));

    expect(state.pdfScrollPositions[1]?.notes).toEqual({ top: 200 });

    // And with no place at all — a list scrolled before the document's first mark —
    // there is nothing to rewrite.
    const empty = appSlice.reducer(undefined, recordNotesScrollPosition({ top: 640, pageTop: 0 }));
    expect(empty.pdfScrollPositions).toEqual([]);
  });

  test("a place whose band and column both moved is still one place", () => {
    let state = appSlice.reducer(undefined, at(300, null, { top: 100 }));
    state = appSlice.reducer(state, at(300, bandOnStrip(0.25), { top: 420 }));

    expect(state.pdfScrollPositions).toEqual([
      { prev: 300, current: 300, band: bandOnStrip(0.25), notes: { top: 420 } },
    ]);
  });

  test("a card clicked in the notes column leaves one place to come back to", () => {
    // The whole reason the column is part of a mark: this is the press the reader
    // wants undone — the page, the strip and the column, in one step.
    const notesAt = (top: number) => ({ top });
    let state = appSlice.reducer(undefined, at(0, null, notesAt(0)));
    state = appSlice.reducer(state, at(500, null, notesAt(100)));

    // They scrolled the column to find the card they are about to click.
    state = appSlice.reducer(state, recordNotesScrollPosition({ top: 480, pageTop: 500 }));

    // The press itself: the place it leaves, written before the jump moves anything.
    state = appSlice.reducer(state, at(500, null, notesAt(480)));

    // The jump landed: the band on the strip, and the column on its card.
    state = appSlice.reducer(state, at(900, bandOnStrip(0.42), notesAt(700)));

    // The card's line landing late describes the place being arrived at, not the one
    // being left: it rewrites this mark's column and leaves the other one alone.
    state = appSlice.reducer(state, recordNotesScrollPosition({ top: 700, pageTop: 900 }));
    expect(state.pdfScrollPositions[1]?.notes).toEqual(notesAt(480));
    expect(state.pdfScrollPositions[2]?.notes).toEqual(notesAt(700));

    state = appSlice.reducer(state, goToPreviousPdfScroll());
    expect(activePdfScrollOffset(state)).toBe(500);
    expect(activePdfScrollBand(state)).toBeNull();
    expect(activePdfScrollNotes(state)).toEqual(notesAt(480));
  });

  test("credential updates leave the scroll history alone", () => {
    let state = appSlice.reducer(undefined, at(40));
    state = appSlice.reducer(state, setBackend({ baseUrl: "http://127.0.0.1:4317", token: "abc" }));
    state = appSlice.reducer(state, clearBackend());
    expect(state.pdfScrollPositions).toEqual([{ prev: 40, current: 40, band: null, notes: null }]);
    expect(state.backendBaseUrl).toBeNull();
  });
});

describe("apiErrorMessage", () => {
  test("reads the backend's { error } envelope", () => {
    expect(apiErrorMessage({ status: 400, data: { error: "Validation failed", details: [] } })).toBe(
      "Validation failed",
    );
  });

  test("passes through resolution and network failures", () => {
    expect(apiErrorMessage({ status: "CUSTOM_ERROR", error: "the backend did not report a port" })).toBe(
      "the backend did not report a port",
    );
    expect(apiErrorMessage({ status: "FETCH_ERROR", error: "TypeError: Failed to fetch" })).toBe(
      "The backend is not reachable",
    );
  });

  test("falls back to the status code or the thrown message", () => {
    expect(apiErrorMessage({ status: 500, data: null })).toBe("Request failed (500)");
    expect(apiErrorMessage({ name: "Error", message: "boom" })).toBe("boom");
    expect(apiErrorMessage(undefined)).toBeNull();
  });
});
