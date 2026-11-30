/**
 * The pin writing a note can be found by.
 *
 * A note can point at a piece of text pinned to a page with `[annotation:<id>]`,
 * and the card draws that writing where the reference stands — a chip in the line,
 * or a small card of the pin's markdown when the reference has a line to itself.
 * The filter searched the remark and the highlighted passage only, so the words of
 * the pin the note is *about* were words the field could not find.
 *
 * This module builds the map those lookups read, and nothing here is React or the
 * DOM, so the rules can be read and tested on their own.
 *
 * The rule is the reference and only the reference. A pin painted on the note's
 * page is **not** part of the note: the page holds a dozen notes and one margin
 * pin, and if every note on that page were credited with the pin's writing, typing
 * one word from the margin would return the whole page. A note is about the pins it
 * names.
 *
 * The map is one pin by its id, and a reference is cross-document by design — it
 * may have been copied into a note about another PDF — so it holds pins from
 * wherever a note points, not just the document the list is reading.
 *
 * It is built from the document's annotation list, and the pins the notes
 * themselves carry (`Note.annotations`, the document's pins on that strip's page)
 * are folded in as a second, free source. They are only a cache here — a note that
 * names a pin on its own page is answered without a request, and before the list
 * query has settled — never a reason for a note to match.
 */
import { parseStripAnnotations } from "./annotation";
import { annotationReferenceIds } from "./annotationReference";
import type { Annotation, Note } from "./types/dto";

/**
 * A pin's writing, by the id a `[annotation:<id>]` reference names.
 *
 * A pin with empty writing still belongs in the map: "this pin is known" is what
 * keeps the filter from asking for it again, even though it has no word to find.
 */
export type AnnotationTexts = ReadonlyMap<number, string>;

/** The columns either source of the map is built from. */
type PinRow = Pick<Annotation, "id" | "page_number" | "text">;

/**
 * The writings a document's pins are known by, plus the ones its notes carry.
 *
 * The rows are read first, so where both sources hold the same pin the row — the
 * list's own query, the one it can see refreshed — is the one that wins. A note's
 * own `annotations` are the same rows for that strip's page, which is why folding
 * them in is a fallback rather than a second source of truth.
 */
export function buildAnnotationTexts(
  rows: readonly PinRow[],
  notes: readonly Note[] = [],
): AnnotationTexts {
  const texts = new Map<number, string>();
  const add = (id: number, text: string) => {
    if (!texts.has(id)) texts.set(id, text);
  };

  for (const row of rows) add(row.id, row.text);
  for (const note of notes) {
    for (const pin of parseStripAnnotations(note.annotations)) add(pin.id, pin.text);
  }
  return texts;
}

/**
 * The document's map with the pins read from other documents folded in.
 *
 * A reference is cross-document by design, so the document's list cannot answer
 * every id a note names; the rows read one at a time join the same map. Where both
 * hold an id, the document's own row wins — the same rule `buildAnnotationTexts`
 * follows.
 *
 * Nothing to add returns the map itself: nothing changed, so nothing should look
 * like it did.
 */
export function mergeAnnotationTexts(
  texts: AnnotationTexts,
  extra: ReadonlyMap<number, string>,
): AnnotationTexts {
  if (extra.size === 0) return texts;
  return new Map([...extra.entries(), ...texts.entries()]);
}

/**
 * The writings a card shows besides the note itself.
 *
 * Only the pins the remark names: the card draws each of them where its reference
 * stands. A pin on the note's page that the note never mentions is not this note's
 * text, and a note on the same page is not answerable for it. Repeats are dropped —
 * a note may point at one pin twice — and an id the map does not hold yet (a pin
 * from another document, still on its way) adds nothing rather than a placeholder.
 */
export function noteAnnotationTexts(strip: Note, texts: AnnotationTexts): readonly string[] {
  const found = new Set<string>();
  for (const id of annotationReferenceIds(strip.remark)) {
    const text = texts.get(id);
    if (text) found.add(text);
  }
  return [...found];
}

/**
 * Every pin id these notes name, in the order they name them, without repeats.
 *
 * This is the shape a map has to hold to answer the filter: the ids the notes point
 * at, not every pin of the document. Ids are deduplicated across notes, so a pin two
 * notes both quote is one row to read.
 */
export function referencedAnnotationIds(notes: readonly Note[]): readonly number[] {
  const ids: number[] = [];
  for (const note of notes) {
    for (const id of annotationReferenceIds(note.remark)) {
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}
