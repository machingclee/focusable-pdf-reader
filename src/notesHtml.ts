/**
 * One document's notes as a standalone HTML file.
 *
 * The export is the reading copy of what the Notes column and the Library tab
 * show: the same folders, in the same order, with each strip's picture, page and
 * note. It has to survive leaving the app — mailed, put in a folder, opened on a
 * phone — so the only things it asks for over the network are KaTeX's stylesheet
 * and fonts, and only when a note actually contains math.
 *
 * It keeps the folder structure the app shows, and it keeps it folded: every
 * folder is a row that opens, closed to begin with, exactly as the notes column
 * opens. A file that read as chapter after chapter of notes would bury its own
 * index — the reader would scroll past four folders to reach the fifth — and
 * would paint every strip picture in the document just to show the first one.
 * The rows are `<details>` elements, so the opening is the browser's, not this
 * module's: it works with scripts blocked, from the keyboard, and in whatever
 * engine the reader's phone happens to ship.
 *
 * Everything here is pure: no DOM, no Tauri, no React. Markdown becomes HTML
 * through the same remark/rehype family the note popup uses (GFM, math, raw HTML,
 * highlighting), numbers are formatted with `Intl`, and the strip pictures arrive
 * as data URLs from `notesExport.ts`, which is the half that owns a canvas.
 * Keeping the split here means the file's shape can be asserted in a test rather
 * than inspected by eye.
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeStringify from "rehype-stringify";
import { remarkDisplayMath } from "./markdown/remarkDisplayMath";
import { markdownText, noteSummary } from "./notesText";
import {
  annotationFontPt,
  annotationLinePt,
  annotationMark,
  parseStripAnnotations,
} from "./annotation";
import {
  NOTE_REFERENCE_TAG,
  maximizeNoteReferences,
  noteReferenceIdOf,
  rehypeNoteReferences,
} from "./noteReference";
import {
  ANNOTATION_REFERENCE_TAG,
  annotationReferenceIdOf,
  annotationReferenceIsBlock,
  rehypeAnnotationReferences,
} from "./annotationReference";
import type { HastNode } from "./markdown/toc";
import type { Annotation, Note, NoteFolderWithNotes } from "./types/dto";

export type NotesHtmlInput = {
  /** The document's name, as the notes list shows it. */
  documentName: string;
  /** Where the PDF lives: provenance for a file that may outlive the app. */
  filePath: string;
  folders: NoteFolderWithNotes[];
  /** Strips that sit in no folder, in their own order. */
  unfiled: Note[];
  /** When the export was written, in epoch milliseconds. */
  generatedAt: number;
  /**
   * Strip pictures as PNG data URLs, keyed by strip id. A missing entry is not
   * an error: a moved PDF still exports its notes, just without the pictures.
   */
  thumbnails?: ReadonlyMap<number, string>;
  /**
   * The document's pins, when the host already has them.
   *
   * A note points at a pin with `[annotation:<id>]`, and the file draws what the
   * pin says where the reference stands. The strips' own `annotations` answer the
   * pins on their pages (`annotationsForExport`), so this is a completion rather
   * than the source: a pin may stand on a page this export has no strip for —
   * folded, filtered out of the list, or never saved as a strip at all.
   */
  annotations?: readonly Annotation[];
  /**
   * When true, folders start open and strip pictures load eagerly with synchronous
   * decoding so headless print-to-PDF captures every image without lazy-load blanks.
   */
  forPrint?: boolean;
};

/** One pin as a reference can draw it: what it says, and the page it stands on. */
export type AnnotationWriting = Pick<Annotation, "id" | "page_number" | "text">;

/* ── Escaping and formatting ──────────────────────────────────────────────── */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for HTML. Every value that is not a rendered markdown tree goes through this. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

/** `1 folder` / `2 folders`, without the caller repeating the plural rule. */
function count(value: number, one: string, many = `${one}s`): string {
  return `${value} ${value === 1 ? one : many}`;
}

/** A timestamp that still reads correctly months after the export was written. */
function formatMoment(milliseconds: number): string {
  return new Date(milliseconds).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** A `<time>` element, so the machine-readable instant survives the pretty text. */
function timeTag(milliseconds: number): string {
  return `<time datetime="${new Date(milliseconds).toISOString()}">${escapeHtml(formatMoment(milliseconds))}</time>`;
}

/* ── Markdown ─────────────────────────────────────────────────────────────── */

/**
 * The note pipeline: the popup previewer's plugin list, minus the app-only
 * passes (source-line tags, search highlighting, heading ids for a contents
 * sidebar inside the note).
 *
 * Built once at module scope: `unified` processors are immutable once frozen by
 * the first `processSync`, and every note in an export wants the same one.
 */
const noteProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDisplayMath)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeHighlight)
  .use(rehypeKatex)
  .use(rehypeEmbedReferences)
  .use(rehypeStringify, { allowDangerousHtml: true })
  .freeze();

/**
 * The notes a reference can be drawn from.
 *
 * The export's list skips a folded card, but a `[note:<id>]` inside a note that
 * is open still names that card. The map holds every strip of the document,
 * folded ones included, so the reference can be drawn anyway. It is not counted
 * as a strip of its own.
 */
export type NoteRenderContext = {
  notes: ReadonlyMap<number, Note>;
  thumbnails?: ReadonlyMap<number, string>;
  /** The pins a `[annotation:<id>]` may name, by id. */
  annotations?: ReadonlyMap<number, AnnotationWriting>;
  /** Notes already being drawn on the way here, so a note that points at itself stops. */
  chain?: readonly number[];
  forPrint?: boolean;
};

/**
 * Render one note's markdown.
 *
 * A note that cannot be parsed must not cost the reader the other fifty, so a
 * failure falls back to the note's own text rather than throwing out of the
 * export. With a context, each `[note:<id>]` is drawn as that note, full width,
 * and each `[annotation:<id>]` as the pin it names; without one the references
 * stay the text the reader typed, only the dragged width removed — which is the
 * shape a pin's own writing is drawn in, for the reason `AnnotationReference`
 * gives: a reference inside a pin that pointed back at the pin would be a chain.
 */
export function renderNoteMarkdown(markdown: string, context?: NoteRenderContext): string {
  // A nested note fills the page. The width it was dragged to belongs to the
  // column it was resized in, not to a file read somewhere else.
  const reading = maximizeNoteReferences(markdown);
  try {
    const file = context
      ? noteProcessor.processSync({ value: reading, data: { noteContext: context } })
      : noteProcessor.processSync(reading);
    return String(file);
  } catch {
    return `<p class="note-fallback">${escapeHtml(reading)}</p>`;
  }
}

/**
 * Turn `[note:<id>]` and `[annotation:<id>]` into what they name, once the
 * markdown is a tree.
 *
 * Runs only when a render was given the document's notes. A reference in a code
 * block stays the characters the reader typed: the passes that find references
 * leave those nodes alone.
 */
function rehypeEmbedReferences() {
  return (tree: HastNode, file: { data: Record<string, unknown> }) => {
    const context = file.data.noteContext as NoteRenderContext | undefined;
    if (!context) return;
    rehypeNoteReferences()(tree);
    rehypeAnnotationReferences()(tree);
    embedReferences(tree, context);
  };
}

/**
 * Every reference left in the tree, replaced by the HTML it stands for.
 *
 * Both are replaced here rather than by a component, because the file is read by
 * a browser that knows nothing about this app: what a reference becomes has to be
 * plain markup in the document, the same way a strip's picture does.
 */
function embedReferences(node: HastNode, context: NoteRenderContext): void {
  if (!node.children) return;
  node.children = node.children.map((child) => {
    if (child.type === "element" && child.tagName === NOTE_REFERENCE_TAG) {
      const id = noteReferenceIdOf(child);
      return { type: "raw", value: id === null ? "" : nestedNoteHtml(id, context) };
    }
    if (child.type === "element" && child.tagName === ANNOTATION_REFERENCE_TAG) {
      const id = annotationReferenceIdOf(child);
      const block = annotationReferenceIsBlock(child);
      return { type: "raw", value: id === null ? "" : annotationReferenceHtml(id, context, block) };
    }
    embedReferences(child, context);
    return child;
  });
}

/** One referenced note, drawn open and as wide as the note that holds it. */
function nestedNoteHtml(id: number, context: NoteRenderContext): string {
  const chain = context.chain ?? [];
  if (chain.includes(id)) {
    return `<p class="nested-missing">Note ${id} is already open above</p>`;
  }
  const note = context.notes.get(id);
  if (!note) return `<p class="nested-missing">Note ${id} is not in this document</p>`;

  const remark = note.remark.trim();
  const body = remark
    ? `<div class="nested-note-body markdown-body">${renderNoteMarkdown(remark, {
        ...context,
        chain: [...chain, id],
      })}</div>`
    : `<p class="note is-empty">${escapeHtml(note.text_excerpt || "No note on this strip yet.")}</p>`;

  return (
    `<article class="nested-note">` +
    stripFigure(
      note,
      context.thumbnails,
      `Page ${note.page_number}, the note this one points at`,
      context.forPrint,
    ) +
    body +
    `<p class="nested-meta">Page ${note.page_number}</p>` +
    `</article>`
  );
}

/** How much of a pin's writing a reference's tooltip carries before it is cut. */
const REFERENCE_TEASER_CHARS = 90;

