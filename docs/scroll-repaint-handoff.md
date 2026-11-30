# Handoff: the page column tears apart while scrolling

**Status:** unresolved. Two interventions have shipped and neither changed what the reader
sees. Both are **uncommitted working-tree changes** on top of `ecf06ee`, so the baseline
described below is `HEAD` plus `git diff`.

This document is the state of the investigation and the list of candidate causes, so that a
plan can be written against evidence rather than guesses.

**Ask of the planning agent:** a ranked plan — what to try, in which order, what each is
expected to change, what could break, and how each is verified. The most useful thing you
can do is pick the *discriminating* experiment: the one that separates "too much memory
under pressure" from "paint cost per tile" from "the compositor's tiling of one enormous
layer". §10 lists what must not regress; §11 gives the success criteria.

---

## 1. The symptom

Scrolling the PDF page area (both directions) makes the column **tear**: large rectangular
regions of the page area show the stage background while the content around them is
correct, and it fills back in a moment later. The reader describes it as "the next pages
rendering in real time, with flickering".

![the tearing](images/scroll-tearing-full.png)

**What it is not.** A page that has simply not been painted yet is a *paper* rectangle —
`--paper: #ece6d8` — because `.page-shell` paints its own background. The void in the
screenshot is `--bg: #252529`, measured at `(36,36,38)` with a desktop colour sampler, and
the boundary between painted content and void is razor sharp with no page shadow
(`images/scroll-tearing-corner.png`). This is the *stage showing through missing page
tiles*, not a page that is late. A canvas whose bitmap was discarded, by contrast, reads
`(236,230,216)` — the rail's thumbnails were seen in exactly that state during the same
session.

**When.** While pages are being rendered and the reader is scrolling. Both directions.
Worse on long documents. Seen at 78%, 88% and 100% zoom.

## 2. Reproducing it

- Document: a 382-page academic PDF (chapter 2 of a probability text), **Two Pages**
  layout, 78–100% zoom, retina display.
- `bun dev` from the repository root: backend on `127.0.0.1:4317`, vite on `:1420`, the
  Tauri window is `src-tauri/target/debug/tauri-pdf-focus-viewer`.
- Open the document, then scroll continuously (trackpad flick, or repeated wheel events)
  down or up through several spreads. The tear shows up within a few spreads, and is much
  worse the further into the document the reader is — which is the main clue.

## 3. Environment

- Tauri v2, macOS, **WKWebView**, `devicePixelRatio` 2.
- React 19 + Redux Toolkit; pdf.js 6.2.108 (`pdfjs-dist`), worker on a `?url` import.
- The page area is one `overflow: auto` scroller (`src/App.css:873`) containing a flex
  column of `.page-shell` boxes (`src/App.css:951`) — one per page, **all 382 always
  mounted**. There is no virtualization.

## 4. Measurements

Process memory of the webview (`WebContent` XPC process), taken with `libproc` — see §12
for the script. Numbers are RSS, the same session unless marked:

| when | RSS |
| --- | --- |
| page ~40 of 382 | **1.2 GB** |
| page ~80 (same session, after the ±4 lookahead shipped) | 2.2 – 2.8 GB |
| fresh run, page ~93 (after the retention change shipped) | **988 MB** |
| same run, page ~97 | 1010 MB |

Two conclusions:

- the footprint grows by roughly **10 MB per page read** and does not come back down as
  the reader moves forward;
- **the retention change did not visibly reduce it**, so either the release is not
  engaging, or what accumulates is not (only) the visible canvas bitmaps. Telling those
  apart is cheap and comes before any redesign (§12 probe).

The arithmetic that makes the 10 MB/page worth explaining: at 78% zoom on a retina screen
a full-page canvas is ~954×1235 px ≈ **4.7 MB**, and the render path allocates **two** of
them per page (see §6). Two buffers ≈ 9.4 MB. The observed growth is 10 MB/page.

## 5. What the code does today

Loading (`src/pdf.ts`): `loadPdfFromBytes` opens the document and, for **every** page up
front, calls `getPage`, extracts the text content and builds a text index. That is a fixed
cost, paid at open, not per scroll.

Painting, per page (`src/components/pdf-page/PdfPageView.tsx`):

