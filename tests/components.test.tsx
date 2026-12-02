/**
 * The viewer's extracted components, rendered on their own.
 *
 * The refactor that moved them out of `App.tsx` is only safe if the markup they
 * produce is the markup that was there before — the stylesheet is keyed to these
 * class names, and the toolbar's drag region and disabled states are behaviour,
 * not decoration. `App` itself needs a Tauri webview and a backend, so these are
 * the pieces that can be rendered without either.
 */
import { Children, type ReactElement, type ReactNode } from "react";
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { PdfToolbar } from "../src/components/toolbar/PdfToolbar";
import { ViewerCommandsProvider, type ViewerCommands } from "../src/components/app/viewerCommands";
import appSlice from "../src/store/slices/appSlice";
import viewerReducer, {
  initialViewerState,
  viewerInitialized,
  pageShown,
} from "../src/store/slices/viewerSlice";
import documentReducer, {
  documentOpened,
  recentsRestored,
} from "../src/store/slices/documentSlice";
import panelsReducer from "../src/store/slices/panelsSlice";
import searchReducer from "../src/store/slices/searchSlice";
import { baseApi } from "../src/store/api/baseApi";
import { EmptyDocument } from "../src/components/stage/EmptyDocument";
import { DisplayStripMenu } from "../src/components/stage/DisplayStripMenu";
import { ContextMenuSeparator } from "../src/components/ContextMenu";
import {
  StripContextMenu,
  type StripContextMenuProps,
} from "../src/components/StripContextMenu";
import { RemarkLayer } from "../src/components/stage/RemarkLayer";
import type { Note } from "../src/types/dto";

/**
 * A store of this file's own, with the app's reducers: the components read their
 * state from it, so a test can set up exactly the state it is about and leave the
 * next one alone.
 */