/**
 * One `[annotation:<id>]`, drawn where the reader wrote it.
 *
 * The same two shapes the notes column draws (`AnnotationReference`): a pill when
 * the reference rides a sentence, because a card there would break the sentence it
 * belongs to, and a small card when it stands on its own line — the pin's name, the
 * page, and the writing underneath, which is what a reader following a reference
 * from prose wants to read before the page moves.
 *
 * The writing is drawn by the pipeline **without** a context, so a pin whose
 * writing named a note or another pin keeps those characters instead of drawing a
 * card inside a card — and a pin that named itself is a sentence rather than a
 * chain. That is the rule the app's own card follows.
 */
function annotationReferenceHtml(id: number, context: NoteRenderContext, block: boolean): string {
  const pin = context.annotations?.get(id);
  if (!pin) return missingAnnotationHtml(id, block);

  const label = `Annotation ${id}`;
  const place = `Page ${pin.page_number}`;
  const teaser = flattenTeaser(markdownText(pin.text), REFERENCE_TEASER_CHARS);
  // The tooltip is all the pill can afford: a reference inside a sentence has no
  // room to print the pin's words without pushing the sentence off its own line.
  const title = teaser ? `${label} · ${place} — ${teaser}` : `${label} · ${place}`;

  if (!block) {
    return (
      `<span class="ann-ref-chip" title="${escapeHtml(title)}">` +
      ANNOTATION_ICON +
      `<span class="ann-ref-label">${escapeHtml(label)}</span>` +
      `<span class="ann-ref-page">p.${pin.page_number}</span>` +
      `</span>`
    );
  }

  const writing = pin.text.trim() ? renderNoteMarkdown(pin.text) : "";
  return (
    `<div class="ann-ref">` +
    `<span class="ann-ref-head">` +
    ANNOTATION_ICON +
    `<span class="ann-ref-label">${escapeHtml(label)}</span>` +
    `<span class="ann-ref-meta">${escapeHtml(place)}</span>` +
    `</span>` +
    (writing ? `<div class="ann-ref-body markdown-body">${writing}</div>` : "") +
    `</div>`
  );
}

/**
 * A reference this file cannot answer, drawn as the reference it is.
 *
 * The export is one document's notes and a reference is cross-document by design
 * (`annotationReference.ts`), so the pin it names may live in another PDF — or
 * stand on a page whose strip this export does not have. The line says that much
 * rather than leaving the reader with the syntax the note was written in, the same
 * way a note that is not here is answered by `nested-missing`.
 */
function missingAnnotationHtml(id: number, block: boolean): string {
  const label = `Annotation ${id}`;
  const answer = `${label} is not in this export`;
  return block
    ? `<p class="ann-ref-line is-block">${escapeHtml(answer)}</p>`
    : `<span class="ann-ref-line is-inline" title="${escapeHtml(answer)}">${escapeHtml(label)}</span>`;
}

/** The pin's words on one line and cut, so a tooltip stays a tooltip. */
function flattenTeaser(text: string, limit: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > limit ? `${oneLine.slice(0, limit - 1)}…` : oneLine;
}

/**
 * The pins a `[annotation:<id>]` in this file can be answered with, by id.
 *
 * Two sources, the same pair the notes column reads (`annotationSearch.ts`): the
 * document's annotation list when the host passed one, and the pins the strips
 * themselves carry — a strip hands over every pin on its page, so a note about a
 * page answers its own references without a request. The list is read first, so
 * where both hold a pin the row wins: it is the copy the app keeps refreshed.
 */
function annotationsForExport(
  rows: readonly Annotation[] | undefined,
  notes: readonly Note[],
): ReadonlyMap<number, AnnotationWriting> {
  const pins = new Map<number, AnnotationWriting>();
  const add = (pin: AnnotationWriting) => {
    if (!pins.has(pin.id)) pins.set(pin.id, pin);
  };
  for (const row of rows ?? []) add(row);
  for (const note of notes) {
    // A strip's `annotations` are the document's pins on that strip's page, so the
    // page number comes from the strip rather than from the pin.
    for (const pin of parseStripAnnotations(note.annotations)) {
      add({ id: pin.id, page_number: note.page_number, text: pin.text });
    }
  }
  return pins;
}

/* ── The document ─────────────────────────────────────────────────────────── */

type Group = {
  /** Anchor id, unique across folders and the unfiled section. */
  id: string;
  name: string;
  strips: Note[];
};

/**
 * KaTeX's stylesheet and fonts, the export's one network dependency.
 * Pinned to 0.16 to match `rehype-katex`'s `katex@^0.16.0` markup — KaTeX 0.19+
 * prefixed `.base`, `.strut`, `.sizing`, etc. with `katex-`, which leaves 0.16
 * markup unstyled and collapses formula heights.
 */
const KATEX_STYLESHEET = "https://cdn.jsdelivr.net/npm/katex@0.16/dist/katex.min.css";

/**
 * A folder icon, inline so the file needs no image of its own.
 *
 * Sized and drawn like the row it sits in: 19 px, next to a 15 px name, which is
 * the same proportion the notes column uses. A folder in this file is a level of
 * the structure rather than a section title over a page of cards — the rows fold,
 * so the icon marks which row is a folder and leaves the words to carry the name.
 */
const FOLDER_ICON =
  '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

/**
 * The disclosure arrow: one glyph that turns, so a row never changes width when
 * its folder opens or closes.
 *
 * Drawn pointing right because that is the state every folder ships in, and
 * rotated a quarter turn by `[open]` in the stylesheet. The size is the row's, not
 * the icon's: it has to read as a control beside a folder name, not as a second
 * icon competing with it.
 */
const CHEVRON_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9 5l7 7-7 7"/></svg>';

/**
 * The mark a reference wears, inline like the two above.
 *
 * The speech square the notes column puts beside "Annotation 12" — the same glyph
 * (`MessageSquareText` in the app), so a pill in the file reads as the pill the
 * reader clicked in the column rather than as another kind of link.
 */
const ANNOTATION_ICON =
  '<svg class="ann-ref-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>' +
  '<path d="M7 11h10"/><path d="M7 15h6"/><path d="M7 7h8"/></svg>';

/**
 * The strips an export lists as their own cards.
 *
 * Folding is a choice about the card in the list, so a folded strip is left out
 * of that list and out of the counts. A note that another note points at is not
 * one of those cards: it is drawn inside the note that names it, folded or not.
 */
function stripsForExport(strips: Note[]): Note[] {
  return strips.filter((strip) => strip.expanded !== false);
}

/** The folder-shaped groups of the document, in the order the notes list shows them. */
function buildGroups(folders: NoteFolderWithNotes[], unfiled: Note[]): Group[] {
  const groups: Group[] = folders.map((folder) => ({
    id: `folder-${folder.id}`,
    name: folder.name,
    strips: stripsForExport(folder.notes),
  }));
  // The app's "No folder" section sits below the folders, so it is last here too.
  const loose = stripsForExport(unfiled);
  if (loose.length > 0) {
    groups.push({ id: "group-unfiled", name: "No folder", strips: loose });
  }
  return groups;
}

/**
 * The band's picture, when one was painted, and the pins' writings under it.
 *
 * The size is the band's own, in PDF points, so the box keeps its shape before
 * the picture decodes. The stylesheet draws it at the full width of whatever
 * card it sits in.
 *
 * The pins are *in* the picture, painted with the highlights; their writings are not,
 * because a canvas cannot render markdown — see `stripWritings`, which prints them
 * under the page as HTML. Both live inside this `<figure>`, so the one control here
 * (the picture, which opens on its own) carries the writing with it.
 */
function stripFigure(
  strip: Note,
  thumbnails: ReadonlyMap<number, string> | undefined,
  alt: string,
  forPrint = false,
): string {
  const picture = thumbnails?.get(strip.id);
  if (!picture) return "";
  const knownBox =
    strip.page_width > 0 && strip.height > 0
      ? ` width="${Math.max(1, Math.round(strip.page_width))}" height="${Math.max(1, Math.round(strip.height))}"`
      : "";
  const loadingAttr = forPrint ? ` decoding="sync"` : ` loading="lazy"`;
  return (
    `<figure class="strip-picture">` +
    `<img src="${escapeHtml(picture)}" alt="${escapeHtml(alt)}"${knownBox}${loadingAttr} />` +
    stripWritings(strip) +
    `</figure>`
  );
}

/**
 * The pins' writings, laid over the picture in the page's own points.
 *
 * An annotation is **markdown** — the page in the app renders it as such, a `$…$` and
 * all — and a canvas can only paint its words, so the picture carries the pins and the
 * writing is rendered here by the note pipeline and placed over it, exactly where it
 * was written: the same split the notes column's preview makes (`StripThumbnail`), in
 * the one shape a file can carry.
 *
 * Over the page, and never cut by it. The cards are placed against the picture, but
 * they are laid out in the page's flow rather than absolutely: the layer is pulled up
 * over the image by the band's own height (`--strip-band`, a share of the picture's
 * width in `cqw`) and keeps that height as its floor, so the figure ends up as tall as
 * the band *or* the writing, whichever is deeper. A writing that runs past the bottom
 * of the band therefore grows white paper under the picture instead of disappearing
 * into the crop: it stays exactly where it stands, and the whole of it is read.
 *
 * Placement is in the page's own points as shares of the picture — per cent of the
 * width for every offset (which is what a percentage margin is resolved against, the
 * vertical ones included), `cqw` for the type — so it keeps its place and its scale
 * wherever the file is read, at any column width and on paper. An engine without
 * container units lays the layer under the picture at the note's own size instead: the
 * writing is then out of place but whole, which is the right way round to fail.
 *
 * The layer takes no pointer: the picture underneath is the one control here, and the
 * window it opens carries these writings with it.
 *
 * A `[note:<id>]` inside a pin's writing stays the reference it was written as: drawing
 * that card inside a preview-scale writing would be a note inside a note, and the export
 * already lists every note on its own.
 */