- an `IntersectionObserver` with the scroller as `root` and `rootMargin: "1200px 800px"`
  (`PAGE_NEAR_WINDOW`, line 69) sets `near`;
- `lookahead` (a prop) and `near` latch `shouldRender` on; three effects then paint the
  canvas, the text layer and the link layer;
- `retain` (a prop) and `near` release it: past the retaining window the canvas is
  resized to 0×0 and the two layers are emptied (`PdfPageView.tsx:281-299`).

Which pages are painted early and which are kept
(`src/pageLookahead.ts`, wired in `src/components/pdf-page/PDFPages.tsx:191-206`):

- `RENDER_AHEAD_PAGES = 4` either side of the page being read — **rebuilt from the store's
  `currentPage`**, which `useScrollerPlace` recomputes on every scroll frame;
- `RETAIN_PAGES = 10` either side, `retainPages(zoom)` dividing by the square of the zoom.

The canvas render itself (`src/pdf.ts:273`, `renderPageToCanvas`):

```ts
const scratch = document.createElement("canvas");   // ← a fresh full-page canvas, per render
scratch.width = width; scratch.height = height;
const context = scratch.getContext("2d", { alpha: false });
task = pdfPage.render({ canvasContext: context, canvas: scratch, viewport });
await task.promise;
canvas.width = width; canvas.height = height;
canvas.getContext("2d", { alpha: false })?.drawImage(scratch, 0, 0);
```

The scratch exists so a page is never emptied in place (assigning `canvas.width` clears it,
and with `alpha: false` an empty surface is *black*). After the blit it is dropped; pdf.js
deletes its `RenderTask` on completion (`node_modules/pdfjs-dist/build/pdf.mjs:15681`), so
the buffer becomes garbage — and JSC collects garbage lazily.

The CSS that is in the paint path for every tile (`src/App.css`):

| rule | line | why it matters here |
| --- | --- | --- |
| `.pages { transform: translate3d(var(--pan-x,0px), var(--pan-y,0px), 0) }` | 904 | **always on**, even at `0px` — the entire 382-page column is one composited layer |
| `.page-shell { isolation: isolate; background: var(--paper); box-shadow: 0 18px 50px rgba(0,0,0,.42) }` | 951-975 | each page is its own stacking context with a 50 px blur shadow |
| `.page-highlights { mix-blend-mode: multiply }` | 1148 | forces each page into an offscreen group, blended with the canvas |
| `.page-shell canvas { position: absolute; inset: 0; width/height: 100% }` | 972 | the bitmap is `dpr × zoom` and is *downscaled* into the CSS box |

## 6. What has already been tried

1. **The observer's root was wrong** (the window instead of the scroller), so the old
   1400 px prefetch reached nothing below the scroller's own bottom edge. Fixed, margin
   raised to 2400 px. No perceptible change.
2. **A page-count lookahead** replacing the pixel margin: paint ±4 pages from the reading
   page (`RENDER_AHEAD_PAGES`), so the lead is the same at every zoom, symmetric for
   scrolling back. No perceptible change on its own — which is itself informative: giving
   a page more time to paint did not stop the tear, so the tear is probably not "the paint
   started too late".
3. **Bounded retention**: release canvas + layers for pages beyond ±10
   (`retainPages(zoom)`). The user re-ran the dev build and reports the same problem, and
   the measurement shows the footprint still growing ~10 MB/page.

## 7. Where the ~10 MB per page plausibly goes

- **The scratch canvas** (§5): ~4.7 MB of garbage per page render. Nothing reuses it, and
  GC is lazy. Every page render is one page-bitmap-sized garbage object, and after a
  hundred pages the webview has allocated ~500 MB that only a GC will reclaim.
- **The visible canvas**: ~4.7 MB, held by the DOM. The retention change is supposed to
  give these back. Whether it does — and whether WKWebView returns a resized-to-0 canvas
  buffer to the OS at all — is **open question #1**.
- **Tiles**: a composited layer for the whole column (`translate3d` at rest) means the
  compositor is keeping raster bookkeeping for the document, not the viewport. Unmeasured;
  **open question #2**.

