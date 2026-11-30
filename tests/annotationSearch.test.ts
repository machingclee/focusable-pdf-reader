/**
 * The map a note's referenced pin writings are looked up in.
 *
 * `annotationSearch.ts` is the module the notes filter reads to find the words a
 * card shows besides its own note: the writing of every pin the note names with
 * `[annotation:<id>]`, and nothing else. The interesting cases are the ones where
 * two sources overlap, where a reference leaves the document, where a pin has no
 * writing — and, most of all, that a pin standing on a note's page is not thereby
 * that note's text.
 */
import { describe, expect, test } from "bun:test";
import {
  buildAnnotationTexts,
  mergeAnnotationTexts,
  noteAnnotationTexts,
  referencedAnnotationIds,
  type AnnotationTexts,
} from "../src/annotationSearch";
import type { Annotation, Note } from "../src/types/dto";

/** One pin row, as the document's list query answers it. */
const pin = (id: number, page: number, text: string): Annotation => ({
  id,
  pdf_document_id: 1,
  page_number: page,
  x: 0,
  y: 0,
  width: 100,
  font_size: 10,
  text,
  created_at: 0,
});

/** One note, with the pins that page carries as `Text.annotations` holds them. */
const strip = (
  id: number,
  page: number,
  remark: string,
  pins: readonly Annotation[] = [],
): Note => ({
  id,
  pdf_document_id: 1,
  note_folder_id: null,
  ordering: id,
  page_number: page,
  top: 0,
  height: 10,
  left: 0,
  width: 10,
  page_width: 100,
  page_height: 200,
  text_excerpt: null,
  remark,
  expanded: true,
  highlights: "[]",
  annotations: JSON.stringify(pins),
  created_at: 0,
});

describe("buildAnnotationTexts", () => {
  test("is empty for a document with no pins and no notes", () => {
    expect(buildAnnotationTexts([]).size).toBe(0);
  });

  test("holds each pin by its id", () => {
    const texts = buildAnnotationTexts([pin(3, 2, "the reading band"), pin(4, 2, "a margin note")]);
    expect(texts.get(3)).toBe("the reading band");
    expect(texts.get(4)).toBe("a margin note");
  });

  test("folds in the pins the notes are carrying, so a page's own pin needs no request", () => {
    const note = strip(10, 2, "about it", [pin(3, 2, "the reading band")]);
    expect(buildAnnotationTexts([], [note]).get(3)).toBe("the reading band");
  });

  test("lets the document's row win a pin the notes also carry", () => {
    const note = strip(10, 2, "", [pin(3, 2, "an older copy")]);
    expect(buildAnnotationTexts([pin(3, 2, "the current writing")], [note]).get(3)).toBe(
      "the current writing",
    );
  });

  test("keeps a pin with no writing known, so nothing asks for it again", () => {
    const texts = buildAnnotationTexts([pin(9, 1, "")]);
    expect(texts.has(9)).toBe(true);
    expect(texts.get(9)).toBe("");
  });
});

describe("mergeAnnotationTexts", () => {
  const documentTexts = buildAnnotationTexts([pin(1, 3, "on this document's page three")]);

  test("returns the map itself when there is nothing to add", () => {
    expect(mergeAnnotationTexts(documentTexts, new Map())).toBe(documentTexts);
  });

  test("adds a pin read from another document", () => {
    const merged = mergeAnnotationTexts(documentTexts, new Map([[42, "from the other PDF"]]));
    expect(merged.get(42)).toBe("from the other PDF");
    expect(merged.get(1)).toBe("on this document's page three");
  });

  test("lets the document's own row win an id both hold", () => {
    const merged = mergeAnnotationTexts(documentTexts, new Map([[1, "a stale copy"]]));
    expect(merged.get(1)).toBe("on this document's page three");
  });
});

describe("noteAnnotationTexts", () => {
  /**
   * The case the rule is shaped by: one pin standing on page 30, several notes on
   * page 30, and one note on page 1 that names it.
   */
  const pin3 = pin(3, 30, "AAAAAAAAA");
  const pin1 = pin(1, 1, "This is some math equation");
  const notes = [
    strip(38, 1, "empty note [note:37]\n\n[annotation:3]"),
    strip(47, 30, "我打*中文*試試***斜體***", [pin3]),
    strip(48, 30, "", [pin3]),
  ];
  const texts: AnnotationTexts = buildAnnotationTexts([pin1, pin3], notes);

  test("gives a card the writing of the pin it names, on whatever page it sits", () => {
    expect(noteAnnotationTexts(notes[0]!, texts)).toEqual(["AAAAAAAAA"]);
  });

  test("does not give a note the writing of a pin merely painted on its page", () => {
    expect(noteAnnotationTexts(notes[1]!, texts)).toEqual([]);
    expect(noteAnnotationTexts(notes[2]!, texts)).toEqual([]);
  });

  test("gives nothing for a note that names no pin", () => {
    expect(noteAnnotationTexts(strip(60, 1, "plain prose about nothing"), texts)).toEqual([]);
  });

  test("lists a pin a note names twice once", () => {
    const twice = strip(61, 1, "[annotation:3] and again [annotation:3]");
    expect(noteAnnotationTexts(twice, texts)).toEqual(["AAAAAAAAA"]);
  });

  test("adds nothing for an id the map does not hold yet", () => {
    const waiting = strip(62, 1, "[annotation:404]");
    expect(noteAnnotationTexts(waiting, texts)).toEqual([]);
  });

  test("skips a pin that has no writing", () => {
    const empty = buildAnnotationTexts([pin(5, 1, ""), pin(6, 1, "words")]);
    expect(noteAnnotationTexts(strip(63, 1, "[annotation:5] [annotation:6]"), empty)).toEqual(["words"]);
  });
});

describe("referencedAnnotationIds", () => {
  test("collects every id the notes name, once, in the order they name them", () => {
    const notes = [
      strip(1, 1, "see [annotation:5] and [annotation:2]"),
      strip(2, 2, "the same pin: [annotation:5]"),
      strip(3, 3, "no references at all"),
    ];
    expect(referencedAnnotationIds(notes)).toEqual([5, 2]);
  });

  test("names nothing for a list that points at nothing", () => {
    expect(referencedAnnotationIds([strip(1, 1, "plain prose")])).toEqual([]);
    expect(referencedAnnotationIds([])).toEqual([]);
  });
});
