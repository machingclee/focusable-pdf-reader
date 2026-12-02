import { describe, expect, test } from "bun:test";
import { pdfScrollPlaceFromBoxes, type PdfScrollPageBox } from "../src/pdfScrollPlace";

const page = (index: number, top: number, height = 1000, width = 800): PdfScrollPageBox => ({
  page: index,
  top,
  bottom: top + height,
  left: 100,
  width,
  height,
});

describe("pdfScrollPlaceFromBoxes", () => {
  test("a line part way down a page is that fraction of the page", () => {
    const place = pdfScrollPlaceFromBoxes(
      { top: 400, left: 100, width: 900 },
      [page(1, 0), page(2, 1020)],
    );
    expect(place).toEqual({ page: 1, fracY: 0.4, fracX: 0 });
  });

  test("the top edge past a page names the next page", () => {
    const place = pdfScrollPlaceFromBoxes(
      { top: 1010, left: 100, width: 900 },
      [page(1, 0), page(2, 1020)],
    );
    expect(place?.page).toBe(2);
    expect(place?.fracY).toBe(0);
  });

  test("a page wider than the window keeps how far it is panned", () => {
    const wide: PdfScrollPageBox = {
      page: 3,
      top: 0,
      bottom: 1000,
      left: -100,
      width: 800,
      height: 1000,
    };
    const place = pdfScrollPlaceFromBoxes({ top: 0, left: 0, width: 500 }, [wide]);
    expect(place).toEqual({ page: 3, fracY: 0, fracX: 0.125 });
  });

  test("no pages is no place", () => {
    expect(pdfScrollPlaceFromBoxes({ top: 0, left: 0, width: 500 }, [])).toBeNull();
  });
});