**Open question #3**: pdf.js keeps `commonObjs` (fonts, glyphs) and per-page caches alive
across renders; the fixed share of the footprint may be non-trivial for a 382-page document,
but it cannot explain growth that tracks pages read.

## 8. The three experiments that split the space

Everything below is cheaper than it looks, and each one halves the search. Run them in this
order; each answers a question that makes the next round short.

**E1 — probe the page column (five minutes).** The snippet in §12. Question: does the number
of *painted* canvases stay bounded as the reader moves forward? If it stays flat while RSS
climbs, the retention is working and the growth is elsewhere (H1, H5, H7). If it grows, the
release is broken and that is the bug to fix first.

**E2 — a static reproduction page (an hour).** One HTML file outside the app: 380 boxes with
`.page-shell`'s exact CSS (isolation, paper, the 50 px shadow), each with a full-page canvas
filled with a test pattern, inside the app's `.scroller`/`.pages` rules — no pdf.js, no
React, no observers. Scroll it in the same webview (drop it in `public/`, or open it in
Safari). If it tears, the cause is the CSS/compositing and pdf.js is irrelevant; if it is
smooth, the cause is the app's live behaviour (renders fighting the scroll) and H1/H5
matter. This is the single most informative hour available.

**E3 — turn the paint path off one piece at a time (fifteen minutes).** On the real dev
build, with a stylesheet override, in this order: (a) `transform: translate3d(...)` on
`.pages` removed when the pan is zero; (b) `mix-blend-mode: multiply` → `normal`; (c) the
page shadow removed. Each is a one-line change, each is reversible, and the one that makes
the tear disappear names the dominant cost.

## 9. Hypotheses, ranked by (expected effect ÷ cost)

**H1 — one scratch canvas instead of one per page.** Mechanism: §7. Cost: small — a module
level canvas (or a 2-slot pool: pdf.js throws "Cannot use the same canvas during multiple
render() operations" if two renders overlap, and the lookahead does render several pages
concurrently). Risk: low, but the scratch must be resized per page and re-created if a
render is cancelled mid-flight. Verify: RSS after reading 100 pages; expect the slope to
collapse from ~10 MB/page to the visible-canvas cost alone.

**H2 — `.pages` is a document-sized composited layer at rest.** Mechanism: `translate3d`
even at `0px` promotes the whole column; WebKit then owns tiles for a layer ~300,000 px
tall and, under scroll, cannot rasterize a tile in time → the stage shows through. Cost:
tiny — apply the transform only when the pan offset is non-zero (a class or attribute
toggled in `applyPan`, `src/components/app/ViewerWindow.tsx:1855`). Risk: low; identity
transform is visually identical, and `createTransientZoom` writes its own inline transform
during gestures. Verify: the tear during a fast scroll.

**H3 — the per-page blend group.** Mechanism: `mix-blend-mode: multiply` +
`isolation: isolate` means each visible page must be composed as a group with its canvas
backdrop; per-tile raster then cannot be a plain blit. Cost: a CSS line, but it is a
*visual* change (highlights would no longer multiply into the paper). Risk: medium —
design decision. Verify: temporarily `mix-blend-mode: normal`, scroll, compare.

**H4 — the 50 px blur box-shadow per page.** Mechanism: expensive raster per tile, at the
page's full size, on a dark background where it is barely visible (`rgba(0,0,0,.42)` on
`#252529`). Cost: a CSS line; visual change (a cheaper shadow). Verify: as H3.

**H5 — the bitmap is downscaled into the box.** Mechanism: the canvas is `dpr × zoom` and
CSS-sized to the box, so every tile paint is a *filtered resample* of a 954×1235 bitmap
rather than a blit. Cost: medium (either render at CSS resolution and lose retina
sharpness, or make the box exactly the bitmap size). Verify: paint timing via Safari
Timelines / `PerformanceObserver`, or the tear's frequency.

**H6 — no virtualization.** Mechanism: 382 page shells, each with a canvas plus several
absolutely positioned layers (highlights, text, links, hits, pins), and up to ~20 retained
pages carrying text layers of one to three thousand spans. Every scroll invalidates and
repaints inside a single enormous layer, and the DOM itself is a large object graph. Cost: large — the app queries `[data-page]` elements
imperatively (`useScrollerPlace` for the reading page, `ViewerWindow` for jumps, the band
layout for geometry), so virtualization needs those to read from data with spacer boxes
standing in for unmounted pages. Risk: high (text selection across pages, search overlay,
annotations, restore-scroll). Verify: same metrics plus a regression pass on §10.

