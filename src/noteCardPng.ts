/**
 * "Copy as PNG": one note card, painted, on the clipboard.
 *
 * A note is text, and the card it is read on is a picture of a page with the words
 * under it. Paste has to carry that whole card into another application — a slide,
 * a document, a chat — and text alone cannot: the passage it is about is half of
 * what the note says.
 *
 * Two halves, and the split is deliberate:
 *
 * - **The card is built by `html-to-image`** (`toSvg`). Turning an element into a
 *   picture by hand means re-stating every rule CSS already knows — the computed
 *   style of every node, `@font-face` files inlined as data URLs, `::before`
 *   bullets, the pictures inside the note, the mask on a card — and getting one of
 *   them wrong is a picture that reads wrong. The library does that part, and it
 *   does it well: the card here is the exported sheet's card (`buildNoteCard`), and
 *   `toSvg` hands back one SVG with everything it needs inside it.
 * - **The raster is ours**, because of one thing the library cannot know: an SVG
 *   used as an image loads nothing from outside itself, so the pictures *inside* it
 *   are decoded after the SVG has been parsed. The first paint is therefore a card
 *   without its page — reliably, in WebKit — and painting again until two passes
 *   agree is what makes the picture the card (`rasterize`).
 *
 * KaTeX is the one stylesheet the card needs from outside itself, and it cannot
 * borrow the app's: the card is staged in a **shadow root** (see `stageCard`), so the
 * document's stylesheets do not reach it, and an SVG used as an image could not load
 * one anyway. So a card with math carries the sheet itself —
 * `noteCardKatex.ts` hands it over with every woff2 face inlined as a data URL — and
 * `toSvg` is asked to skip its own font embedding (`skipFonts`), which would look in
 * the document for faces the card already has.
 *
 * The canvas is encoded to a PNG and handed to the shell, which puts it on the
 * system clipboard: writing it from the webview would mean
 * `navigator.clipboard.write`, which needs a permission the desktop webview does
 * not always grant — and it fails silently when it does not, so the reader would be
 * told "copied" and paste nothing.
 */
import { invoke } from "@tauri-apps/api/core";
import { paintAnnotationsOnPage, parseStripAnnotations } from "./annotation";
import { inlineNoteImages } from "./markdown/noteImages";
import { PICTURE_DENSITY, pictureDensity } from "./noteCardDensity";
import { katexCssForPicture } from "./noteCardKatex";
import { buildNoteCard, NOTE_CARD_WIDTH } from "./notesHtml";
import { noteReferenceIds } from "./noteReference";
import { getPreviewDocument, renderStripBand } from "./notesPreview";
import { paintHighlightsOnPage, parseHighlights } from "./stripHighlight";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Annotation, Note } from "./types/dto";

/**
 * How many times the card is painted before its last pass is taken, and how long
 * the paints are spaced.
 *
 * The first paint is the card before the engine has decoded the pictures inside it;
 * the second is usually the card. Two identical passes in a row are what says so,
 * so this is a ceiling rather than a count — 600 ms at worst, and one pass for a
 * note that is only words.
 */
const SETTLE_PASSES = 6;
const SETTLE_WAIT_MS = 120;

/**
 * How long the whole copy may take.
 *
 * Every step is a promise, and a promise that never settles would leave the reader
 * with a "Painting…" that never becomes an answer. The band render, the picture the
 * note pasted in, the raster — each is normally a fraction of a second, so a copy
 * still running after this long has failed, whatever it is waiting for, and saying
 * so is more use than waiting.
 */
const COPY_DEADLINE_MS = 20000;

/** How long the staged card waits for one of its pictures before measuring without it. */
const WAIT_FOR_PICTURE_MS = 3000;

export type NoteCardPngRequest = {
  /** The strip being copied. */
  strip: Note;
  /** The document it belongs to, for the line above the card. */
  documentName: string;
  /** Its file, for the band's picture. */
  filePath: string;
  /** Every strip of the document, so a `[note:<id>]` in this note can be drawn. */
  notes: readonly Note[];
  /** The document's pins, so an `[annotation:<id>]` in this note can be drawn. */
  annotations: readonly Annotation[];
};

export type NoteCardPngResult = { ok: boolean; message: string };

