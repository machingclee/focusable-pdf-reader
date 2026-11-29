/**
 * A pin's two sizes, as the page hands them to the stylesheet.
 *
 * A pin is a dot in a box. The box is the handle the layout fixes (`ANNOTATION_PIN_PT`):
 * a press lands anywhere in it and a drag holds it, so it must not follow the drawing.
 * The dot is the mark, smaller and centred in it. The stylesheet paints the dot and
 * keeps the handle, and it can only do that from the two numbers the page passes — a
 * missing one is not a wrong size, it is no size at all. That is what this file pins
 * down; the geometry itself is `annotation.test.ts`'s, and the paint is the stylesheet's.
 */
import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ANNOTATION_DOT_RATIO,
  ANNOTATION_PIN_PT,
  annotationDotPt,
  type PageAnnotation,
} from "../src/annotation";

/**
 * `PageAnnotation` reaches the preview machinery the note references use, and with it
 * `./pdf`, which pulls pdf.js's worker through Vite's `?url` — an import the test runner
 * cannot resolve. Nothing here opens a document: the question is only what the page
 * hands the pin.
 */
mock.module("../src/pdf", () => ({
  openPdfDocument: () => {
    throw new Error("this test never opens a document");
  },
}));

const { PageAnnotationView } = await import("../src/components/annotation/PageAnnotation");

/** A row as the page draws it: the default 9 pt writing, at the default width. */
const ROW: PageAnnotation = { id: 7, x: 40, y: 120, width: 160, text: "a marginal note" };

function pinMarkup(): string {
  return renderToStaticMarkup(
    <PageAnnotationView annotation={ROW} pageWidth={612} pageHeight={792} />,
  );
}

describe("a pin's dot", () => {
  test("is smaller than the box it is drawn in, by the layout's own share", () => {
    // The handle stays the size it always was; only the mark got smaller.
    expect(annotationDotPt(ANNOTATION_PIN_PT)).toBeCloseTo(
      ANNOTATION_PIN_PT * ANNOTATION_DOT_RATIO,
      5,
    );
    expect(annotationDotPt(ANNOTATION_PIN_PT)).toBeLessThan(ANNOTATION_PIN_PT);
    // Big enough to read as a mark standing on the page, not a speck.
    expect(annotationDotPt(ANNOTATION_PIN_PT)).toBeGreaterThanOrEqual(5);
    expect(ANNOTATION_DOT_RATIO).toBeLessThan(1);
  });

  test("keeps its share of the box at any size the page is drawn at", () => {
    // The preview and the picture scale the box, and the dot has to scale with it.
    expect(annotationDotPt(24)).toBeCloseTo(annotationDotPt(12) * 2, 5);
    expect(annotationDotPt(0)).toBe(0);
  });

  test("the page passes the handle's size and the dot's to the pin", () => {
    // One pin element carries both: the box a press lands in (`--ann-pin`) and the mark
    // inside it (`--ann-dot`). Neither is optional — the stylesheet sizes each from its
    // own variable, and a missing one leaves the pin with no size at all.
    const html = pinMarkup();
    expect(html).toContain('class="page-annotation-pin"');
    expect(html).toContain(`--ann-pin:${ANNOTATION_PIN_PT}`);
    expect(html).toContain(`--ann-dot:${annotationDotPt(ANNOTATION_PIN_PT)}`);
  });
});