**H7 — WebKit tile eviction independent of memory.** Mechanism: even with a modest
footprint, large canvases inside a long scroller can miss tiles during async scrolling.
Cost: unknown; candidate mitigations are promoting only the visible canvas
(`will-change`/`transform` toggled by proximity), `image-rendering`, or splitting a page
into several canvases. Risk: unknown, needs a measurement first (e.g. Safari Timelines on
the dev build, or a minimal reproduction page that isolates one page of the app's CSS).

## 10. What must not regress

Text selection and copy across pages; link annotations and their hover; the highlight pen
and its hit test; annotation pins, dragging and in-place editing; the search overlay and
its hit boxes; the thumbnail rail and its scroll-following; focus mode's band geometry
(it measures the words under the strip); restore-scroll and reading history; jumps from
the rail, a search hit and a note reference; `[data-page]` queries in `useScrollerPlace`;
both platforms (macOS WKWebView and the Windows webview).

Also a known trade-off to keep rather than regress further: with bounded retention, jumping
back more than `retainPages(zoom)` pages paints on arrival instead of being already there.
The lookahead's four pages are the lead that hides it; widening that gap costs memory.

## 11. Success criteria

1. **No `--bg` coloured pixel inside the page column during a fast scroll** — measurable by
   sampling screenshots mid-scroll (the technique in §1), or by eye over ten flicks.
2. **Bounded memory**: under ~400 MB after reading 100 pages of the 382-page document.
3. **No regression** on §10, and no new blank-sheet moment when scrolling back over pages
   the reader has just passed.

## 12. Instrumentation

**RSS per webview process** (no `ps` needed; the sandbox blocks it):

```python
import ctypes, struct
lib = ctypes.CDLL("libproc.dylib", use_errno=True)
lib.proc_listpids.restype = ctypes.c_int
lib.proc_pidinfo.restype = ctypes.c_int
lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
buf = (ctypes.c_int * 4096)()
n = lib.proc_listpids(1, 0, ctypes.byref(buf), ctypes.sizeof(buf))
path = ctypes.create_string_buffer(4096)
for i in range(n // ctypes.sizeof(ctypes.c_int)):
    pid = buf[i]
    if lib.proc_pidpath(pid, path, 4096) <= 0 or b"WebContent.xpc" not in path.raw:
        continue
    ti = ctypes.create_string_buffer(256)
    if lib.proc_pidinfo(pid, 4, 0, ti, ctypes.sizeof(ti)) > 0:      # PROC_PIDTASKINFO
        print(pid, round(struct.unpack_from("2q", ti.raw, 0)[1] / 1e6, 1), "MB")
```

The dev app's webview is the largest `com.apple.WebKit.WebContent` process that starts when
the dev window does; take a reading before and after scrolling N pages and divide by N — that
is the per-page cost, and it is the number the plan should move.

**Probe for "is the release engaging, and what is held"** — drop into `src/App.tsx`
temporarily, it answers open questions #1 and #2 in one run:

```ts
setInterval(() => {
  const canvases = [...document.querySelectorAll<HTMLCanvasElement>(".page-shell canvas")];
  const live = canvases.filter((c) => c.width > 1);
  const bytes = live.reduce((sum, c) => sum + c.width * c.height * 4, 0);
  const spans = document.querySelectorAll(".textLayer span").length;
  console.log("[probe]", {
    shells: canvases.length,
    painted: live.length,
    canvasMB: +(bytes / 1e6).toFixed(1),
    spans,
  });
}, 2000);
```

Read it against §4: if `painted` stays near `2 × (RETAIN_PAGES + 4)` and `canvasMB` stays
flat while RSS climbs, the growth is *not* the visible canvases (H1 becomes the leading
candidate). If `painted` grows with pages read, the release is not engaging and that bug is
the first thing to fix.

## 13. File map

| file | what it owns |
| --- | --- |
| `src/pdf.ts` | loading, canvas/text/link painting, the scratch canvas |
| `src/components/pdf-page/PdfPageView.tsx` | one page's lifecycle: latch, paint effects, release |
| `src/components/pdf-page/PDFPages.tsx` | the column: reads `currentPage`, builds both windows |
| `src/pageLookahead.ts` | the two reaches, and `retainPages(zoom)` |
| `src/components/pdf-page/useScrollerPlace.ts` | which page is being read (drives both windows) |
| `src/components/stage/useStageZoom.ts`, `createTransientZoom.ts` | zoom, and the transient transform on the column |
| `src/components/pdf-page/useScrollAnchor.ts` | holds the reader's place; writes `--pan-x/--pan-y` |
| `src/App.css` | the paint path: `.pages`, `.page-shell`, `.page-highlights`, `.scroller` |
| `tests/pageLookahead.test.ts`, `tests/pagesColumnProps.test.tsx` | the windowing policy |

---

## 14. Resolution (what shipped, and what the measurements said)

Implemented on branch `fix/scroll-tearing`, in the order the plan set, each one a commit of
its own. Numbers are the dev build on the 382-page document (Two Pages, 78%, DPR 2), taken
with `scripts/webkit-rss.py`.

| # | Change | Commit |
| --- | --- | --- |
| A | dev switchboard, probe/jank meter, `scripts/webkit-rss.py` | `fc69285` |
| C1 | the temporary canvas is zeroed in `finally`, and skipped entirely for a first paint (drawn in place, hidden by `data-painting` until pdf.js has filled the sheet) | `b64060c` |
| C2 | `pdfPage.cleanup()` when a page is given back — pdf.js's per-page operator list and decoded images | `f8ea7ff` |
| C3 | `src/renderScheduler.ts`: one canvas render at a time, far work on scroll-idle, near work first, layers never beside a canvas; plus the band scan in `useScrollerPlace` | `31dcffa` |
| C4 | `.pages` is a composited layer only while it is offset (`data-panned`, 2D `translate`) | `db13555` |
| C5 | the multiply group is worn only by pages that have marks, or while the pen is down | `61080dc` |
| C8 | a thumbnail's bitmap is given back when it leaves the rail | `06c63de` |

**Tear.** Five aggressive jumps of 26–38 pages each, screenshotted about a second after the
jump, showed a fully painted page area every time — no stage-coloured hole. Honest limit:
a screenshot cannot catch a tear shorter than the capture latency, and the A6 frame score
was not run. The tear is a subjective call that needs the reader's own flick.

**Memory.** Before (retention only): 822 MB at a fresh load restored to page 97, +19 MB over
a 42-page scroll. After: 1210 MB at a fresh load restored to page 73, then **905 MB** after
two flicks totalling ~76 pages — the footprint *falls* while reading forward now, because
the pages left behind give their canvas, their text layer and their pdf.js cache back.
GPU: 48 → 94 MB.

**What is still big, and where it comes from.** The fixed cost at load is ~1.2 GB, and it is
not the canvases: ~35 live pages are ~170 MB. The loader extracts text content for **every**
page up front (`src/pdf.ts:118-141`) and keeps the pdf.js items in `LoadedPage.textContent`
for the whole session, only to build the text index (`text`) and the text layer. Keeping the
index and re-deriving `textContent` per page (pdf.js will re-send it, and cleanup already
drops the cache) is the obvious next reduction, and it is not in this plan.

**Not done, and why.** C6 (cheaper page shadow) and C7 (`content-visibility: auto`) are both
visual decisions or need the annotation-clipping check the plan lists, so neither was
applied blind; `cv-auto` is available as a dev switch to try them on the real document. C9
(virtualization) is the fallback if the tear survives this round.

**How to re-run the experiments.** `localStorage.pdfPerf = "probe hud"` (then reload) prints
and draws what the column holds; add `no-pan-layer`, `no-blend`, `no-shadow`, `no-isolation`,
`cv-auto`, `no-textlayer`, `no-lookahead`, `render-parallel` or `freeze-render` to change one
candidate at a time. `freeze-render` is the discriminating one: with every render frozen,
scrolling over pages that are already painted tears only if the cause is painting rather
than the main thread.
