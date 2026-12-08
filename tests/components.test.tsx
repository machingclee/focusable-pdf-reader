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
import { TitleBar, type AppTab } from "../src/components/TitleBar";
import { ViewerCommandsProvider, type ViewerCommands } from "../src/components/app/viewerCommands";
import appSlice from "../src/store/slices/appSlice";
import viewerReducer, {
  initialViewerState,
  viewerInitialized,
  pageShown,
  pdfDarkModeToggled,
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
import {
  DocumentContextMenu,
  type DocumentContextMenuProps,
} from "../src/components/DocumentContextMenu";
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
  toggleNotesPanel: () => { },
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

/** The title strip, as the app mounts it: the store is what Open PDF reads. */
function renderTitleBar(tab: AppTab = "pdf", store = testStore()): string {
  return renderToStaticMarkup(
    <Provider store={store}>
      <TitleBar title="a.pdf" tab={tab} onTabChange={() => { }} />
    </Provider>,
  );
}

describe("TitleBar", () => {
  test("the strip is the window's drag surface, and carries the name and the view switch", () => {
    const html = renderTitleBar();
    expect(html).toContain('class="titlebar"');
    expect(html).toContain('data-tauri-drag-region="deep"');
    expect(html).toContain('aria-label="View"');
    expect(html).toContain("a.pdf");
  });

  test("Open PDF stands in the strip, ahead of the name and the view switch", () => {
    // It is the window's door, in the gutter the traffic lights leave — not a
    // control on the page's row. The order is what puts it there.
    const html = renderTitleBar();
    expect(html).toContain(">Open PDF<");
    expect(html.indexOf(">Open PDF<")).toBeLessThan(html.indexOf("titlebar-center"));
    expect(html.indexOf(">Open PDF<")).toBeLessThan(html.indexOf("titlebar-tabs"));
  });

  test("it raises the documents overlay, and the strip has no second library button", () => {
    const html = renderTitleBar();
    // One control, and it toggles the library rather than a second "Documents"
    // pill beside the pages rail: ⌘B is the rail's, and the overlay is this
    // button's.
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(">Documents<");
  });

  test("the Library tab keeps the button's slot and not the button", () => {
    // The stylesheet hides the control there (`.titlebar.is-library`), because the
    // overlay it raises is drawn in the PDF view. It stays in the markup so the
    // slot keeps its width and the centred title does not slide.
    const html = renderTitleBar("library");
    expect(html).toContain("titlebar is-library");
    expect(html).toContain(">Open PDF<");
  });
});

describe("PdfToolbar", () => {
  test("the row is the window's second drag surface", () => {
    const html = renderToolbar();
    expect(html).toContain('class="toolbar"');
    expect(html).toContain('data-tauri-drag-region="deep"');
  });

  test("each cluster is a cluster, in the order the row lays them out", () => {
    const html = renderToolbar();
    const clusters = html.split('<div class="toolbar-cluster').length - 1;
    // Page readout, scroll history, markup settings, zoom: four clusters. Open PDF
    // is not one of them — it stands in the title strip above (`TitleBar`).
    expect(clusters).toBe(4);
    expect(html).not.toContain(">Open PDF<");
    expect(html.indexOf("No document open")).toBeLessThan(html.indexOf("Blur"));
    expect(html.indexOf("Blur")).toBeLessThan(html.indexOf("Zoom out"));
  });

  test("the tools the keyboard and the context menus arm have no buttons here", () => {
    // ⌘F opens the find box; H and A arm the pen and the annotation tool, and the
    // page's right-click menus offer both. The row is what the reader *looks* at
    // — page, zoom, blur — so a button for any of them was a second way to do what
    // a chord already did.
    const html = renderToolbar();
    expect(html).not.toContain(">Highlight<");
    expect(html).not.toContain(">Annotate<");
    expect(html).not.toContain(">Find<");
  });

  test("with no document, the controls that need one are disabled", () => {
    const html = renderToolbar();
    expect(html).toContain("No document open");
    // The zoom steppers, Fit and the notes toggle all need a page to act on.
    expect(html).toContain('disabled="" aria-label="Zoom out"');
    expect(html).toContain('disabled="" aria-label="Zoom in"');
    expect(html).toContain('<button class="ghost" disabled="">Fit</button>');
    expect(html).toContain('class="ghost notes-toggle" aria-pressed="false" disabled=""');
    // The blur is a setting for the veil over a page, so it waits for one too.
    expect(html).toContain('disabled="" aria-label="Blur"');
  });

  test("the zoom steppers and readout share a tight stepper group, and dark mode sits to the right of Fit", () => {
    const store = testStore();
    const offHtml = renderToolbar(store);
    expect(offHtml).toContain('class="zoom-stepper"');
    expect(offHtml.indexOf('aria-label="Zoom out"')).toBeLessThan(offHtml.indexOf('class="zoom-readout"'));
    expect(offHtml.indexOf('class="zoom-readout"')).toBeLessThan(offHtml.indexOf('aria-label="Zoom in"'));
    expect(offHtml.indexOf(">Fit<")).toBeLessThan(offHtml.indexOf('aria-label="Dark mode"'));
    expect(offHtml).toContain('class="icon zoom-step pdf-dark-toggle" aria-pressed="false" aria-label="Dark mode"');

    store.dispatch(pdfDarkModeToggled());
    const onHtml = renderToolbar(store);
    expect(onHtml).toContain('class="icon zoom-step pdf-dark-toggle active" aria-pressed="true" aria-label="Dark mode"');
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

describe("DocumentContextMenu", () => {
  function entries(overrides: Partial<DocumentContextMenuProps> = {}): string[] {
    const menu = DocumentContextMenu({
      x: 10,
      y: 20,
      name: "paper.pdf",
      stripCount: 2,
      tagCount: 1,
      pasteSource: null,
      onOpen: () => { },
      onOpenInNewWindow: () => { },
      onRename: () => { },
      onTags: () => { },
      onCopyTags: () => { },
      onPasteTags: () => { },
      onDelete: () => { },
      onClose: () => { },
      ...overrides,
    });
    return Children.toArray(menu.props.children).map((item) => {
      if (typeof item === "string") return item;
      const element = item as ReactElement<{ children?: ReactNode; label?: string }>;
      if (element.type === ContextMenuSeparator) return "|";
      return String(element.props.children ?? element.props.label ?? "");
    });
  }

  test("offers Open PDF in library immediately below Open PDF in new window when provided", () => {
    const offered = entries({ onOpenInLibrary: () => { } });
    expect(offered.slice(0, 5)).toEqual([
      "paper.pdf",
      "Open PDF",
      "Open PDF in new window",
      "Open PDF in library",
      "|",
    ]);
  });

  test("omits Open PDF in library when the host is already the Library tab", () => {
    const offered = entries();
    expect(offered).not.toContain("Open PDF in library");
    expect(offered.slice(0, 4)).toEqual([
      "paper.pdf",
      "Open PDF",
      "Open PDF in new window",
      "|",
    ]);
  });
});
