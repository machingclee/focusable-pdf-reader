/**
 * The two columns' chords and buttons, kept apart.
 *
 * ⌘B used to be one chord for two columns: it showed the documents column and the
 * pages rail together, and hid both together. That bundling is what these tests
 * exist to keep gone — the rail's chord is the rail's alone, and the documents
 * overlay is opened from the toolbar's Open PDF button, which must not move the
 * rail under it.
 *
 * The overlay's own numbers are here too: it stands over the page rather than
 * beside it, so it opens at a width a docking column could not afford. A default
 * that drifted back to the old squeezed column is the regression the width test
 * is about.
 */
import { describe, expect, test } from "bun:test";
import viewerReducer, {
  DEFAULT_DOCUMENTS_PANEL,
  MAX_DOCUMENTS_PANEL,
  MIN_DOCUMENTS_PANEL,
  documentsPanelToggled,
  railToggled,
} from "../src/store/slices/viewerSlice";

type ViewerState = ReturnType<typeof viewerReducer>;

const start = (): ViewerState => viewerReducer(undefined, { type: "@@redux/INIT" });

describe("⌘B and the pages rail", () => {
  test("opens and closes the rail", () => {
    // The viewer opens with the rail up; the chord puts it away and brings it
    // back.
    const raised = start();
    expect(raised.railOpen).toBe(true);
    const shut = viewerReducer(raised, railToggled());
    expect(shut.railOpen).toBe(false);
    expect(viewerReducer(shut, railToggled()).railOpen).toBe(true);
  });

  test("leaves the documents overlay exactly as it was", () => {
    // The overlay is opened from the toolbar. A chord pressed to put the rail away
    // must not take the library with it, and one pressed to bring the rail back
    // must not raise the library over the page.
    const withOverlay = viewerReducer(start(), documentsPanelToggled());
    expect(withOverlay.documentsOpen).toBe(true);

    const railShut = viewerReducer(withOverlay, railToggled());
    expect(railShut.railOpen).toBe(!withOverlay.railOpen);
    expect(railShut.documentsOpen).toBe(true);

    const railBack = viewerReducer(railShut, railToggled());
    expect(railBack.railOpen).toBe(withOverlay.railOpen);
    expect(railBack.documentsOpen).toBe(true);
  });
});

describe("the Open PDF button and the documents overlay", () => {
  test("raises and lowers the overlay", () => {
    const open = viewerReducer(start(), documentsPanelToggled());
    expect(open.documentsOpen).toBe(true);
    expect(viewerReducer(open, documentsPanelToggled()).documentsOpen).toBe(false);
  });

  test("leaves the pages rail exactly as it was", () => {
    // Closing the overlay puts the page back in view; it does not fold the rail
    // the page was read beside.
    const folded = viewerReducer(start(), railToggled());
    const withOverlay = viewerReducer(folded, documentsPanelToggled());
    expect(withOverlay.railOpen).toBe(folded.railOpen);

    const withoutOverlay = viewerReducer(withOverlay, documentsPanelToggled());
    expect(withoutOverlay.documentsOpen).toBe(false);
    expect(withoutOverlay.railOpen).toBe(folded.railOpen);
  });
});

describe("the overlay's width", () => {
  test("opens wider than the docking column it replaced", () => {
    // The old column opened at 320px, because every pixel came out of the page.
    // The overlay stands over the page, so it opens at a width the library can be
    // read at: folder headings, thumbnails, names and tags on one line.
    expect(DEFAULT_DOCUMENTS_PANEL).toBeGreaterThanOrEqual(400);
    expect(DEFAULT_DOCUMENTS_PANEL).toBeLessThanOrEqual(MAX_DOCUMENTS_PANEL);
    expect(DEFAULT_DOCUMENTS_PANEL).toBeGreaterThan(MIN_DOCUMENTS_PANEL);
  });

  test("starts closed, so the window opens on the page", () => {
    expect(start().documentsOpen).toBe(false);
  });
});
