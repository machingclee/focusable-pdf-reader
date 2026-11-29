/**
 * The box a new pin is written in, and the numbers that size it.
 *
 * The box is *not* on the page: it opens at the pointer that placed the pin, over the
 * paper, so its height comes from the window rather than from the page — which is the
 * one thing it does not share with a pin's inline editor (`annotationEditorBox.ts`).
 * What it *does* share is the type: both write at the size the pin is drawn at, 9 pt
 * times the zoom, because what is typed there is what is pinned here.
 * That is worth pinning down: a markdown editor is handed a height in whole pixels
 * before it will lay anything out, and the rules that decide it have three awkward
 * cases — the short writing, the long writing, and the window that has no room left at
 * all.
 *
 * The box's own markup is not asserted here. It is portalled to `document.body`, and a
 * portal cannot be rendered on the server; what is drawn inside it is the app's
 * markdown editor, whose behaviour is Monaco's, with a plain field standing in for it
 * while its chunk arrives.
 */
import { describe, expect, test } from "bun:test";
import { ANNOTATION_FONT_PT, ANNOTATION_LINE_RATIO } from "../src/annotation";
import {
  ANNOTATION_DRAFT_MAX_LINES,
  ANNOTATION_DRAFT_MIN_FONT_PX,
  ANNOTATION_DRAFT_MIN_LINES,
  annotationDraftCeiling,
  annotationDraftFloor,
  annotationDraftFontPx,
  annotationDraftHeight,
  annotationDraftLineHeight,
} from "../src/annotationDraftBox";

describe("annotationDraftBox", () => {
  test("the box's type is the type the pin will be drawn at", () => {
    // A pin is written in points and drawn at `--ann-font × --zoom`, so what is typed
    // has to be that: at 100% a 9 pt writing is 9 px, at 300% it is 27.
    expect(annotationDraftFontPx(1)).toBe(ANNOTATION_FONT_PT);
    expect(annotationDraftFontPx(3)).toBe(ANNOTATION_FONT_PT * 3);
    // The viewer's own 297%: 26.73 px, to the whole pixel Monaco takes.
    expect(annotationDraftFontPx(2.97)).toBe(Math.round(ANNOTATION_FONT_PT * 2.97));
    // A zoom nothing has reported yet is 100%, never a zero-sized field.
    expect(annotationDraftFontPx(Number.NaN)).toBe(ANNOTATION_FONT_PT);
    expect(annotationDraftFontPx(0)).toBe(ANNOTATION_FONT_PT);
    // Below the legible floor the box stays at the floor: a 3 px markdown pane is one
    // no sentence is typed into, and the writing is a speck on the page down there.
    expect(annotationDraftFontPx(0.3)).toBe(ANNOTATION_DRAFT_MIN_FONT_PX);
  });

  test("the box opens on a few lines of its own type", () => {
    const size = annotationDraftFontPx(1);
    const line = annotationDraftLineHeight(size);
    // The chrome's leading, in whole pixels: a pin's box is a field, not the page.
    expect(line).toBe(Math.round(size * 1.5));
    expect(annotationDraftFloor(size)).toBe(line * ANNOTATION_DRAFT_MIN_LINES);
    // An unmeasurable type falls back to the smallest the box may be, not to nothing.
    expect(annotationDraftLineHeight(Number.NaN)).toBe(
      annotationDraftLineHeight(ANNOTATION_DRAFT_MIN_FONT_PX),
    );
    expect(annotationDraftLineHeight(0)).toBe(
      annotationDraftLineHeight(ANNOTATION_DRAFT_MIN_FONT_PX),
    );
  });

  test("the box's type is still the page's, not the chrome's leading", () => {
    // The page's own leading is tighter than a field's (11.5 / 9). The box keeps the
    // field's, because it is markdown source being written, not the paragraph itself —
    // only the *size* is the page's.
    const size = annotationDraftFontPx(2);
    expect(annotationDraftLineHeight(size)).toBeGreaterThan(size * ANNOTATION_LINE_RATIO);
  });

  test("the frame follows the text, to a round pixel", () => {
    const size = annotationDraftFontPx(1);
    const floor = annotationDraftFloor(size);
    // Growing text grows the frame…
    expect(annotationDraftHeight(floor + 40, size, 1000)).toBe(floor + 40);
    // …to a round number…
    expect(annotationDraftHeight(floor + 40.4, size, 1000)).toBe(floor + 40);
    // …and a report the pane has not made yet is the floor, never a zero-height box.
    expect(annotationDraftHeight(Number.NaN, size, 1000)).toBe(floor);
    // One line is less than the floor: the box does not shrink under the caret.
    expect(annotationDraftHeight(annotationDraftLineHeight(size), size, 1000)).toBe(floor);
  });

  test("the ceiling is the smaller of the line rule and the window's room", () => {
    const size = annotationDraftFontPx(1);
    const line = annotationDraftLineHeight(size);
    const floor = annotationDraftFloor(size);
    const lines = line * ANNOTATION_DRAFT_MAX_LINES;
    // A tall window: a marginal note stays a box rather than becoming a document.
    expect(annotationDraftCeiling(size, 5000)).toBe(lines);
    expect(annotationDraftHeight(5000, size, 5000)).toBe(lines);
    // A room in between is the room itself.
    expect(annotationDraftCeiling(size, floor + line)).toBe(floor + line);
    // No room at all — a pin placed at the bottom of a small window: the floor, and
    // the pane scrolls inside it from there.
    expect(annotationDraftCeiling(size, 10)).toBe(floor);
    expect(annotationDraftHeight(5000, size, 10)).toBe(floor);
    // A room that was never measured is the line rule, not a floor-only box.
    expect(annotationDraftCeiling(size, Number.NaN)).toBe(lines);
  });
});