function stripWritings(strip: Note): string {
  const pageWidth = strip.page_width;
  const bandHeight = strip.height;
  if (!(pageWidth > 0) || !(bandHeight > 0)) return "";
  const annotations = parseStripAnnotations(strip.annotations);
  if (annotations.length === 0) return "";
  const band = { top: strip.top, height: bandHeight, page_width: pageWidth };
  const cards: string[] = [];
  for (const annotation of annotations) {
    // Measured at the page's own width, `annotationMark` answers in PDF points — the
    // space the picture was painted in — so its boxes are already shares of the band.
    const mark = annotationMark(annotation, band, pageWidth);
    if (!mark || mark.card.width <= 0) continue;
    const body = renderNoteMarkdown(annotation.text);
    if (!body) continue;
    // The type is the pin's own: the reader may have taken it up or down, and the
    // picture has to be the writing they see in the app. Both lengths are shares of
    // the picture's width, like every other length on this layer.
    const font = annotationFontPt(annotation.font_size);
    cards.push(
      `<div class="strip-writing markdown-body" style="` +
        `--writing-font:${shareOf(font, pageWidth, "cqw")};` +
        `--writing-line:${shareOf(annotationLinePt(font), pageWidth, "cqw")};` +
        `margin-left:${shareOf(mark.card.left, pageWidth)};` +
        `margin-top:${shareOf(mark.card.top, pageWidth)};` +
        `width:${shareOf(mark.card.width, pageWidth)}">${body}</div>`,
    );
  }
  if (cards.length === 0) return "";
  return (
    `<div class="strip-writings" style="` +
    `--strip-band:${shareOf(bandHeight, pageWidth, "cqw")}">` +
    cards.join("") +
    `</div>`
  );
}

/** One length as a share of the picture, to three places: `12.5%` or `1.716cqw`. */
function shareOf(part: number, whole: number, unit = "%"): string {
  const value = whole > 0 ? (part / whole) * 100 : 0;
  return `${Math.round(value * 1000) / 1000}${unit}`;
}

/**
 * What the file needs in hand to draw a note, gathered once per export.
 *
 * Every card is rendered against the same three maps — the document's strips, the
 * pictures painted for them, and the pins its references may name — so they travel
 * together rather than as three arguments that are always passed as a set.
 */
type ExportIndex = {
  notes: ReadonlyMap<number, Note>;
  thumbnails?: ReadonlyMap<number, string>;
  annotations: ReadonlyMap<number, AnnotationWriting>;
  forPrint?: boolean;
};

/**
 * One strip: its picture, where it came from, and the note itself.
 *
 * The picture carries its size in PDF points. The band is always the page's full
 * width by the strip's height, so the ratio is known before a pixel decodes — and
 * the box keeps that height while the browser defers the picture, which is what
 * makes a jump into a folder land on the right card instead of somewhere above it.
 */
function stripCard(strip: Note, index: ExportIndex): string {
  const note = strip.remark.trim();
  const figure = stripFigure(
    strip,
    index.thumbnails,
    `Page ${strip.page_number} of the PDF, the saved strip`,
    index.forPrint,
  );

  const body = note
    ? `<div class="note markdown-body">${renderNoteMarkdown(strip.remark, {
        ...index,
        chain: [strip.id],
      })}</div>`
    : `<p class="note is-empty">${escapeHtml(strip.text_excerpt || "No note on this strip yet.")}</p>`;

  return (
    `<article class="strip" id="strip-${strip.id}">${figure}` +
    `<div class="strip-text">` +
    `<p class="strip-meta"><span class="strip-page">Page ${strip.page_number}</span>` +
    `<span class="dot">·</span><span class="strip-saved">Saved ${timeTag(strip.created_at)}</span>` +
    (note ? "" : `<span class="dot">·</span><span class="strip-flag">no note</span>`) +
    `</p>${body}</div></article>`
  );
}

/* ── One note, on its own, as a picture ───────────────────────────────────── */

/**
 * How wide a note's card is when it is copied as a picture, in CSS pixels.
 *
 * The export's reading column, less its margins: a card in the file is 716 px
 * wide, and a picture of one note should be the same card rather than a second
 * design that has to be kept in step with it. The copy is rendered at twice this
 * width in device pixels (see `noteCardPng.ts`), so the picture stays sharp when
 * it is pasted into a document and printed.
 */
export const NOTE_CARD_WIDTH = 716;

/**
 * The page's own padding around the card in that picture. It is what gives the
 * card a white margin to sit on and the caption above it a line of its own.
 */
const NOTE_CARD_PADDING = 16;

export type NoteCardInput = {
  /** The strip being copied: its page, its band and its note. */
  strip: Note;
  /** The document it belongs to, printed above the card as its provenance. */
  documentName: string;
  /**
   * Bands as PNG data URLs, by strip id: this note's, and the ones the notes
   * inside it point at.
   *
   * A nested note is drawn with its own page picture (`nestedNoteHtml`), so the
   * pictures of the notes this one references travel too — an id with no entry is
   * simply a card drawn without its band, which is what a document that has moved,
   * or a reference into another PDF, looks like.
   */
  pictures?: ReadonlyMap<number, string>;
  /**
   * Every strip of the document, so a `[note:<id>]` inside this note is drawn as
   * the note it names. Only this strip's picture is passed on: the cards a note
   * refers to are drawn from their text, which costs no page render.
   */
  notes?: readonly Note[];
  /** The document's pins, so an `[annotation:<id>]` is drawn as the pin it names. */
  annotations?: readonly Annotation[];
  /**
   * When true, folders start open and strip pictures load eagerly with synchronous
   * decoding so headless print-to-PDF captures every image without lazy-load blanks.
   */
  forPrint?: boolean;
};

export type NoteCard = {
  /** The card's markup: a caption, then one strip. */
  html: string;
  /**
   * Everything it needs to look like the export's card.
   *
   * It travels *with* the markup into the picture — the SVG that the card is
   * rasterized through carries this sheet, because a picture cannot reach a
   * stylesheet: the app's own CSS is not in it, and a document made of one image
   * has no `body` for the export's page rules to apply to.
   */
  styles: string;
  /**
   * Whether the note has math in it.
   *
   * KaTeX's rules are not in this sheet — they are the app's, and the card is
   * staged where that sheet does not reach (`noteCardKatex.ts`). This is how the
   * painter knows to carry them.
   */
  needsKatex: boolean;
};

/**
 * One note's card, as a picture is made of it.
 *
 * The reason this lives here rather than beside the shell call that paints it:
 * the card **is** the exported sheet's card (`stripCard`). A copy that read
 * differently from the file the Export button writes would be two designs for one
 * thing, and the difference would only be found by pasting both.
 *
 * What the picture adds is the line over the card: a note pasted into a document
 * of its own no longer has a notes column above it saying which PDF, and which
 * page, it came from. The card's own meta line keeps the app's wording — "Page 8 ·
 * Saved Thursday" — so the two are read as one card rather than as a card and a
 * file name that happened to land above it.
 */
export function buildNoteCard(input: NoteCardInput): NoteCard {
  const notes = input.notes ?? [];
  const index: ExportIndex = {
    notes: new Map(notes.map((note) => [note.id, note])),
    thumbnails: input.pictures,
    annotations: annotationsForExport(input.annotations, notes),
  };

  // A document's name is a file name: `&` and `<` in one are the reader's own
  // words, not markup.
  const caption =
    `<p class="shot-caption">` +
    `<span class="shot-doc">${escapeHtml(input.documentName)}</span>` +
    `<span class="dot">·</span>` +
    `<span class="shot-page">Page ${input.strip.page_number}</span>` +
    `</p>`;

  const html = `<div class="shot">${caption}${stripCard(input.strip, index)}</div>`;
  return {
    html,
    styles: `${EXPORT_CSS}${NOTE_CARD_CSS}`,
    // Math is the one thing in a card that is not drawn by this sheet: KaTeX ships
    // the markup and the app ships the rules, so a card with a formula has to carry
    // them itself.
    needsKatex: html.includes('class="katex'),
  };
}

/**
 * One folder, folded.
 *
 * The row is a `<summary>`, which is the whole control: a click anywhere on it
 * opens or closes the folder, the browser draws the focus ring and answers the
 * keyboard, and the file's folder structure is still there for a reader whose
 * browser is told not to run scripts.
 *
 * The count follows the name the way the notes column sets it, because the row is
 * read left to right: chevron, folder, name, how much is in it.
 */
