/**
 * One note's card, as the picture "Copy as PNG" is made of.
 *
 * The card is the exported sheet's card (`stripCard`), and these are the things a
 * copy has to say that the file says: the note's page, its words as rendered
 * markdown, its band, and the document it came from. What is *not* asserted here is
 * what the picture looks like — that is the stylesheet's job and the engine's, and a
 * test can only say which pieces were handed to it.
 */
import { describe, expect, test } from "bun:test";
import { buildNoteCard, NOTE_CARD_WIDTH, renderNoteMarkdown } from "../src/notesHtml";
import type { Annotation, Note } from "../src/types/dto";

/** A strip with only the fields the card reads filled in. */
function strip(id: number, page: number, remark: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    pdf_document_id: 1,
    note_folder_id: null,
    ordering: id,
    page_number: page,
    top: 10,
    height: 40,
    left: 20,
    width: 300,
    page_width: 612,
    page_height: 792,
    text_excerpt: `Excerpt of page ${page}`,
    remark,
    expanded: true,
    highlights: "[]",
    created_at: new Date(2026, 10, 20, 14, 30, 0).getTime(),
    ...extra,
  };
}

function pin(id: number, page: number, text: string): Annotation {
  return {
    id,
    pdf_document_id: 1,
    page_number: page,
    x: 40,
    y: 120,
    width: 150,
    font_size: 9,
    text,
    created_at: new Date(2026, 10, 20, 14, 30, 0).getTime(),
  };
}

