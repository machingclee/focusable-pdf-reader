/**
 * What the pages column hands a page, and whether it is the same thing every time.
 *
 * `PdfPageView` is memoized, and that memo is the whole reason a zoom step — or a
 * scroll that asked the window for one more render — is cheap: the column redraws,
 * and every page in it decides it has nothing new to say. A single arrow written
 * inline in the column's props, or one `marks.filter(...)` per page, is a new prop
 * on every page, and the memo then redraws the entire document instead.
 *
 * **What this can prove without a DOM, and what it cannot.** These run on the
 * server renderer, and each call is a fresh mount, so a `useMemo` inside the column
 * is rebuilt between them — comparing two renders wholesale would be testing the
 * renderer, not the column. What *is* mount-independent is the shape of the props:
 *
 * - the handlers must be the very functions the column was given, passed straight
 *   down, rather than wrappers closed over a page number. That is the half of the
 *   fix that decides whether the memo ever holds;
 * - the stand-ins for "no hits", "no strokes" must be shared, so a page that gained
 *   nothing is handed the same value twice.
 *
 * The in-place reuse across an update is not observable here; it is what the
 * identities below are the guarantee of.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import appReducer from "../src/store/slices/appSlice";
import viewerReducer from "../src/store/slices/viewerSlice";
import searchReducer from "../src/store/slices/searchSlice";
import { pageShown, pdfDarkModeToggled } from "../src/store/slices/viewerSlice";
import { createOpenPdfEntry, type OpenPdfEntry } from "../src/openPdfPool";

/** What the column handed the page component, one entry per page, per render. */
let recorded: Array<Record<string, unknown>> = [];
/** Cleared between renders, so a page is only recorded once per render. */
let rendered = new Set<number>();

mock.module("../src/components/pdf-page/PdfPageView", () => ({
  NO_ANNOTATIONS: [],
  PdfPageView: (props: Record<string, unknown>) => {
    const page = props.page as { index: number };
    if (!rendered.has(page.index)) {
      rendered.add(page.index);
      recorded.push(props);
    }
    return null;
  },
}));

const { PDFPages } = await import("../src/components/pdf-page/PDFPages");
const { ViewerStage } = await import("../src/components/stage/ViewerStage");

function makeStore() {
  return configureStore({
    reducer: combineReducers({
      app: appReducer,
      viewer: viewerReducer,
      search: searchReducer,
    }),
  });
}

type Store = ReturnType<typeof makeStore>;

/** A document of three pages, narrowed to what the column reads. */
const PAGES = [1, 2, 3].map((index) => ({
  index,
  width: 595,
  height: 842,
  pdfPage: {} as never,
  textContent: {} as never,
}));
const PDF = { sourceName: "notes.pdf", document: {} as never, pages: PAGES } as never;

/** Forty pages, for the lookahead: long enough that both of its windows fit inside. */
const LONG_PAGES = Array.from({ length: 40 }, (_, at) => ({
  index: at + 1,
  width: 595,
  height: 842,
  pdfPage: {} as never,
  textContent: {} as never,
}));
const LONG_PDF = { sourceName: "long.pdf", document: {} as never, pages: LONG_PAGES } as never;

/** The column's props, made once: what it is given must be what it hands down. */
const registerScroller = () => {};
const LINK_ACTIONS = { current: {} as never };
const onStroke = () => {};
const onHighlightMenu = () => {};
const onPlace = () => {};
const onAnnotationMenu = () => {};
const onPress = () => {};
const onOpenPicker = () => {};
const onOpenRecent = () => {};
const CONTENT = {
  documentId: 1,
  onRevealNote: () => undefined,
  onRevealAnnotation: () => undefined,
  onText: () => {},
  onResize: () => {},
  onMenu: onAnnotationMenu,
};
const NO_PAGE_ANNOTATIONS: never[] = [];
const annotationsOfPage = (page: number) => (page === 2 ? [] : NO_PAGE_ANNOTATIONS);
const MARKS = [
  { page: 1, x0: 10, x1: 90, y: 20, size: 12 },
  { page: 3, x0: 10, x1: 90, y: 20, size: 12 },
];

function entryFor(pdf: object, key = "doc-1", overrides: Partial<OpenPdfEntry> = {}): OpenPdfEntry {
  return createOpenPdfEntry({
    key,
    pdf: pdf as never,
    path: `/lib/${key}.pdf`,
    name: (pdf as { sourceName: string }).sourceName,
    zoom: overrides.zoom ?? 1,
    currentPage: overrides.currentPage ?? 1,
  });
}