function folderSection(group: Group, index: ExportIndex): string {
  const cards = group.strips.map((strip) => stripCard(strip, index)).join("\n");
  const openAttr = index.forPrint ? " open" : "";
  return (
    `<details class="group" id="${group.id}"${openAttr}>` +
    `<summary class="group-head">` +
    `<span class="group-toggle">${CHEVRON_ICON}</span>` +
    `<span class="group-icon">${FOLDER_ICON}</span>` +
    `<h2 class="group-name">${escapeHtml(group.name)}</h2>` +
    `<span class="group-count">${count(group.strips.length, "strip")}</span>` +
    `</summary>` +
    `<div class="group-body">` +
    (cards || `<p class="group-empty">No strips in this folder.</p>`) +
    `</div></details>`
  );
}

/**
 * The contents rail: one entry per group, with the strips beneath it.
 *
 * A long export is read by jumping, so the strip entries carry the page number
 * and the first line of the note — the same label the card's tooltip uses.
 *
 * The rail is the page's map, so it is folded with the page: a folder's strips are
 * only listed under it while the folder is open, and the entry's own chevron is
 * the control that opens it. Each entry carries the id of the folder it stands for
 * (`data-target`) so the script that keeps the two in step has one thing to read.
 */
function contentsList(groups: Group[]): string {
  const items = groups.map((group) => {
    const strips = group.strips
      .map((strip) => {
        const label = noteSummary(strip.remark, 64) || strip.text_excerpt || "No note";
        return (
          `<li class="toc-strip"><a href="#strip-${strip.id}">` +
          `<span class="toc-page">p${strip.page_number}</span>` +
          `<span class="toc-label">${escapeHtml(label)}</span></a></li>`
        );
      })
      .join("");
    return (
      `<li class="toc-group is-closed" data-target="${group.id}">` +
      `<a href="#${group.id}" class="toc-group-link">` +
      `<span class="toc-toggle">${CHEVRON_ICON}</span>` +
      `<span class="toc-name">${escapeHtml(group.name)}</span>` +
      `<span class="toc-count">${group.strips.length}</span></a>` +
      (strips ? `<ul class="toc-strips">${strips}</ul>` : "") +
      `</li>`
    );
  });

  return (
    `<aside class="toc" aria-label="Contents"><div class="toc-inner">` +
    `<p class="toc-head">Contents</p>` +
    `<nav><ul class="toc-list">${items.join("")}</ul></nav>` +
    `</div></aside>`
  );
}

/**
 * Build the whole file.
 *
 * The contents rail only appears when there is something to navigate: with two
 * groups, or a list long enough to scroll, it earns its width; over a
 * three-strip export it would be a column of one-click links to the three
 * things visible anyway.
 */
export function buildNotesHtml(input: NotesHtmlInput): string {
  const { documentName, filePath, folders, unfiled, generatedAt, thumbnails, annotations, forPrint } = input;
  const groups = buildGroups(folders, unfiled);
  const notes = new Map<number, Note>();
  for (const folder of folders) for (const note of folder.notes) notes.set(note.id, note);
  for (const note of unfiled) notes.set(note.id, note);
  const strips = groups.flatMap((group) => group.strips);
  const withNotes = strips.filter((strip) => strip.remark.trim().length > 0).length;
  const showContents = groups.length >= 2 || strips.length >= 8;

  const index: ExportIndex = {
    notes,
    thumbnails,
    // Every strip's pins are read, folded ones included: a `[annotation:<id>]` in an
    // open note may name a pin on a page whose own card the file is not listing.
    annotations: annotationsForExport(annotations, [...notes.values()]),
    forPrint,
  };
  const sections = groups.map((group) => folderSection(group, index)).join("\n");

  // Math is the only reason to fetch anything: KaTeX ships its own HTML but the
  // spacing, sizes and glyphs live in that stylesheet.
  const needsKatex = sections.includes('class="katex');
  const katexLink = needsKatex
    ? `\n  <link rel="stylesheet" href="${KATEX_STYLESHEET}" crossorigin="anonymous" />`
    : "";

  const title = `${documentName} — Notes`;
  // Folders are only worth counting when there are some: a document whose strips
  // are all unfiled would otherwise open with "0 folders" over its head.
  const summary =
    `<span>${count(strips.length, "strip")}</span>` +
    `<span class="dot">·</span><span>${count(withNotes, "note")}</span>` +
    (folders.length > 0 ? `<span class="dot">·</span><span>${count(folders.length, "folder")}</span>` : "");

  // The one action the page starts with: opening every folder at once. It is
  // `hidden` in the file and unhidden by the script, because a button that cannot
  // do anything is worse than no button — with scripts blocked, the rows are still
  // the control, and they work on their own.
  const folderTool = `<button type="button" class="folders-toggle" hidden></button>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="generator" content="PDF Focus Viewer" />
  <title>${escapeHtml(title)}</title>${katexLink}
  <style>
${EXPORT_CSS}
  </style>
</head>
<body>
  <div class="page">
    ${showContents ? contentsList(groups) : ""}
    <main class="notes">
      <header class="doc-head">
        <p class="doc-eyebrow">Notes of this PDF</p>
        <h1 class="doc-title">${escapeHtml(documentName)}</h1>
        <p class="doc-counts">${summary}${groups.length > 0 ? folderTool : ""}</p>
        <p class="doc-path"><span class="doc-path-label">PDF</span><span>${escapeHtml(filePath)}</span></p>
      </header>
${sections ? `      <div class="groups">\n${sections}\n      </div>` : `      <p class="notes-empty">No strips are saved for this document.</p>`}
      <footer class="doc-foot">
        <p>Exported from <strong>PDF Focus Viewer</strong> on ${timeTag(generatedAt)}.</p>
      </footer>
    </main>
  </div>
  <script>
${EXPORT_SCRIPT}
  </script>
</body>
</html>
`;
}

/* ── The stylesheet ───────────────────────────────────────────────────────── */

/**
 * The notes' palette, written once and rooted where it is read.
 *
 * The export is a page, so its colours are the document's: `:root`. A card copied
 * as a picture colours *itself* — it is staged in a shadow root, where `:root`
 * matches nothing, and a sheet that named the document root would leave every
 * `var(--note-ink)` in the card undefined. That is not a subtle difference: the
 * first picture of a card came out in the browser's own greys, on white, with
 * no green note under the page. One template, used twice, is what keeps the two
 * palettes the same.
 */
const notePalette = (root: string) => `    ${root} {
      /* The reading sheet's own chrome: paper, hairlines, and the links in the
         contents rail. It is not the app's dark window — this file is meant to be
         read and printed on white — and it is deliberately the only palette here
         that the app does not own. Everything the app *is* — the note, the sheets
         it lays references on, the pins and their writing — is carried below and
         matches App.css value for value. */
      --ink: #1f2328;
      --ink-soft: #59636e;
      --ink-faint: #818b98;
      --line: #d1d9e0;
      --line-soft: #eaeef2;
      --bg: #ffffff;
      --bg-soft: #f6f8fa;
      --accent: #0969da;
      --side: 264px;
      /* The strip list's card, copied from --notes-card, --notes-card-ink and
         --notes-card-ink-muted in App.css. This file is opened outside the app,
         so it cannot read those variables and has to carry the same colours. */
      --note: #d2e4d7;
      --note-ink: #16241d;
      --note-ink-muted: #3c5a4c;
      /* The annotation pin's ink, copied from --annotation-ink and
         --annotation-ink-muted in App.css for the same reason: the pin's writing
         over its picture is the same blue in the file as in the app. */
      --annotation-ink: #2f6fed;
      --annotation-ink-muted: rgba(47, 111, 237, 0.72);
      /* The washes a note is drawn with, copied from App.css: the sheet a nested
         note or an '[annotation:<id>]' reference is laid on ('--note-ref-surface'
         and '--note-ref-line' there), and the warning a reference that cannot be
         answered is written in. The app is the palette; this file carries its own
         copy only because it opens outside the app. */
      --note-ref-surface: rgba(0, 0, 0, 0.055);
      --note-ref-line: rgba(0, 0, 0, 0.16);
      --note-ref-warning: #9b3b32;
      /* A link, a code span, a fence and a table rule inside a note: ink at a low
         alpha on the card's pale green, never a second colour (the card markdown
         rules in App.css). */
      --note-link-underline: rgba(0, 0, 0, 0.35);
      --note-code: rgba(0, 0, 0, 0.08);
      --note-pre: rgba(0, 0, 0, 0.07);
      --note-quote-rule: rgba(0, 0, 0, 0.24);
      --note-grid: rgba(0, 0, 0, 0.18);
    }`;

/**
 * The reading sheet: light, printable, and self-contained, because a saved note
 * file is read in a browser that knows nothing about this app and often on paper.
 *
 * Its colours are the app's, not a palette of its own: a note is the same pale
 * green with the same dark ink, a nested note and an '[annotation:<id>]' reference
 * are the same faint sheet of the card, and a code span, a quote and a table rule
 * are the card's own inks (see `--note*` below, copied by hand from App.css —
 * this file opens outside the app and cannot read its variables). The document
 * around the notes is the one thing left light: it is paper, not the app's dark
 * chrome, and it is what the file is printed on.
 */