/**
 * Put one note's card on the clipboard as a PNG.
 *
 * Answers rather than throws, the same way `copyTextToClipboard` does: the caller
 * has a status line to say "copied" or "could not copy", and a request that failed
 * half-way — no picture, no SVG, no clipboard — is one sentence either way.
 */
export async function copyNoteCardAsPng(request: NoteCardPngRequest): Promise<NoteCardPngResult> {
  try {
    const blob = await withDeadline(paintCard(request), COPY_DEADLINE_MS);
    if (!blob) return { ok: false, message: "Could not paint the note as a picture." };

    // The shell decodes the PNG and writes the clipboard (`write_clipboard_image`).
    // The bytes go over as the request's raw body — a `Uint8Array` rather than an
    // argument the IPC has to serialise — because a card's PNG is hundreds of
    // kilobytes and a JSON array of numbers is several times that. Pixels would be
    // more again: the picture crosses as the PNG the canvas already made.
    await invoke("write_clipboard_image", new Uint8Array(await blob.arrayBuffer()));
    return {
      ok: true,
      message: `Copied the page ${request.strip.page_number} note as a picture — paste it into any application.`,
    };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
    return {
      ok: false,
      message: reason
        ? `Could not copy the note as a picture — ${reason}`
        : "Could not copy the note as a picture.",
    };
  }
}

/**
 * The card, painted: the PNG the clipboard is given.
 *
 * The steps in order — the band, the markup, the layout, the SVG, the raster — with
 * each one's failure left to the caller: a copy that cannot finish is one sentence
 * on the status line, and every one of these is a way for it not to.
 */
async function paintCard(request: NoteCardPngRequest): Promise<Blob | null> {
  const card = buildNoteCard({
    strip: request.strip,
    documentName: request.documentName,
    pictures: await paintBands(request),
    notes: request.notes,
    annotations: request.annotations,
  });
  // Pasted pictures are `images/<file>` in the remark: a path the app resolves, not
  // one that means anything inside a picture.
  const html = await inlineNoteImages(card.html);
  // KaTeX's rules travel with the card: the staged card cannot see the app's sheet
  // from inside its shadow root, and the picture cannot see anything outside itself.
  const styles = card.needsKatex ? `${card.styles}${await katexCssForPicture()}` : card.styles;

  const staged = await stageCard(styles, html);
  try {
    // Loaded on the first copy rather than with the viewer: the library is only
    // needed by this one gesture, and it is a chunk of its own. A chunk that cannot
    // be fetched (a dev server that went away mid-session) surfaces as the engine's
    // own "Importing a module script failed", which says nothing to a reader — so it
    // is replaced with the one thing that fixes it.
    const { toSvg } = await import("html-to-image").catch(() => {
      throw new Error("the picture painter could not be loaded — reload the window");
    });
    const svg = await toSvg(staged.card, {
      width: staged.width,
      height: staged.height,
      // The pictures in the card are data URLs already (`inlineNoteImages`, and the
      // band's own paint): a cache-busting suffix would only break them.
      cacheBust: false,
      includeStyleProperties: styleProperties(),
      // The card carries the only faces it needs — KaTeX's, inlined above. The
      // library's own font embedding reads the *document's* stylesheets, which is
      // where the app's copy of that sheet lives and where the staged card inside a
      // shadow root cannot see it.
      skipFonts: true,
    });
    return await rasterize(svg, staged.width, staged.height);
  } finally {
    staged.discard();
  }
}

/**
 * How many bands one picture may paint.
 *
 * A note can point at other notes, and those at more; a note that points at a dozen
 * is a hub, and painting every page it names would take that many page renders for
 * one copy. Past this the rest of the references are drawn as text, which is what a
 * reference into another document looks like too.
 */
const MAX_BANDS = 10;

/**
 * The bands the picture needs, with their marks, as PNG data URLs by strip id.
 *
 * The note's own band comes first, then the bands of the notes it points at: a
 * nested note is drawn as a card with its page under it (`nestedNoteHtml`), and
 * without these the picture of a note is a note whose references are text-only —
 * which is what the first version of this module produced.
 *
 * Only ids this document holds can be painted (a `[note:<id>]` may name a note in
 * another PDF, which nothing here can reach), and a note already painted is not
 * painted twice, so a pair of notes that point at each other stops.
 *
 * A band that cannot be painted is left out: a document that has moved has no page
 * to render, and the card is still its words.
 */