function testStore() {
  return configureStore({
    reducer: {
      app: appSlice.reducer,
      viewer: viewerReducer,
      document: documentReducer,
      panels: panelsReducer,
      search: searchReducer,
      [baseApi.reducerPath]: baseApi.reducer,
    },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
}

/** The moves the toolbar can ask for; the tests never choose any of them. */
const commands: ViewerCommands = {
  openPicker: () => { },
  openRecent: () => { },
  goToPage: () => { },
  stepScrollHistory: () => { },
  chooseLayout: () => { },
  zoomBy: () => { },
  fitWidth: () => { },
  toggleHighlightPen: () => { },
  toggleNotesPanel: () => { },
  openSearch: () => { },
};

/** The toolbar, as the app mounts it: reading its state from the store. */
function renderToolbar(store = testStore()): string {
  return renderToStaticMarkup(
    <Provider store={store}>
      <ViewerCommandsProvider value={commands}>
        <PdfToolbar />
      </ViewerCommandsProvider>
    </Provider>,
  );
}

describe("PdfToolbar", () => {
  test("the row is the window's second drag surface", () => {
    const html = renderToolbar();
    expect(html).toContain('class="toolbar"');
    expect(html).toContain('data-tauri-drag-region="deep"');
  });

  test("each cluster is a cluster, in the order the row lays them out", () => {
    const html = renderToolbar();
    const clusters = html.split('<div class="toolbar-cluster').length - 1;
    // Open, page readout, scroll history, markup, zoom/find: five clusters.
    expect(clusters).toBe(5);
    expect(html.indexOf("Open PDF")).toBeLessThan(html.indexOf("No document open"));
    expect(html.indexOf("No document open")).toBeLessThan(html.indexOf("Highlight"));
    expect(html.indexOf("Highlight")).toBeLessThan(html.indexOf("Zoom out"));
  });

  test("with no document, the controls that need one are disabled", () => {
    const html = renderToolbar();
    expect(html).toContain("No document open");
    expect(html).toContain("Documents");
    expect(html).toContain('aria-pressed="false"');
    // The zoom steppers, Fit and the notes toggle all need a page to act on.
    expect(html).toContain('disabled="" aria-label="Zoom out"');
    expect(html).toContain('disabled="" aria-label="Zoom in"');
    expect(html).toContain('<button class="ghost" disabled="">Fit</button>');
    expect(html).toContain('class="ghost notes-toggle" aria-pressed="false" disabled=""');
    // Find is not tied to a document: it opens the box, which then finds nothing.
    expect(html).toContain('<button class="ghost">Find</button>');
  });
});

describe("PdfToolbar with a document", () => {
  test("the readout and the enabled controls come from the store", () => {
    const store = testStore();
    store.dispatch(documentOpened({ path: "/library/a.pdf", name: "a.pdf", pageCount: 42 }));
    store.dispatch(recentsRestored([{ name: "a.pdf", path: "/library/a.pdf", openedAt: 1 }]));
    store.dispatch(viewerInitialized(initialViewerState({ pageLayout: "single", railOpen: true, stripHeight: 160, stripBlur: 5 })));
    const html = renderToolbar(store);
    expect(html).toContain("/ 42");
    expect(html).toContain("Documents");
    expect(html).toContain("42");
    expect(html).not.toContain("No document open");
    // With a document, the controls that need one are live.
    expect(html).not.toContain('disabled="" aria-label="Zoom out"');
  });

  test("two pages reads as the page and the total, not the spread's second page", () => {
    const store = testStore();
    store.dispatch(documentOpened({ path: "/library/a.pdf", name: "a.pdf", pageCount: 28 }));
    store.dispatch(
      viewerInitialized(initialViewerState({ pageLayout: "two", railOpen: true, stripHeight: 160, stripBlur: 5 })),
    );
    store.dispatch(pageShown(11));
    const html = renderToolbar(store);
    expect(html).toContain('value="11"');
    expect(html).toContain('class="page-jump-total">/ 28');
    // The facing page used to be named beside the current one ("11 – 12 / 28").
    expect(html).not.toContain("–");
  });
});

describe("EmptyDocument", () => {
  const empty = { recents: [], onOpenPicker: () => { }, onOpenRecent: () => { } };

  test("opening says so instead of offering the invitation", () => {
    const html = renderToStaticMarkup(
      <Provider store={testStore()}>
        <EmptyDocument busy {...empty} />
      </Provider>,
    );
    expect(html).toContain("Opening PDF…");
    expect(html).not.toContain("Read one line at a time.");
  });

  test("with nothing open it explains the strip and lists recents", () => {
    const store = testStore();
    store.dispatch(recentsRestored([{ name: "book.pdf", path: "/docs/book.pdf", openedAt: 1 }]));
    const html = renderToStaticMarkup(
      <Provider store={store}>
        <EmptyDocument
          busy={false}
          onOpenPicker={() => { }}
          onOpenRecent={() => { }}
        />
      </Provider>,
    );
    expect(html).toContain("Read one line at a time.");
    expect(html).toContain("Choose a PDF");
    expect(html).toContain("book.pdf");
  });
});

describe("RemarkLayer", () => {
  const render = (strips: Note[]) =>
    renderToStaticMarkup(
      <RemarkLayer
        strips={strips}
        registerNode={() => { }}
        onRemarkClick={() => { }}
        onRemarkDoubleClick={() => { }}
      />,
    );

  test("one badge per saved strip, on its page", () => {
    const strips = [
      { id: 7, page_number: 3, remark: "A passage worth keeping" },
    ] as unknown as Note[];
    const html = render(strips);
    expect(html).toContain('class="remark-layer"');
    expect(html).toContain('class="remark-marker"');
    // The badge marks the page; it is not a place to read the note from. The
    // writing is in the notes column, and the label says where a press goes.
    expect(html).not.toContain("title=");
    expect(html).toContain("Note on page 3: A passage worth keeping");
  });

  test("a saved strip with no note still wears an icon and a line, drawn hollow", () => {
    // Saving is the act the badge answers to; the note can be left unwritten.
    const html = render([{ id: 8, page_number: 2, remark: "" }] as unknown as Note[]);
    expect(html).toContain('class="remark-marker is-blank"');
    expect(html).toContain("Note on page 2: saved, no note written yet");
  });

  test("a note of only whitespace is drawn hollow too", () => {
    const html = render([{ id: 9, page_number: 4, remark: "  \n\t " }] as unknown as Note[]);
    expect(html).toContain('class="remark-marker is-blank"');
  });
});

// `NotesColumn` is not rendered here: its panel reaches `pdfjs-dist`'s worker
// URL, which only the Vite bundler resolves, so it cannot be imported under
// `bun test`. Its pathless branch is covered by `PATHLESS_NOTES_MESSAGE`'s own
// tests and its markup is the same as before the extraction.

describe("DisplayStripMenu", () => {
  const base = {
    x: 10,
    y: 20,
    menuRef: { current: null },
    saveState: "idle" as const,
    saveMessage: null,
    onSave: () => { },
    onToggleHighlight: () => { },
  };

  test("the band offers the two tools that mark the passage, and no reference", () => {
    // "Copy as reference" belongs to the note, in the notes column's own menu:
    // copying one is a write to a note being composed, not to the band.
    const html = renderToStaticMarkup(
      <DisplayStripMenu {...base} updating={false} onAddAnnotation={() => { }} />,
    );
    expect(html).toContain("Save note");
    expect(html).toContain("Toggle highlight");
    expect(html).toContain("Add annotation");
    expect(html).not.toContain("Copy as reference");
    // The tools sit below the write, in the order they are offered.
    expect(html.indexOf("Save note")).toBeLessThan(html.indexOf("Toggle highlight"));
    expect(html.indexOf("Toggle highlight")).toBeLessThan(html.indexOf("Add annotation"));
  });

  test("a band standing on a saved strip updates it, and keeps the pin", () => {
    const html = renderToStaticMarkup(
      <DisplayStripMenu {...base} updating onAddAnnotation={() => { }} />,
    );
    expect(html).toContain("Update note");
    expect(html).toContain("Add annotation");
  });

  test("over the gap between two pages there is nothing to pin to", () => {
    // The band can stand between two sheets, and a pin needs a page: the item is
    // left out rather than offered and then refused.
    const html = renderToStaticMarkup(<DisplayStripMenu {...base} updating={false} />);
    expect(html).not.toContain("Add annotation");
    expect(html).toContain("Toggle highlight");
  });
});

/**
 * A note's menu, read as the list of items it offers.
 *
 * Not rendered: the shell portals its items to the window's body, which
 * `renderToStaticMarkup` cannot see, and which `bun test` has no DOM for. The items
 * are read off the element the component hands the shell instead — which is what
 * the order under test *is*.
 */
describe("StripContextMenu", () => {
  /** Each item as it reads, with a separator written as `|`. */
  function entries(overrides: Partial<StripContextMenuProps> = {}): string[] {
    const menu = StripContextMenu({
      x: 10,
      y: 20,
      currentFolderId: null,
      folders: [],
      onMove: () => { },
      onCopyReference: () => { },
      onCopyImage: () => { },
      onEditMarkdown: () => { },
      onDelete: () => { },
      onClose: () => { },
      ...overrides,
    });
    return Children.toArray(menu.props.children).map((item) => {
      if (typeof item === "string") return item;
      const element = item as ReactElement<{ children?: ReactNode; label?: string }>;
      if (element.type === ContextMenuSeparator) return "|";
      // The delete item reads its label from a prop (it arms itself), the rest from
      // their text.
      return String(element.props.children ?? element.props.label ?? "");
    });
  }

  test("the two copies are offered one under the other", () => {
    // A note leaves the app two ways: as `[note:<id>]`, to point another note at it,
    // and as a picture, to paste anywhere else. They are a pair, so the picture sits
    // immediately under the reference rather than below the separator.
    expect(entries().slice(0, 3)).toEqual(["Copy as reference", "Copy as PNG", "|"]);
  });

  test("nothing that changes the note comes before them", () => {
    // What is above the first separator is what a copy is: the rest of the menu
    // edits the note, moves it or deletes it.
    const offered = entries();
    expect(offered.indexOf("Copy as PNG")).toBeLessThan(offered.indexOf("Edit with preview"));
    expect(offered.indexOf("Copy as PNG")).toBeLessThan(offered.indexOf("Delete note"));
    expect(offered.at(-1)).toBe("Delete note");
  });
});