const EXPORT_CSS = `${notePalette(":root")}    * { box-sizing: border-box; }
    html { -webkit-text-size-adjust: 100%; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 16px;
      line-height: 1.65;
    }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .page { display: flex; align-items: flex-start; }

    /* ── Contents ─────────────────────────────────────────────────────── */
    .toc {
      position: sticky;
      top: 0;
      flex: 0 0 var(--side);
      width: var(--side);
      max-height: 100vh;
      overflow-y: auto;
      padding: 26px 14px 40px 22px;
      border-right: 1px solid var(--line-soft);
      background: var(--bg);
      font-size: 13px;
    }
    .toc-head {
      margin: 0 0 10px;
      color: var(--ink-faint);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .toc-list, .toc-strips { margin: 0; padding: 0; list-style: none; }
    .toc-group { margin-bottom: 8px; }
    .toc-group-link {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 3px 6px;
      border-radius: 6px;
      color: var(--ink);
      font-weight: 600;
    }
    .toc-group-link:hover { background: var(--bg-soft); text-decoration: none; }
    /* The rail's own copy of the folder's chevron: right while the folder is
       closed, turned down once it opens. It is the rail's state as much as the
       folder's, so it is drawn from the entry's class rather than the details'. */
    .toc-toggle {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      color: var(--ink-faint);
    }
    .toc-toggle svg {
      width: 12px;
      height: 12px;
      transition: transform 120ms ease;
    }
    .toc-group:not(.is-closed) > .toc-group-link .toc-toggle svg { transform: rotate(90deg); }
    .toc-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .toc-count {
      margin-left: auto;
      color: var(--ink-faint);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }
    .toc-strips { margin: 2px 0 0 6px; }
    /* The rail is the page's map, so a folded folder lists no strips: the entries
       for cards the reader cannot see yet would only be a second index. */
    .toc-group.is-closed > .toc-strips { display: none; }
    .toc-strip a {
      display: flex;
      gap: 6px;
      padding: 2px 6px;
      border-left: 2px solid transparent;
      border-radius: 0 6px 6px 0;
      color: var(--ink-soft);
      line-height: 1.45;
    }
    .toc-strip a:hover { background: var(--bg-soft); color: var(--ink); text-decoration: none; }
    .toc-page {
      flex: 0 0 auto;
      color: var(--ink-faint);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      padding-top: 1px;
    }
    .toc-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .toc-group.is-active > .toc-group-link { background: var(--bg-soft); }
    .toc-strip.is-active > a {
      border-left-color: var(--accent);
      background: rgba(9, 105, 218, 0.07);
      color: var(--ink);
    }

    /* ── The document ─────────────────────────────────────────────────── */
    .notes {
      flex: 1 1 auto;
      min-width: 0;
      max-width: 780px;
      margin: 0 auto;
      padding: 40px 32px 96px;
    }
    .doc-eyebrow {
      margin: 0;
      color: var(--ink-faint);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .doc-title {
      margin: 6px 0 10px;
      font-size: 1.9em;
      font-weight: 700;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .doc-counts {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 7px;
      margin: 0 0 12px;
      color: var(--ink-soft);
      font-size: 13px;
    }
    .dot { color: var(--ink-faint); }
    /* The one action the head offers: open every folder, or close them again.
       Sized like the counts it sits after, because it is about them: it changes
       how much of the list is showing, not what the list is. */
    .folders-toggle {
      margin-left: auto;
      padding: 2px 8px;
      border: 1px solid var(--line);
      border-radius: 999px;
      background: var(--bg);
      color: var(--ink-soft);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .folders-toggle:hover { background: var(--bg-soft); color: var(--ink); }
    .folders-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .doc-path {
      display: flex;
      gap: 8px;
      align-items: baseline;
      margin: 0;
      padding: 9px 12px;
      border: 1px solid var(--line-soft);
      border-radius: 8px;
      background: var(--bg-soft);
      color: var(--ink-soft);
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .doc-path-label {
      flex: 0 0 auto;
      color: var(--ink-faint);
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding-top: 1px;
    }

    /* ── Folders ──────────────────────────────────────────────────────── */
    /* A folder is a row that opens, never a page of cards under a title: the
       list starts closed, and the row's hairline is the seam between one folder
       and the next. That is the shape the notes column has, and it is what makes
       an export of forty folders worth opening rather than an ordeal. */
    .groups { margin-top: 30px; border-top: 1px solid var(--line-soft); }
    .group {
      border-bottom: 1px solid var(--line-soft);
      scroll-margin-top: 16px;
    }
    /* The native triangle would sit beside the chevron and repeat it. */
    .group-head::-webkit-details-marker { display: none; }
    .group-head::marker { content: ""; }
    .group-head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
      padding: 13px 6px;
      list-style: none;
      cursor: pointer;
      border-radius: 8px;
      -webkit-tap-highlight-color: transparent;
    }
    /* The whole row is the control, so the whole row answers the pointer. */
    .group-head:hover { background: var(--bg-soft); }
    .group-head:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .group-toggle, .group-icon {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      color: var(--ink-faint);
    }
    .group-toggle svg { transition: transform 120ms ease; }
    /* Closed points right, open points down: one glyph, turned. No state removes
       it, so the row does not jump sideways when a folder opens. */
    .group[open] > .group-head .group-toggle svg { transform: rotate(90deg); }
    .group-name {
      flex: 0 1 auto;
      min-width: 0;
      margin: 0;
      overflow: hidden;
      color: var(--ink);
      font-size: 15px;
      font-weight: 600;
      line-height: 1.35;
      letter-spacing: 0;
      text-align: left;
      text-overflow: ellipsis;
      text-transform: none;
      white-space: nowrap;
    }
    .group-count {
      flex: 0 0 auto;
      color: var(--ink-faint);
      font-size: 12px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }
    .group-body { padding: 4px 0 20px; }
    .group-empty {
      margin: 0 0 8px;
      color: var(--ink-faint);
      font-size: 13px;
      font-style: italic;
    }

    /* One strip: the picture, then the note that is about it.
       The card's own edge is the stronger line (--line): on white paper at print
       size a --line-soft hairline all but disappears, and the card reads as one
       merged block with the note under the one above it. */
    .strip {
      scroll-margin-top: 16px;
      margin: 0 0 22px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--bg);
      overflow: hidden;
      break-inside: avoid;
    }
    /* The picture is the card's face and runs to its edges, the way the strip
       list's preview does. A padded mat, or a border of the picture's own, read
       as a frame around the page. The card's radius clips the top corners.
       Its container is for the pins' writings over it: they are placed against this
       box, and their type is a share of its width. */
    .strip-picture {
      position: relative;
      container-type: inline-size;
      margin: 0;
      padding: 0;
      border-bottom: 1px solid var(--line-soft);
    }
    /* The band is the page itself: it runs to the card's edges and has no frame
       of its own. The selector outranks '.markdown-body img', because a nested
       note's band sits inside the parent note's markdown body — without that, the
       markdown picture's radius and shadow would draw a framed snapshot inside the
       nested card while a normal card shows the same band edge to edge. */
    .strip-picture > img,
    .markdown-body .strip-picture > img {
      display: block;
      width: 100%;
      max-width: none;
      height: auto;
      border-radius: 0;
      box-shadow: none;
      background: #fff;
    }
    /* A pin's writing, over the page it stands on — and never cut off by it.
       The cards are laid out in one grid cell, so each sits at its own point in the
       picture without pushing the others, and the layer is pulled up over the image by
       the band's own height (--strip-band, a share of the picture's width) while
       keeping that height as its floor. So the figure is as tall as the band or as the
       writing, whichever is deeper: a writing that runs past the bottom of the band
       grows white paper under the picture instead of disappearing into the crop.
       It takes no pointer: the picture underneath is the one control here. The ink is
       the pin's own: the writing is the mark's words, exactly as the page paints them. */
    .strip-writings {
      display: grid;
      position: relative;
      margin-top: calc(-1 * var(--strip-band, 0px));
      min-height: var(--strip-band, 0px);
      /* A last line that ends exactly on the card's edge reads as if it were cut
         after all; the padding is the air under the deepest writing. */
      padding-bottom: 6px;
      pointer-events: none;
      color: var(--annotation-ink);
    }
    /* One card, at the annotation's own corner and width, in the annotation's own
       type — the scale is the page's, passed inline. */
    .strip-writing {
      grid-area: 1 / 1;
      align-self: start;
      justify-self: start;
      text-align: left;
      overflow-wrap: anywhere;
      /* The size it has on paper in a reading column, for an engine without
         container units: 9 pt of a 612 pt page across ~716 px of column. */
      font-size: 10.5px;
      line-height: 13.5px;
    }
    @supports (font-size: 1cqw) {
      .strip-writing {
        font-size: var(--writing-font);
        line-height: var(--writing-line);
      }
    }
    /* The writing is the page's words, in the proportions the app's own preview gives
       it: a card-sized markdown scale, and math at the writing's size. */
    .strip-writing.markdown-body :is(p, ul, ol, dl, blockquote, table, pre) { margin: 0.45em 0; }
    .strip-writing.markdown-body .katex { font-size: 1em; }
    .strip-writing.markdown-body .katex-display { margin: 0.4em 0; }
    /* The first line of the writing is the row the pin is level with: the card's top
       is where that line's box starts (annotationPageBoxes), so nothing may be added
       above it. The rhythm rules above are two classes and an element, which beat the
       plain .markdown-body > :first-child reset further down the sheet — a p opening
       the writing kept its 0.45em and dropped the words below the pin, leaving the
       mark floating above its own text in the exported page. Naming the writing here
       outranks them (three classes), and standing last wins the tie with the display
       math's own margin; headings and lists are covered too, which the app's preview
       resets the same way (notes-shot-annotation .notes-card-markdown > :first-child).
       The last child is reset for the same round-trip: it is the writing's own depth
       that decides how far the figure grows under the picture. */
    .strip-writing.markdown-body > :first-child { margin-top: 0; }
    .strip-writing.markdown-body > :last-child { margin-bottom: 0; }
    /* A writing's one quieter ink — a quote's, an 'h6''s — is the pin's blue taken
       back, not the card's muted green: the words are the mark. The washes under
       it stay the card's own, because they are ink on white paper either way. */
    .strip-writing.markdown-body { --markdown-muted: var(--annotation-ink-muted); }
    /* The picture stays page-white. Everything under it is the note, and it sits
       on the same paper-green the strip list paints its cards with. The green
       runs to the card's edges: a chip inside the white padding would read as a
       highlight, not as the note's own surface. */
    .strip-text {
      padding: 11px 14px 13px;
      background: var(--note);
      color: var(--note-ink);
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .strip-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin: 0 0 8px;
      color: var(--note-ink-muted);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .strip-page { font-weight: 600; color: var(--note-ink); }
    .strip-flag { font-style: italic; }
    .note.is-empty {
      margin: 0;
      color: var(--note-ink-muted);
      font-size: 13px;
      font-style: italic;
    }
    .note-fallback { white-space: pre-wrap; }
    /* A note drawn inside another. It is open even when its own card in the list
       is folded, and it takes the whole width of the note that points at it:
       the width it was dragged to in the app does not travel with the file. */
    .nested-note {
      width: 100%;
      margin: 0.75em 0;
      border: 1px solid var(--note-ref-line);
      border-radius: 6px;
      overflow: hidden;
      background: var(--note-ref-surface);
    }
    /* The sheet is darker than the card, so the band's seam is the sheet's line
       rather than a second, greener hairline. */
    .nested-note .strip-picture { border-bottom: 1px solid var(--note-ref-line); }
    .nested-note-body { padding: 8px 10px 0; }
    /* A nested note's links carry the sheet's hairline rather than the card's
       heavier one, the way the app draws them ('.note-ref-markdown a'). */
    .nested-note-body a { text-decoration-color: var(--note-ref-line); }
    .nested-note > .note.is-empty { margin: 8px 10px; }
    /* The card's own captions, at the card's spacing. A nested note is drawn inside
       the parent note's markdown body, so '.markdown-body p' would otherwise take
       the nested meta and the missing-note line to a note paragraph's rhythm. */
    .nested-meta,
    .markdown-body .nested-meta {
      margin: 0.35em 0 0;
      padding: 0 10px 8px;
      color: var(--note-ink-muted);
      font-size: 12px;
    }
    .nested-missing,
    .markdown-body .nested-missing {
      margin: 0.4em 0;
      color: var(--note-ink-muted);
      font-size: 13px;
    }

    /* ── A pin a note points at ───────────────────────────────────────── */
    /* An '[annotation:<id>]' reference is answered where the reader wrote it, in
       the two shapes the notes column draws: a pill riding a sentence, a small card
       when the reference has a line to itself. The card is a nested note's sibling
       — the same edge, the same calm surface — but it carries the pin's own writing
       rather than a strip's picture, because that is what the reference is about. */
    .ann-ref-chip,
    .ann-ref-line.is-inline {
      display: inline-block;
      max-width: 100%;
      margin: 0 2px;
      padding: 1px 9px 1px 7px;
      overflow: hidden;
      border: 1px solid var(--note-ref-line);
      border-radius: 999px;
      background: var(--note-ref-surface);
      font-size: 0.86em;
      line-height: 1.55;
      text-align: left;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* The pieces are words in the pill, so they are spaced like words rather than
       laid out by a flex gap. */
    .ann-ref-chip > * + * { margin-left: 5px; }
    .ann-ref-icon { color: var(--annotation-ink); }
    /* An icon is not a letter: it hangs a little below the baseline to sit centred
       on the lowercase letters beside it. */
    .ann-ref-chip .ann-ref-icon { vertical-align: -0.1em; }
    .ann-ref-label {
      color: var(--annotation-ink);
      font-weight: 600;
    }
    .ann-ref-page,
    .ann-ref-meta {
      color: var(--note-ink-muted);
      font-variant-numeric: tabular-nums;
    }
    /* The card: the name and the page first, then the writing the pin holds — what
       a reader following a reference from prose wants to read before the page moves. */
    .ann-ref {
      margin: 0.6em 0;
      padding: 8px 11px 9px;
      overflow: hidden;
      border: 1px solid var(--note-ref-line);
      border-radius: 8px;
      background: var(--note-ref-surface);
      font-size: 0.94em;
      text-align: left;
      overflow-wrap: break-word;
    }
    .ann-ref-head {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 0.8em;
    }
    .ann-ref-head .ann-ref-icon {
      flex: 0 0 auto;
      width: 13px;
      height: 13px;
    }
    .ann-ref-head .ann-ref-meta {
      margin-left: auto;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* The writing is markdown — a sentence, a formula, a list, a picture — so it
       keeps the markdown scale, at the card's size. */
    .ann-ref-body {
      margin-top: 5px;
      font-size: 0.95em;
      line-height: 1.55;
    }
    .ann-ref-body :is(p, ul, ol, blockquote, pre, table) { margin: 0.35em 0; }
    .ann-ref-body .katex { font-size: 1em; }
    .ann-ref-body .katex-display { margin: 0.35em 0; overflow-x: auto; overflow-y: hidden; padding: 0.15em 0; }
    /* A reference the file cannot answer keeps the shape of the one that can: the
       same pill, dashed, so it reads as the same thing with less to say rather
       than as a break in the note. */
    .ann-ref-line { color: var(--note-ref-warning); }
    .ann-ref-line.is-inline { border-style: dashed; }
    .ann-ref-line.is-block {
      margin: 0.5em 0;
      padding: 6px 10px;
      border: 1px dashed var(--note-ref-line);
      border-radius: 7px;
      font-size: 0.92em;
    }

    /* ── Markdown ─────────────────────────────────────────────────────── */
    .markdown-body > :first-child { margin-top: 0; }
    .markdown-body > :last-child { margin-bottom: 0; }
    .markdown-body h1, .markdown-body h2, .markdown-body h3,
    .markdown-body h4, .markdown-body h5, .markdown-body h6 {
      margin: 1.1em 0 0.5em;
      line-height: 1.35;
      font-weight: 600;
    }
    .markdown-body h1 { font-size: 1.3em; }
    .markdown-body h2 { font-size: 1.15em; }
    .markdown-body h3 { font-size: 1.05em; }
    .markdown-body h4, .markdown-body h5, .markdown-body h6 { font-size: 1em; }
    /* The one quieter ink a note has — an 'h6', a quote — is the card's own muted
       green. A pin's writing over the page re-inks that one variable blue instead
       ('--markdown-muted', set by '.strip-writing' below): there it is the mark's
       words, not a note's. */
    .markdown-body h6 { color: var(--markdown-muted, var(--note-ink-muted)); }
    /* A link in a note is ink with a line under it, the way the app draws one on a
       card: the file's own accent belongs to its chrome, not to the note. */
    .markdown-body a {
      color: inherit;
      text-decoration: underline;
      text-decoration-color: var(--note-link-underline);
    }
    .markdown-body p { margin: 0.55em 0; }
    .markdown-body ul, .markdown-body ol { margin: 0.55em 0; padding-left: 1.6em; }
    .markdown-body li { margin: 0.18em 0; }
    .markdown-body li > p { margin: 0.18em 0; }
    .markdown-body ul.contains-task-list { padding-left: 1.4em; list-style: none; }
    .markdown-body li.task-list-item { list-style: none; }
    .markdown-body input[type="checkbox"] {
      width: 14px;
      height: 14px;
      margin: 0 0.45em 0 -1.15em;
      vertical-align: -0.12em;
    }
    .markdown-body blockquote {
      margin: 0.6em 0;
      padding: 0.1em 0 0.1em 1em;
      border-left: 3px solid var(--note-quote-rule);
      color: var(--markdown-muted, var(--note-ink-muted));
    }
    .markdown-body hr { height: 1px; margin: 1.3em 0; border: 0; background: var(--note-ref-line); }
    .markdown-body img {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
      box-shadow: 0 0 0 1px rgba(22, 36, 29, 0.14), 0 1px 2px rgba(22, 36, 29, 0.12), 0 8px 16px -6px rgba(22, 36, 29, 0.28);
    }
    .markdown-body code {
      padding: 0.15em 0.35em;
      border-radius: 4px;
      background: var(--note-code);
      font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
      font-size: 0.88em;
      overflow-wrap: anywhere;
    }
    .markdown-body pre {
      margin: 0.7em 0;
      padding: 13px 14px;
      overflow-x: auto;
      border-radius: 6px;
      background: var(--note-pre);
      line-height: 1.5;
    }
    .markdown-body pre code {
      padding: 0;
      border: 0;
      background: transparent;
      font-size: 0.86em;
      overflow-wrap: normal;
    }
    .markdown-body table {
      width: 100%;
      margin: 0.7em 0;
      border-collapse: collapse;
      font-size: 0.94em;
    }
    .markdown-body th, .markdown-body td {
      padding: 6px 10px;
      border: 1px solid var(--note-grid);
      text-align: left;
    }
    .markdown-body th { font-weight: 600; }
    .markdown-body details { margin: 0.6em 0; }
    .markdown-body summary { cursor: pointer; }

    /* Code blocks get a copy button; the wrapper is what positions it. The extra
       right padding keeps a long line from running underneath the button. */
    .code-block { position: relative; }
    .code-block > pre { padding-right: 58px; }
    .code-copy {
      position: absolute;
      top: 7px;
      right: 7px;
      padding: 3px 7px;
      border: 1px solid var(--line);
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.94);
      color: var(--ink-soft);
      font: 500 11px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      cursor: pointer;
    }
    .code-copy:hover { background: #fff; color: var(--ink); }

    /* highlight.js, light theme */
    .markdown-body .hljs { color: #24292f; background: transparent; }
    .markdown-body .hljs-comment, .markdown-body .hljs-quote { color: #6e7781; font-style: italic; }
    .markdown-body .hljs-keyword, .markdown-body .hljs-selector-tag,
    .markdown-body .hljs-literal, .markdown-body .hljs-doctag,
    .markdown-body .hljs-meta .hljs-keyword { color: #cf222e; }
    .markdown-body .hljs-string, .markdown-body .hljs-regexp, .markdown-body .hljs-addition,
    .markdown-body .hljs-attribute, .markdown-body .hljs-meta .hljs-string { color: #0a3069; }
    .markdown-body .hljs-number, .markdown-body .hljs-symbol,
    .markdown-body .hljs-bullet, .markdown-body .hljs-link { color: #0550ae; }
    .markdown-body .hljs-title, .markdown-body .hljs-section, .markdown-body .hljs-name,
    .markdown-body .hljs-selector-id, .markdown-body .hljs-selector-class,
    .markdown-body .hljs-title.function_ { color: #8250df; }
    .markdown-body .hljs-built_in, .markdown-body .hljs-type,
    .markdown-body .hljs-class .hljs-title { color: #953800; }
    .markdown-body .hljs-attr, .markdown-body .hljs-variable,
    .markdown-body .hljs-template-variable, .markdown-body .hljs-property { color: #0550ae; }
    .markdown-body .hljs-tag { color: #116329; }
    .markdown-body .hljs-deletion { color: #82071e; background: #ffebe9; }
    .markdown-body .hljs-emphasis { font-style: italic; }
    .markdown-body .hljs-strong { font-weight: 600; }

    /* A picture that opens in a window of its own says so with the cursor; the
       keyboard reaches it too, so the focus ring has to be visible. */
    img.zoomable { cursor: zoom-in; }
    img.zoomable:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

    /* KaTeX, when the note has math */
    .markdown-body .katex { font-size: 1.05em; }
    .markdown-body .katex-display { margin: 0.8em 0; overflow-x: auto; overflow-y: hidden; padding: 0.15em 0; }

    /* ── The end of the document ──────────────────────────────────────── */
    .notes-empty { margin: 40px 0; color: var(--ink-faint); }
    .doc-foot {
      margin-top: 48px;
      padding-top: 14px;
      border-top: 1px solid var(--line-soft);
      color: var(--ink-faint);
      font-size: 12px;
    }
    .doc-foot p { margin: 0; }

    /* A sidebar is not a page of notes, and a folded folder is not a page either:
       paper has no clicks, so the script opens every folder before the print and
       closes it again after. The two rules below are the fallback for a browser
       that never fires the printing events — newer engines hide folded content in
       the details-content pseudo-element, older ones in a shadow slot, and neither
       is reachable from one declaration, so both are named. */
    @media print {
      * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      .toc, .code-copy, .folders-toggle, .group-toggle { display: none !important; }
      .group:not([open]) > .group-body { display: block !important; }
      details.group::details-content { content-visibility: visible !important; }
      .page { display: block; }
      .notes { max-width: none; padding: 0; }
      body { font-size: 11pt; line-height: 1.55; }
      .strip { break-inside: avoid; box-shadow: none; }
      /* A folder's name stays with the first strip under it. */
      .group-head { break-after: avoid; padding: 6px 0; }
      .group-body { padding: 0 0 12px; }
      .group { border-bottom: 0; }
      .groups { border-top: 0; margin-top: 22px; }
      a { color: inherit; text-decoration: none; }
      .markdown-body pre { white-space: pre-wrap; }
      @page { margin: 16mm 14mm; }
    }

    /* On a phone the contents rail would eat the page: it becomes a top block. */
    @media (max-width: 820px) {
      .page { display: block; }
      .toc {
        position: static;
        width: auto;
        max-height: none;
        border-right: 0;
        border-bottom: 1px solid var(--line-soft);
        padding: 20px 18px 12px;
      }
      .notes { padding: 24px 18px 64px; }
    }`;