const COLUMN = {
  openDocs: [entryFor(PDF)],
  activeKey: "doc-1",
  registerScroller,
  highlights: { marks: MARKS, penDown: false, onStroke, onMenu: onHighlightMenu },
  annotations: {
    ofPage: annotationsOfPage,
    toolArmed: false,
    onPlace,
    onMenu: onAnnotationMenu,
    foundId: null,
    movingId: null,
    onPress,
    content: CONTENT,
    edit: null,
  },
  empty: { busy: false, onOpenPicker, onOpenRecent },
  linkActionsRef: LINK_ACTIONS,
} as never;

function renderColumn(store: Store, pdf: object = PDF) {
  rendered = new Set();
  recorded = [];
  renderToStaticMarkup(
    <Provider store={store}>
      <PDFPages
        {...({
          ...(COLUMN as object),
          openDocs: [entryFor(pdf)],
          activeKey: "doc-1",
        } as object)}
      />
    </Provider>,
  );
  return recorded;
}

const at = (renders: Array<Record<string, unknown>>, page: number) =>
  renders.find((props) => (props.page as { index: number }).index === page)!;

describe("PDFPages props", () => {
  let store: Store;

  beforeEach(() => {
    store = makeStore();
    recorded = [];
  });

  test("the handlers are the column's own functions, not wrappers per page", () => {
    // A wrapper closed over `page.index` is a new function on every render of the
    // column, so this rather than the page number is what keeps `memo` holding.
    const renders = renderColumn(store);
    expect(renders).toHaveLength(3);
    for (const page of [1, 2, 3]) {
      const props = at(renders, page);
      expect(props.onStroke).toBe(onStroke);
      expect(props.onMarkContextMenu).toBe(onHighlightMenu);
      expect(props.onAnnotationPoint).toBe(onPlace);
      expect(props.onAnnotationMenu).toBe(onAnnotationMenu);
      expect(props.onAnnotationPress).toBe(onPress);
      expect(props.annotationContent).toBe(CONTENT);
    }
  });

  test("the page objects are the document's own, so a spread does not mint new ones", () => {
    // A zoom redraws the column; a page handed a copy would be a page redrawn.
    const renders = renderColumn(store);
    for (const page of [1, 2, 3]) {
      expect(at(renders, page).page).toBe(PAGES[page - 1]);
    }
  });

  test("a page with no stroke is handed the same empty list every time", () => {
    // With a `marks.filter(...)` per page this is a fresh `[]` each render, which is
    // a changed prop on every page that has no strokes — usually all of them.
    const first = renderColumn(store);
    const second = renderColumn(store);
    expect((at(first, 1).marks as unknown[]).length).toBe(1);
    expect(at(first, 2).marks).toHaveLength(0);
    expect(at(second, 2).marks).toBe(at(first, 2).marks);
  });

  test("a document with no search hits shares one stand-in", () => {
    const first = renderColumn(store);
    const second = renderColumn(store);
    expect(at(first, 1).hits).toHaveLength(0);
    expect(at(second, 1).hits).toBe(at(first, 1).hits);
  });

  test("the four pages either side of the one being read are painted early", () => {
    // The lookahead is what stops a page filling in as it arrives: a column that
    // handed it to every page would paint the whole document, and one that handed it
    // to none would put the blank sheet back under the reader.
    store.dispatch(pageShown(6));
    const renders = renderColumn(store, LONG_PDF);
    expect(renders).toHaveLength(40);
    for (const page of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      expect(at(renders, page).lookahead).toBe(true);
    }
    for (const page of [1, 11, 12]) {
      expect(at(renders, page).lookahead).toBe(false);
    }
  });

  test("the lookahead shrinks to the document at either end", () => {
    // Page one has nothing above it, so the window is five pages, not nine.
    const first = renderColumn(store);
    expect(at(first, 1).lookahead).toBe(true);
    expect(at(first, 3).lookahead).toBe(true);

    store.dispatch(pageShown(12));
    const last = renderColumn(store, LONG_PDF);
    expect(at(last, 8).lookahead).toBe(true);
    expect(at(last, 7).lookahead).toBe(false);
  });

  test("pages are kept further out than they are painted, and dropped past that", () => {
    // Painting asks for a bitmap a few pages early; keeping is what stops a long
    // document holding one for every page the reader has ever seen.
    store.dispatch(pageShown(20));
    const renders = renderColumn(store, LONG_PDF);
    expect(at(renders, 20).lookahead).toBe(true);
    expect(at(renders, 20).retain).toBe(true);
    // Painted early, kept, and still kept well past the paint window.
    expect(at(renders, 24).lookahead).toBe(true);
    expect(at(renders, 25).lookahead).toBe(false);
    expect(at(renders, 25).retain).toBe(true);
    // Past the retaining window, and now costing the document nothing.
    expect(at(renders, 30).retain).toBe(true);
    expect(at(renders, 31).retain).toBe(false);
  });

  test("toggling dark mode marks the pages column with is-dark", () => {
    const lightHtml = renderToStaticMarkup(
      <Provider store={store}>
        <PDFPages {...({ ...(COLUMN as object) } as object)} />
      </Provider>,
    );
    expect(lightHtml).toContain('class="pages"');
    expect(lightHtml).not.toContain("is-dark");

    store.dispatch(pdfDarkModeToggled());
    const darkHtml = renderToStaticMarkup(
      <Provider store={store}>
        <PDFPages {...({ ...(COLUMN as object) } as object)} />
      </Provider>,
    );
    expect(darkHtml).toContain('class="pages is-dark"');
  });

  test("marks ViewerStage with data-dark in PDF dark mode so focus borders dim without disturbing stage classes", () => {
    const baseStageProps = {
      stageRef: { current: null },
      onPointerDown: () => { },
      onPointerMove: () => { },
      onPointerLeave: () => { },
      onDoubleClick: () => { },
      onContextMenu: () => { },
      search: null,
      pages: COLUMN as Parameters<typeof ViewerStage>[0]["pages"],
      remarks: null,
      focus: {
        blur: 5,
        overlayRef: { current: null },
        onWheel: () => { },
        onEdgeResize: () => () => { },
      },
      selectBandRef: { current: null },
      stripMenu: null,
      pageMenu: null,
      annotations: { draft: null, menu: null },
      highlightMenu: null,
    };

    const lightHtml = renderToStaticMarkup(
      <Provider store={store}>
        <ViewerStage {...baseStageProps} dark={false} />
      </Provider>,
    );
    expect(lightHtml).toContain('<div class="stage">');
    expect(lightHtml).not.toContain("data-dark");
    expect(lightHtml).toContain('class="focus-band"');

    const darkHtml = renderToStaticMarkup(
      <Provider store={store}>
        <ViewerStage {...baseStageProps} dark={true} />
      </Provider>,
    );
    expect(darkHtml).toContain('<div class="stage" data-dark="">');
    expect(darkHtml).toContain('class="focus-band"');
  });

  test("keeps inactive open PDFs mounted with their own zoom and reading page", () => {
    store.dispatch(pageShown(2));
    const activeEntry = entryFor(PDF, "doc-active", { zoom: 1, currentPage: 2 });
    const inactiveEntry = entryFor(LONG_PDF, "doc-inactive", { zoom: 1.5, currentPage: 25 });

    // Record every page render across both panes by clearing dedup on page index alone.
    const allProps: Array<Record<string, unknown>> = [];
    rendered = new Set();
    recorded = [];
    const html = renderToStaticMarkup(
      <Provider store={store}>
        <PDFPages
          {...({
            ...(COLUMN as object),
            openDocs: [activeEntry, inactiveEntry],
            activeKey: "doc-active",
          } as object)}
        />
      </Provider>,
    );
    allProps.push(...recorded);

    // Both scrollers stay mounted; only the inactive one carries `is-inactive`.
    expect(html).toContain('class="scroller"');
    expect(html).toContain('class="scroller is-inactive"');
    // Inactive PDF's page 25 uses its own saved currentPage (25) and zoom (1.5),
    // not the active PDF's page (2) or zoom (1).
    const inactivePage25 = at(allProps, 25);
    expect(inactivePage25.active).toBe(false);
    expect(inactivePage25.renderZoom).toBe(1.5);
    expect(inactivePage25.lookahead).toBe(true);
    expect(inactivePage25.retain).toBe(true);
    expect(inactivePage25.marks).toHaveLength(0);
  });
});