async function paintBands(request: NoteCardPngRequest): Promise<Map<number, string>> {
  const byId = new Map(request.notes.map((note) => [note.id, note]));
  const bands = new Map<number, string>();
  const queue: Note[] = [request.strip];
  const seen = new Set<number>();

  // A document that has moved has nothing to paint, and the card is still its words.
  // Opened once, outside the loop, so that is one line in the console rather than
  // one per band.
  let pdf: PDFDocumentProxy;
  try {
    pdf = await getPreviewDocument(request.filePath);
  } catch (cause) {
    console.warn("note card: the page picture could not be painted", cause);
    return bands;
  }

  while (queue.length > 0 && bands.size < MAX_BANDS) {
    const note = queue.shift() as Note;
    if (seen.has(note.id)) continue;
    seen.add(note.id);

    try {
      bands.set(note.id, await paintBand(pdf, note));
    } catch (cause) {
      // One band that cannot be rendered is not the copy's failure: that card is
      // drawn without its page, and the next reference may still paint.
      console.warn("note card: the page picture could not be painted", cause);
    }

    for (const id of noteReferenceIds(note.remark)) {
      const target = byId.get(id);
      if (target) queue.push(target);
    }
  }

  return bands;
}

/**
 * One strip's band, with its marks, as a PNG data URL.
 *
 * The same picture the export paints, and a little wider than the box it lands in
 * (the card's padding and border come out of that width), so the card carries the
 * yellow strokes and the pins that are on the page rather than a clean re-render of
 * it. The pins' *writings* are not painted here: they are markdown, and a canvas
 * cannot render them — the card draws them as HTML over the picture, exactly as the
 * export does.
 */
async function paintBand(pdf: PDFDocumentProxy, strip: Note): Promise<string> {
  const canvas = document.createElement("canvas");
  await renderStripBand(canvas, pdf, strip, NOTE_CARD_WIDTH * PICTURE_DENSITY).promise;
  paintHighlightsOnPage(canvas, parseHighlights(strip.highlights), strip);
  paintAnnotationsOnPage(canvas, parseStripAnnotations(strip.annotations), strip, {
    writing: false,
  });
  return canvas.toDataURL("image/png");
}

/**
 * The CSS properties worth copying onto the clone, and nothing else.
 *
 * `html-to-image` copies the computed style of **every** property onto **every**
 * node by default, and the list is taken from the document's root — which in this
 * app carries Monaco's theme: some sixteen hundred `--vscode-*` custom properties,
 * a few of which hold whole SVG data URLs. That is 1995 declarations per node,
 * about 100 kB each, and the card's 525 nodes came to a **72 MB** SVG that the
 * engine refuses to load at all ("Loading error", five seconds later).
 *
 * Custom properties are the ones to drop, and they are also the ones that are not
 * needed: the card's own stylesheet travels inside the picture, so the variables it
 * uses are defined there, and every `var()` in a standard property has already been
 * resolved by the time its computed value is copied.
 */
let cachedProperties: string[] | null = null;
function styleProperties(): string[] {
  if (!cachedProperties) {
    cachedProperties = [...getComputedStyle(document.documentElement)].filter(
      (name) => !name.startsWith("--"),
    );
  }
  return cachedProperties;
}

/** A card laid out and measured, waiting to be painted. */
type StagedCard = {
  /** The card itself, in this document, with its stylesheet on it. */
  card: HTMLElement;
  /** Its size in CSS pixels. */
  width: number;
  height: number;
  /** Take it off the window again. */
  discard: () => void;
};

/**
 * Lay the card out, measure it, and hand it back for painting.
 *
 * A shadow root, not the page: the export's sheet is written for a document of its
 * own — it colours the palette, names `.strip` and `.markdown-body` — and in the app
 * those names belong to other things. A shadow root is the one place the two can
 * meet without either restyling the other, and the palette is rooted at `.shot`
 * rather than at `:root` for exactly this reason (see `notePalette`).
 *
 * The card carries its own `<style>`, so the same markup is a card wherever it is
 * read: here, and in the SVG it is painted through.
 *
 * It has to be *in* the document all the same, and laid out: a `display: none` box
 * measures nothing, and `toSvg` reads the computed style of a node that is being
 * rendered. So it stands off the left edge, transparent, taking no pointer.
 */