/* ── The card a note is copied as ─────────────────────────────────────────── */

/**
 * The little the card needs beyond the export's own sheet.
 *
 * The export's CSS is written for a page: it colours `:root`, sizes `body` and
 * gives the reading column its margins. A picture of one card has none of those —
 * it is a `<div class="shot">` on white — so this says what the page would have
 * said around it, and nothing about the card itself. The card is the file's
 * `.strip`, unchanged, which is the point of copying it from here.
 *
 * The white appears twice: under the card, and behind a note's own paragraphs.
 * A pasted picture of a page is read on whatever the reader's document is, and
 * the card has to be a card on it rather than a green shape that stops where the
 * note does.
 */
const NOTE_CARD_CSS = `${notePalette(".shot")}
    .shot {
      box-sizing: border-box;
      width: 100%;
      padding: ${NOTE_CARD_PADDING}px;
      background: #ffffff;
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 16px;
      line-height: 1.65;
    }
    /* Where the card came from. The card's own meta line stays the app's ("Page 8 ·
       Saved Thursday"), so this is the file it was written in and no more. */
    .shot-caption {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 6px;
      margin: 0 0 9px;
      color: var(--ink-soft);
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .shot-page { color: var(--ink-faint); font-variant-numeric: tabular-nums; }
    /* The one card in the picture, and no page margins of its own. */
    .shot .strip { margin: 0; }`;