describe("buildNoteCard", () => {
  test("a painted band and a pin's writing travel together", () => {
    // The three things a card can hold at once — the page it is about, the note, and
    // the pin the note names — have to survive the same card, not only each other's
    // tests: the band leads, and the pin is drawn where the reference stands.
    const card = buildNoteCard({
      strip: strip(2, 5, "Look\n\n[annotation:11]"),
      documentName: "Doc",
      pictures: new Map([[2, "data:image/png;base64,AAAA"]]),
      annotations: [pin(11, 5, "pinned words")],
    });
    expect(card.html).toContain('class="strip-picture"');
    expect(card.html).toContain('src="data:image/png;base64,AAAA"');
    expect(card.html).toContain('class="ann-ref"');
    expect(card.html).toContain("pinned words");
    expect(card.html).not.toContain("[annotation:11]");
  });

  test("the card is the note, its page, and where it came from", () => {
    const card = buildNoteCard({
      strip: strip(7, 8, "A passage worth keeping"),
      documentName: "OCPP-2.0.1-part0-introduction",
    });

    expect(card.html).toContain('class="shot"');
    expect(card.html).toContain('class="shot-doc">OCPP-2.0.1-part0-introduction<');
    expect(card.html).toContain('class="shot-page">Page 8<');
    // The card's own meta line keeps the app's wording, so the picture reads as one
    // card rather than as a card under a file name.
    expect(card.html).toContain('<span class="strip-page">Page 8</span>');
    expect(card.html).toContain("A passage worth keeping");
    // No band was painted: the card is still its words.
    expect(card.html).not.toContain("<figure");
  });

  test("the note is rendered markdown, not the source it was typed as", () => {
    const markdown = "## Heading\n\n- one\n- two";
    const card = buildNoteCard({ strip: strip(1, 2, markdown), documentName: "Doc" });
    expect(card.html).toContain(renderNoteMarkdown(markdown));
    expect(card.html).not.toContain("## Heading");
  });

  test("a painted band travels with the card, at the page's own ratio", () => {
    const card = buildNoteCard({
      strip: strip(3, 4, "note"),
      documentName: "Doc",
      pictures: new Map([[3, "data:image/png;base64,AAAA"]]),
    });
    expect(card.html).toContain('class="strip-picture"');
    expect(card.html).toContain('src="data:image/png;base64,AAAA"');
    // The box is known before a pixel decodes, which is what keeps a picture of a
    // long note from being measured short.
    expect(card.html).toContain('width="612"');
  });

  test("a note with nothing written still makes a card", () => {
    // Saving a strip is the act; the note can be left unwritten, and the picture of
    // one has to be the card the list shows — its page and its passage.
    const card = buildNoteCard({ strip: strip(5, 6, ""), documentName: "Doc" });
    expect(card.html).toContain('class="note is-empty"');
    expect(card.html).toContain("Excerpt of page 6");
    expect(card.html).toContain("no note");
  });

  test("a note it points at is drawn with its own page under it", () => {
    // A nested note is a card too, and a card is a page with the note below it. The
    // first picture of a card had the outer band and nothing for its references:
    // the note inside read as text in a box.
    const outer = strip(2, 5, "Read [note:9] again");
    const inner = strip(9, 3, "The note that is pointed at");
    const pictures = new Map([
      [2, "data:image/png;base64,OUTER"],
      [9, "data:image/png;base64,INNER"],
    ]);
    const card = buildNoteCard({
      strip: outer,
      documentName: "Doc",
      notes: [outer, inner],
      pictures,
    });
    expect(card.html).toContain('src="data:image/png;base64,OUTER"');
    expect(card.html).toContain('src="data:image/png;base64,INNER"');
    expect(card.html.match(/class="strip-picture"/g)).toHaveLength(2);
  });

  test("a reference into someone else's document is drawn without a band", () => {
    // Nothing here can paint it, so the nested card is its words — the same shape as
    // a document that has moved.
    const card = buildNoteCard({
      strip: strip(2, 5, "Read [note:404]"),
      documentName: "Doc",
      pictures: new Map([[2, "data:image/png;base64,OUTER"]]),
    });
    expect(card.html).toContain("is not in this document");
    expect(card.html.match(/class="strip-picture"/g)).toHaveLength(1);
  });

  test("a note it points at is drawn as a note", () => {
    const target = strip(9, 3, "The note that is pointed at");
    const card = buildNoteCard({
      strip: strip(2, 5, "Read [note:9] again"),
      documentName: "Doc",
      notes: [target, strip(2, 5, "Read [note:9] again")],
    });
    expect(card.html).toContain('class="nested-note"');
    expect(card.html).toContain("The note that is pointed at");
    // The syntax is gone from the picture: the card draws what it names.
    expect(card.html).not.toContain("[note:9]");
  });

  test("a pin it names is drawn as the pin, its writing included", () => {
    // Alone on its line, the reference is drawn as the small card the notes column
    // draws: the pin, its page, and the writing the reader pinned.
    const card = buildNoteCard({
      strip: strip(2, 5, "[annotation:11]"),
      documentName: "Doc",
      annotations: [pin(11, 5, "the **pinned** words")],
    });
    expect(card.html).toContain('class="ann-ref"');
    expect(card.html).toContain("Annotation 11");
    expect(card.html).toContain("<strong>pinned</strong>");
    expect(card.html).not.toContain("[annotation:11]");
  });

  test("a pin named inside a sentence stays a pill on the line", () => {
    // The reference rides the words it stands in; a card there would break the
    // sentence it belongs to.
    const card = buildNoteCard({
      strip: strip(2, 5, "As pinned: [annotation:11]"),
      documentName: "Doc",
      annotations: [pin(11, 5, "the pinned words")],
    });
    expect(card.html).toContain('class="ann-ref-chip"');
    expect(card.html).toContain("Annotation 11");
    expect(card.html).not.toContain("[annotation:11]");
  });

  test("a reference it cannot answer says so instead of showing its syntax", () => {
    // The pin may be in another document (`annotationReference.ts`), so the card
    // says that much rather than leaving `[annotation:404]` in the picture.
    const card = buildNoteCard({
      strip: strip(2, 5, "See [annotation:404]"),
      documentName: "Doc",
    });
    expect(card.html).toContain("is not in this export");
    expect(card.html).not.toContain("[annotation:404]");
  });

  test("a note with math says so, because the painter has to carry KaTeX", () => {
    // The card is staged in a shadow root, where neither the app's stylesheets nor
    // the document's reach it — so the sheet that turns this markup into
    // mathematics travels with the card (`noteCardKatex.ts`), and this flag is what
    // makes the painter fetch it. Without it the picture prints the formula and its
    // MathML side by side.
    const math = buildNoteCard({ strip: strip(1, 1, "$$x^2$$"), documentName: "Doc" });
    expect(math.html).toContain('class="katex"');
    expect(math.needsKatex).toBe(true);

    const prose = buildNoteCard({ strip: strip(1, 1, "no formulas here"), documentName: "Doc" });
    expect(prose.needsKatex).toBe(false);
  });

  test("the sheet that travels with the card is the export's, and the card's own", () => {
    const card = buildNoteCard({ strip: strip(1, 1, "note"), documentName: "Doc" });
    // The card is the export's `.strip`: a copy has to look like the file the Export
    // button writes, so its rules are the same rules.
    expect(card.styles).toContain("    .strip {");
    expect(card.styles).toContain(".markdown-body");
    // And what a picture needs that a page does not: the white box it is drawn on.
    expect(card.styles).toContain(".shot {");
  });

  test("a document name is a file name, not markup", () => {
    const card = buildNoteCard({
      strip: strip(1, 1, "note"),
      documentName: "<img src=x onerror=alert(1)> & friends",
    });
    expect(card.html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; friends");
    expect(card.html).not.toContain("<img src=x");
  });

  test("the width is the export's column, so a copy is the card the file draws", () => {
    expect(NOTE_CARD_WIDTH).toBe(716);
  });
});