async function stageCard(styles: string, html: string): Promise<StagedCard> {
  const host = document.createElement("div");
  host.style.cssText =
    `position:fixed;top:0;left:${-4 * NOTE_CARD_WIDTH}px;` +
    `width:${NOTE_CARD_WIDTH}px;opacity:0;pointer-events:none;`;
  const root = host.attachShadow({ mode: "open" });
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const card = holder.firstElementChild;
  if (!(card instanceof HTMLElement)) throw new Error("the card produced no markup");

  const sheet = document.createElement("style");
  sheet.textContent = styles;
  card.insertAdjacentElement("afterbegin", sheet);
  root.append(holder);
  document.body.append(host);

  try {
    await whenPicturesAreReady(root);
    const box = card.getBoundingClientRect();
    return {
      card,
      width: Math.max(1, Math.ceil(box.width)),
      height: Math.max(1, Math.ceil(box.height)),
      discard: () => host.remove(),
    };
  } catch (cause) {
    // The card is the caller's to take away only once it has one; a failed stage
    // leaves nothing behind.
    host.remove();
    throw cause;
  }
}

/**
 * Wait until every picture in the staged card is in hand.
 *
 * The band's picture is written `loading="lazy"` by `stripFigure`, which is right
 * for an exported file read top to bottom — a folder of forty notes should not paint
 * forty pages to show its first card — and wrong for a card staged off the left edge
 * of the window: the engine never begins the fetch, so the picture never arrives.
 * It cost the first version of this module every copy it ever attempted. So the
 * staged copy asks for its pictures eagerly, and waits for the load.
 *
 * A picture that cannot be loaded is a picture missing from the copy, not a copy that
 * cannot be made: the wait gives up (and measures the card without it) rather than
 * holding the reader at "Painting…" for a file that is not coming.
 */
async function whenPicturesAreReady(root: ParentNode): Promise<void> {
  const pictures = [...root.querySelectorAll("img")];
  for (const picture of pictures) picture.loading = "eager";
  await Promise.all(pictures.map(whenPictureLoads));
}

function whenPictureLoads(picture: HTMLImageElement): Promise<void> {
  if (picture.complete) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      picture.removeEventListener("load", done);
      picture.removeEventListener("error", done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, WAIT_FOR_PICTURE_MS);
    picture.addEventListener("load", done);
    picture.addEventListener("error", done);
  });
}

/**
 * Paint the SVG and encode it.
 *
 * The SVG comes from `toSvg` at the card's CSS size, and is drawn at the density, so
 * the whole card — type, hairlines, the picture — is rendered at that density rather
 * than a smaller card being blown up.
 *
 * Painting is repeated until two passes agree (`SETTLE_PASSES`): an image inside an
 * SVG used as an image is decoded after the SVG has been parsed, so the first paint
 * is the card without its page. `getImageData` is how the passes are compared — and
 * it is also what proves the canvas is untainted, since a canvas holding a
 * cross-origin picture throws here rather than at the encoder.
 *
 * The SVG it is handed is a few megabytes (the card's computed styles, its sheet,
 * KaTeX's faces and the band), which is normal and worth knowing before hunting a
 * memory problem: `styleProperties()` is what keeps it from being seventy.
 */
async function rasterize(svg: string, cardWidth: number, cardHeight: number): Promise<Blob | null> {
  const density = pictureDensity(cardWidth, cardHeight);
  const width = Math.round(cardWidth * density);
  const height = Math.round(cardHeight * density);

  const picture = new Image();
  picture.src = svg;
  await picture.decode();

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  // Opaque: a picture pasted into a document is paper, and a transparent note would
  // take the colour of whatever it landed on.
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return null;

  let previous: Uint8ClampedArray | null = null;
  for (let pass = 0; pass < SETTLE_PASSES; pass += 1) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(picture, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    if (previous && samePixels(previous, pixels)) break;
    previous = pixels;
    await wait(SETTLE_WAIT_MS);
  }

  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
}

/** Whether two paints are the same picture: the test for "the card has settled". */
function samePixels(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

/** A promise that fails if `work` has not answered within `milliseconds`. */
function withDeadline<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error(`it took longer than ${Math.round(milliseconds / 1000)}s`)),
      milliseconds,
    );
    work.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (cause) => {
        window.clearTimeout(timer);
        reject(cause);
      },
    );
  });
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}