/* ── The script ───────────────────────────────────────────────────────────── */

/**
 * What the reading copy does that a static page cannot: a copy button on every
 * code block, a strip picture that opens in a window of its own, folders that
 * stay in step with the contents rail, links that open the folder they point
 * into, one button that opens them all, printing that never loses a folded card,
 * and a rail that follows the reader.
 *
 * Kept as plain ES5-ish script so the file opens anywhere, with no build step and
 * no network. None of it is required to read the export: the folders are
 * `<details>`, so they open on their own with this switched off.
 */
const EXPORT_SCRIPT = `  (function () {
    // Copy buttons on fenced blocks, wrapped so the button can be positioned.
    function copyText(text, button) {
      function done() {
        var previous = button.textContent;
        button.textContent = 'Copied';
        setTimeout(function () { button.textContent = previous; }, 1200);
      }
      function fallback() {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        try { document.execCommand('copy'); done(); } catch (error) { /* nothing to do */ }
        document.body.removeChild(area);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    }

    Array.prototype.forEach.call(document.querySelectorAll('.markdown-body pre'), function (pre) {
      if (pre.parentElement && pre.parentElement.className === 'code-block') return;
      var wrap = document.createElement('div');
      wrap.className = 'code-block';
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'code-copy';
      button.textContent = 'Copy';
      button.addEventListener('click', function () {
        copyText((pre.textContent || '').replace(/\\n$/, ''), button);
      });
      wrap.appendChild(button);
    });

    // A strip's snapshot is worth opening on its own: it is a slice of the page,
    // and at reading width its small type is a guess. The pictures are data URLs,
    // which browsers refuse to navigate to in a new tab ("not allowed to navigate
    // top frame to data:"), so a click builds the window and puts the picture in
    // it rather than following a link. Pictures that live on the web get a real
    // link, because those open the way a reader expects.
    //
    // What opens is the picture's whole figure when it has one — the page band
    // *and* the pins' writings printed under it. The band alone left the writing
    // behind, which is the reader's own text and the part worth reading. The page's
    // stylesheets travel with it, because the writing is markdown (and math), and
    // every rule that makes it readable lives in them.
    function copyStyles() {
      var head = '';
      var nodes = document.querySelectorAll('style,link[rel~="stylesheet"]');
      Array.prototype.forEach.call(nodes, function (node) {
        if (node.tagName === 'LINK') {
          if (node.href) head += '<link rel="stylesheet" href="' + node.href + '" crossorigin="anonymous">';
          return;
        }
        head += '<style>' + node.textContent + '</style>';
      });
      return head;
    }

    function openPicture(img) {
      var win = window.open('', '_blank');
      if (!win) return;
      var caption = img.getAttribute('alt') || 'Saved strip';
      var doc = win.document;
      doc.open();
      doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title></title>' +
        copyStyles() +
        '<style>' +
        'html,body{margin:0;background:#17191d}' +
        'body{display:flex;align-items:flex-start;justify-content:center;padding:24px;box-sizing:border-box}' +
        '.picture{width:min(96vw,1500px);background:#fff;border-radius:6px;overflow:hidden;' +
        'box-shadow:0 18px 50px rgba(0,0,0,0.45)}' +
        // A picture that is not a strip has no page to fill the window: it keeps its own
        // size and only the shadow says it is the subject.
        '.picture.is-plain{width:auto;max-width:96vw}' +
        '.picture .strip-picture{border-bottom:0}' +
        '</style></head><body></body></html>');
      doc.close();
      doc.title = caption;
      var figure = img.parentElement;
      var isStrip = Boolean(figure && figure.classList.contains('strip-picture'));
      var face = isStrip && figure ? figure.cloneNode(true) : img.cloneNode(false);
      // The clone is the window's subject, not another control: its pictures load
      // at once, and none of them keeps the "open me" role of the one that was
      // clicked — a button that cannot do anything is worse than no button.
      if (face.tagName === 'IMG') face.alt = caption;
      var pictures = face.tagName === 'IMG' ? [face] : face.querySelectorAll('img');
      Array.prototype.forEach.call(pictures, function (picture) {
        picture.removeAttribute('loading');
        picture.removeAttribute('tabindex');
        picture.removeAttribute('role');
        picture.removeAttribute('title');
        picture.className = (picture.className || '').split(' ').filter(function (name) {
          return name && name !== 'zoomable';
        }).join(' ');
      });
      var box = doc.createElement('div');
      box.className = isStrip ? 'picture' : 'picture is-plain';
      box.appendChild(face);
      doc.body.appendChild(box);
    }

    Array.prototype.forEach.call(document.querySelectorAll('img'), function (img) {
      // An image a note already wrapped in a link keeps that link's destination.
      if (img.parentElement && img.parentElement.tagName === 'A') return;
      var src = img.getAttribute('src') || '';
      if (/^https?:/i.test(src)) {
        var link = document.createElement('a');
        link.href = src;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        img.parentNode.insertBefore(link, img);
        link.appendChild(img);
        return;
      }
      if (!/^data:image\\//i.test(src)) return;
      img.className = (img.className ? img.className + ' ' : '') + 'zoomable';
      img.setAttribute('role', 'button');
      img.setAttribute('tabindex', '0');
      img.title = 'Open this picture in a new window';
      img.addEventListener('click', function () { openPicture(img); });
      img.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openPicture(img);
        }
      });
    });

    // ── Folders ───────────────────────────────────────────────────────────
    // Each folder is a <details> and its row a <summary>, so the opening and
    // closing is the browser's: a click, a tap, Enter or Space, with this script
    // or without it. What the script owes the page is everything that has to agree
    // with that state — the contents rail, a link that points inside a folded
    // folder, the button that folds them all, and paper, which cannot click.
    var folders = Array.prototype.slice.call(document.querySelectorAll('details.group'));
    var toc = document.querySelector('.toc');
    var toggleAll = document.querySelector('.folders-toggle');

    function railEntry(folder) {
      if (!toc) return null;
      return toc.querySelector('.toc-group[data-target="' + folder.id + '"]');
    }

    function syncRail(folder) {
      var entry = railEntry(folder);
      if (entry) entry.classList.toggle('is-closed', !folder.open);
    }

    function setOpen(folder, open) {
      folder.open = open;
      syncRail(folder);
    }

    function anyClosed() {
      return folders.some(function (folder) { return !folder.open; });
    }

    function labelToggleAll() {
      if (!toggleAll || toggleAll.hidden) return;
      toggleAll.textContent = anyClosed() ? 'Expand all' : 'Collapse all';
    }

    folders.forEach(function (folder) {
      syncRail(folder);
      // The row is the browser's control; this event is how the rest of the page
      // hears about it, whoever caused it.
      folder.addEventListener('toggle', function () {
        syncRail(folder);
        labelToggleAll();
        scheduleSpy();
      });
    });

    if (toggleAll) {
      if (folders.length > 1) {
        toggleAll.hidden = false;
        labelToggleAll();
        // Open the rest while any folder is still folded, close them all once every
        // one is open — the same rule the notes column's button follows.
        toggleAll.addEventListener('click', function () {
          var open = anyClosed();
          folders.forEach(function (folder) { setOpen(folder, open); });
          labelToggleAll();
          scheduleSpy();
        });
      } else {
        // One folder is its own row; "all" would only restate it.
        if (toggleAll.parentElement) toggleAll.parentElement.removeChild(toggleAll);
      }
    }

    // Paper has no clicks, so a printed export is the whole document: every folder
    // opens for the print and folds back exactly as it was afterwards.
    var foldedForPrint = [];
    window.addEventListener('beforeprint', function () {
      foldedForPrint = folders.filter(function (folder) { return !folder.open; });
      foldedForPrint.forEach(function (folder) { setOpen(folder, true); });
      labelToggleAll();
    });
    window.addEventListener('afterprint', function () {
      foldedForPrint.forEach(function (folder) { setOpen(folder, false); });
      foldedForPrint = [];
      labelToggleAll();
      scheduleSpy();
    });

    // A link into a folded folder has to open it first: the browser would scroll to
    // an element it is not drawing, and land the reader on the folder's row with
    // the card they asked for still hidden.
    function folderAround(node) {
      while (node && node !== document.body) {
        if (node.tagName === 'DETAILS' && node.classList.contains('group')) return node;
        node = node.parentElement;
      }
      return null;
    }

    function targetOf(hash) {
      if (!hash || hash.length < 2) return null;
      try { return document.querySelector(hash); } catch (error) { return null; }
    }

    function jumpTo(target) {
      target.scrollIntoView({ block: 'start' });
      // The pictures above the target claim their box as they decode, so the card
      // moves while the jump is in flight. One frame later the page has its final
      // height: align against that rather than against the folded one.
      window.requestAnimationFrame(function () { target.scrollIntoView({ block: 'start' }); });
    }

    function reveal(hash, fromHistory) {
      var target = targetOf(hash);
      if (!target) return;
      var folder = folderAround(target);
      if (!folder && target.tagName === 'DETAILS' && target.classList.contains('group')) folder = target;
      if (folder) {
        setOpen(folder, true);
        labelToggleAll();
      }
      if (!fromHistory) {
        // A file:// page may refuse a history write; the jump still happens.
        try { history.pushState(null, '', hash); } catch (error) { /* the old hash stays in the address bar */ }
      }
      jumpTo(target);
      scheduleSpy();
    }

    document.addEventListener('click', function (event) {
      var origin = event.target;
      if (!origin || !origin.closest) return;
      var link = origin.closest('a[href^="#"]');
      if (!link) return;

      var hash = link.getAttribute('href');
      var target = targetOf(hash);
      if (!target) return;

      // The rail's folder row is a switch, like the folder's own row: the first
      // click opens the folder, the next one closes it, and the rail follows.
      var entry = link.closest('.toc-group');
      if (entry && link.classList.contains('toc-group-link')) {
        event.preventDefault();
        var folder = targetOf('#' + entry.getAttribute('data-target'));
        if (!folder) return;
        setOpen(folder, !folder.open);
        labelToggleAll();
        if (!folder.open) return;
        try { history.pushState(null, '', '#' + folder.id); } catch (error) { /* as above */ }
        jumpTo(folder);
        scheduleSpy();
        return;
      }

      // Anything else pointing inside a folded folder — a strip in the rail, an
      // anchor a note links to — opens the folder and then jumps.
      var around = folderAround(target);
      if (around && !around.open) {
        event.preventDefault();
        reveal(hash, false);
      }
    });

    window.addEventListener('hashchange', function () { reveal(window.location.hash, true); });

    // A file opened at a link inside it (notes.html#strip-12, or a bookmark) opens
    // the folder before the reader sees anything.
    if (window.location.hash) reveal(window.location.hash, true);

    // ── The contents rail ─────────────────────────────────────────────────
    // The rail follows the reader: the folder above the reading line and the strip
    // above it carry the active mark. Folded cards have no box on the page, so they
    // are no candidates — the mark would otherwise sit on a card nobody is drawing.
    if (!toc) return;
    var strips = Array.prototype.slice.call(document.querySelectorAll('.strip'));
    var LEAD = 120;
    var pendingSpy = false;

    function clear(list, selector) {
      Array.prototype.forEach.call(list, function (item) {
        var target = item.querySelector(selector);
        if (target) target.parentElement.classList.remove('is-active');
      });
    }

    function activeIn(list) {
      var found = null;
      Array.prototype.forEach.call(list, function (item) {
        var box = item.getBoundingClientRect();
        if (box.height === 0) return;
        if (box.top - LEAD <= 0) found = item;
      });
      return found;
    }

    function updateSpy() {
      pendingSpy = false;
      clear(toc.querySelectorAll('.toc-group'), '.toc-group-link');
      clear(toc.querySelectorAll('.toc-strip'), 'a');

      var group = activeIn(folders);
      if (group) {
        var groupLink = toc.querySelector('.toc-group-link[href="#' + group.id + '"]');
        if (groupLink) groupLink.parentElement.classList.add('is-active');
      }

      var strip = activeIn(strips);
      if (strip) {
        var stripLink = toc.querySelector('.toc-strip a[href="#' + strip.id + '"]');
        if (stripLink) stripLink.parentElement.classList.add('is-active');
      }
    }

    function scheduleSpy() {
      if (!toc || pendingSpy) return;
      pendingSpy = true;
      window.requestAnimationFrame(updateSpy);
    }

    window.addEventListener('scroll', scheduleSpy, { passive: true });
    window.addEventListener('resize', scheduleSpy);
    updateSpy();
  })();`;
