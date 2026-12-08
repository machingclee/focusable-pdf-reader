import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildNotesHtml, escapeHtml, renderNoteMarkdown } from "../src/notesHtml";
import { ANNOTATION_INK } from "../src/annotation";
import type { Annotation, Note, NoteFolderWithNotes } from "../src/types/dto";

/** A strip with only the fields the export reads filled in. */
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

/** One pin as the document's annotation list answers it. */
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

/** A strip's `annotations` column: the pins on its page, in the shape the row keeps. */
function pinsOnPage(pins: Annotation[]): string {
  return JSON.stringify(
    pins.map(({ id, x, y, width, text }) => ({ id, x, y, width, text })),
  );
}

function folder(id: number, name: string, strips: Note[]): NoteFolderWithNotes {
  return {
    id,
    pdf_document_id: 1,
    name,
    ordering: id,
    created_at: new Date(2026, 10, 19, 9, 0, 0).getTime(),
    notes: strips,
  };
}

const plain = { documentName: "Deep Work", filePath: "/Users/reader/Books/Deep Work.pdf", generatedAt: 1763800000000 };

describe("escapeHtml", () => {
  test("escapes the five characters that change meaning", () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;",
    );
  });

  test("leaves ordinary text alone", () => {
    expect(escapeHtml("Page 12 · Reading notes")).toBe("Page 12 · Reading notes");
  });
});

describe("renderNoteMarkdown", () => {
  test("renders GFM: emphasis, lists and tables", () => {
    const html = renderNoteMarkdown("**bold**\n\n- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<table>");
    expect(html).toContain("<td>1</td>");
  });

  test("renders math through KaTeX", () => {
    const html = renderNoteMarkdown("$$\\int_a^b f(x)\\,dx$$");
    expect(html).toContain('class="katex');

    // The KaTeX stylesheet imported by the app must style the structural classes
    // emitted by `rehype-katex` (KaTeX 0.19+ renamed `.strut`/`.base`/`.sizing`
    // to `.katex-*`, which left 0.16 markup without strut height and clipped tall math).
    const katexCss = readFileSync(require.resolve("katex/dist/katex.min.css"), "utf8");
    const usesPrefixedClasses = html.includes('class="katex-strut"');
    const strutClass = usesPrefixedClasses ? ".katex .katex-strut" : ".katex .strut";
    const baseClass = usesPrefixedClasses ? ".katex .katex-base" : ".katex .base";
    const sizingClass = usesPrefixedClasses ? ".katex .katex-sizing" : ".katex .sizing";
    expect(katexCss).toContain(strutClass);
    expect(katexCss).toContain(baseClass);
    expect(katexCss).toContain(sizingClass);
  });

  test("highlights fenced code", () => {
    expect(renderNoteMarkdown("```ts\nconst answer = 42;\n```")).toContain('class="hljs');
  });

  test("keeps task-list checkboxes, checked and unchecked", () => {
    const html = renderNoteMarkdown("- [x] done\n- [ ] todo");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("checked");
  });

  test("does not throw on text that looks like broken markdown", () => {
    expect(() => renderNoteMarkdown("![unclosed](")).not.toThrow();
    expect(renderNoteMarkdown("![unclosed](").length).toBeGreaterThan(0);
  });

  test("writes every nested note without the width it was dragged to", () => {
    const html = renderNoteMarkdown("Example:\n\n[note:66?width=889]\n\n[note:68?width=480]");
    expect(html).toContain("[note:66]");
    expect(html).toContain("[note:68]");
    expect(html).not.toContain("?width=");
  });
});

describe("buildNotesHtml", () => {
  test("titles the file after the document and names its source", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Chapter one", [strip(11, 12, "The strip sits over the intro.")])],
      unfiled: [],
    });
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<title>Deep Work — Notes</title>");
    expect(html).toContain('<h1 class="doc-title">Deep Work</h1>');
    expect(html).toContain("/Users/reader/Books/Deep Work.pdf");
  });

  test("keeps the folders in order, then the strips that are in none", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(3, "Methods", [strip(31, 40, "Control group.")]),
        folder(7, "Results", [strip(71, 60, "Faster than expected.")]),
      ],
      unfiled: [strip(90, 5, "Loose thought.")],
    });
    const methods = html.indexOf("Methods");
    const results = html.indexOf("Results");
    const loose = html.indexOf("No folder");
    expect(methods).toBeGreaterThan(-1);
    expect(results).toBeGreaterThan(methods);
    expect(loose).toBeGreaterThan(results);
    expect(html).toContain('id="folder-3"');
    expect(html).toContain('id="group-unfiled"');
    expect(html).toContain('id="strip-90"');
  });

  test("counts strips, notes and folders, and marks the strips without a note", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A real note."), strip(12, 13, "   ")])],
      unfiled: [],
    });
    expect(html).toContain("<span>2 strips</span>");
    expect(html).toContain("<span>1 note</span>");
    expect(html).toContain("<span>1 folder</span>");
    expect(html).toContain("no note");
  });

  test("lists an empty folder rather than dropping it", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", []), folder(2, "Later", [strip(21, 3, "Next.")])],
      unfiled: [],
    });
    expect(html).toContain("No strips in this folder.");
    expect(html).toContain('id="folder-1"');
  });

  test("keeps the folder structure as rows, and starts every one of them closed", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "One", [strip(11, 12, "a")]), folder(2, "Two", [strip(21, 13, "b")])],
      unfiled: [strip(90, 5, "Loose.")],
    });
    expect(html.match(/<details class="group" id="[^"]+">/g)?.length).toBe(3);
    expect(html.match(/<summary class="group-head">/g)?.length).toBe(3);
    // A closed `<details>` is one without `open`: no folder is unfolded on arrival.
    expect(html).not.toMatch(/<details[^>]*\sopen[^>]*>/);
  });

  test("puts the cards behind the row, so a closed folder shows only its name", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
    });
    const summaryEnd = html.indexOf("</summary>");
    const body = html.indexOf('<div class="group-body">');
    expect(summaryEnd).toBeGreaterThan(-1);
    expect(body).toBeGreaterThan(summaryEnd);
    expect(html.indexOf('id="strip-11"')).toBeGreaterThan(body);
    // The row is the control, so it carries the pointer.
    expect(html).toContain(".group-head:hover");
    expect(html).toContain(".group-head::marker");
  });

  test("mirrors the folded state in the contents rail", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "One", [strip(11, 12, "a")]), folder(2, "Two", [strip(21, 13, "b")])],
      unfiled: [],
    });
    expect(html).toContain('class="toc-group is-closed" data-target="folder-1"');
    expect(html).toContain('class="toc-group is-closed" data-target="folder-2"');
    expect(html).toContain(".toc-group.is-closed > .toc-strips { display: none; }");
  });

  test("opens the folder a link points into before jumping to it", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
    });
    expect(html).toContain("function folderAround(");
    expect(html).toContain("setOpen(folder, true)");
    // A file opened at `#strip-11`, and every later hash change, is handled too.
    expect(html).toContain("window.location.hash");
    expect(html).toContain("'hashchange'");
  });

  test("lets the reader open every folder at once, but never without the script", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "One", [strip(11, 12, "a")]), folder(2, "Two", [strip(21, 13, "b")])],
      unfiled: [],
    });
    // Rendered `hidden` and unhidden by the script: a button that cannot work is
    // worse than no button.
    expect(html).toContain('<button type="button" class="folders-toggle" hidden></button>');
    expect(html).toContain("toggleAll.hidden = false");

    const none = buildNotesHtml({ ...plain, folders: [], unfiled: [] });
    expect(none).not.toContain('class="folders-toggle"');
  });

  test("prints every folder, including the folded ones", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
    });
    expect(html).toContain("'beforeprint'");
    expect(html).toContain("'afterprint'");
    // The fallback for an engine that never fires the printing events.
    expect(html).toContain("details.group::details-content");
    expect(html).toContain(".group:not([open]) > .group-body { display: block !important; }");
  });

  test("reserves a picture's box before it decodes", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    // The band is the page's full width by the strip's height: 612 × 40 points.
    expect(html).toContain('width="612" height="40"');
  });

  test("ships a script that parses", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "One", [strip(11, 12, "a")]), folder(2, "Two", [strip(21, 13, "b")])],
      unfiled: [strip(90, 5, "Loose.")],
    });
    const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
    expect(script.length).toBeGreaterThan(0);
    expect(() => new Function(script)).not.toThrow();
  });

  test("embeds a strip picture when one was painted", () => {
    const picture = "data:image/png;base64,iVBORw0KGgo=";
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A real note."), strip(12, 13, "Another.")])],
      unfiled: [],
      thumbnails: new Map([[11, picture]]),
    });
    expect(html).toContain(`<img src="${picture}"`);
    // The strip without a picture still exports its note.
    expect(html.split("<img").length - 1).toBe(1);
    expect(html).toContain("Another.");
  });

  test("lays a pin's writing as markdown over its picture", () => {
    // A canvas can only paint words, so the picture carries the pin and the writing
    // is HTML over it — the same markdown, math included, the page in the app shows.
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "A note.", {
            annotations: JSON.stringify([
              { id: 7, x: 100, y: 20, width: 150, text: "$x^2$ and **bold**" },
            ]),
          }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    expect(html).toContain('class="strip-writings"');
    expect(html).toContain('class="strip-writing markdown-body"');
    expect(html).toContain('class="katex');
    expect(html).toContain("<strong>bold</strong>");
    // Placed in the page's own points, as shares of the picture, so it keeps its place
    // and its scale at any width. Every offset is a share of the *width*, which is what
    // a percentage margin is resolved against — the vertical one included.
    expect(html).toMatch(
      /class="strip-writing[^"]*" style="--writing-font:[\d.]+cqw;--writing-line:[\d.]+cqw;margin-left:[\d.]+%;margin-top:[\d.]+%;width:[\d.]+%"/,
    );
    // The type is the pin's own, so it is on the card rather than on the layer: two
    // pins on one page may be written at two different sizes.
    expect(html).toMatch(/--writing-font:[\d.]+cqw/);
    expect(html).toMatch(/--writing-line:[\d.]+cqw/);
    // …and it is the band's own height that the layer is pulled up by, so the writing
    // may run past the bottom of the picture without being cropped: that height is the
    // layer's floor, and a deeper writing makes the figure deeper instead.
    expect(html).toMatch(/--strip-band:[\d.]+cqw/);
    expect(html).toContain("margin-top: calc(-1 * var(--strip-band");
    expect(html).toContain("min-height: var(--strip-band");
    expect(html).toContain("container-type: inline-size");
  });

  test("each pin's writing is exported at the size the reader chose", () => {
    // The type travels with the row, so a margin note taken up to 12 pt is 12 pt in
    // the file too — on the same page as one taken down to 6.
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "A note.", {
            annotations: JSON.stringify([
              { id: 7, x: 100, y: 20, width: 150, font_size: 12, text: "bigger" },
              { id: 8, x: 100, y: 30, width: 150, font_size: 6, text: "smaller" },
            ]),
          }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    const fonts = [...html.matchAll(/--writing-font:([\d.]+)cqw/g)].map((match) => Number(match[1]));
    expect(fonts).toHaveLength(2);
    // The bigger writing is twice the share of the picture's width.
    expect(fonts[0]).toBeCloseTo((fonts[1] as number) * 2, 2);
  });

  test("the writing's first line starts on the pin's row", () => {
    // A card's top is where the pin's own line begins (`annotationPageBoxes`): the pin
    // is level with the writing's first line, and the two are one row. So no margin may
    // stand above that line. The strip's rhythm rule is two classes and an element, and
    // it used to outrank the plain `.markdown-body > :first-child` reset — a paragraph
    // opening the writing kept its 0.45em, and the exported page showed the mark
    // floating above its own text while the app's preview showed them level.
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "A note.", {
            annotations: JSON.stringify([{ id: 7, x: 100, y: 20, width: 150, text: "level" }]),
          }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    const reset = html.indexOf(".strip-writing.markdown-body > :first-child { margin-top: 0; }");
    expect(reset).toBeGreaterThan(-1);
    // The first line is the writing's own top edge, so the bottom one is reset too: how
    // deep the figure grows under the picture is the writing's depth and nothing else.
    expect(html).toContain(".strip-writing.markdown-body > :last-child { margin-bottom: 0; }");
    // Specificity is the whole fix: the reset has to outrank the strip's rhythm rule and
    // the display math's own margin, and it is the later of the equal ones.
    expect(reset).toBeGreaterThan(
      html.indexOf(
        ".strip-writing.markdown-body :is(p, ul, ol, dl, blockquote, table, pre) { margin: 0.45em 0; }",
      ),
    );
    expect(reset).toBeGreaterThan(html.indexOf(".strip-writing.markdown-body .katex-display"));
  });

  test("a pin the page leaves no room beside stays a pin", () => {
    // The pin is at the page's right edge, where the page leaves no room for a card
    // beside it: the pin is painted, and there is no writing to print under it.
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "A note.", {
            annotations: JSON.stringify([{ id: 7, x: 600, y: 20, width: 150, text: "at the edge" }]),
          }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    expect(html).toContain('class="strip-picture"');
    expect(html).not.toContain('class="strip-writing');
  });

  test("leaves out the writing of a pin the picture does not show", () => {
    // A pin off the band is painted nowhere, so its writing would be a paragraph with
    // nothing above it. The test strip is the band from 10 to 50 points; this pin is
    // at 200.
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "A note.", {
            annotations: JSON.stringify([{ id: 7, x: 100, y: 200, width: 150, text: "off the band" }]),
          }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    expect(html).toContain('class="strip-picture"');
    expect(html).not.toContain('class="strip-writing');
    expect(html).not.toContain("off the band");
  });

  test("a pin's math asks for KaTeX's stylesheet, like a note's", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "No math here.", {
            annotations: JSON.stringify([{ id: 7, x: 100, y: 20, width: 150, text: "$a^2$" }]),
          }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    expect(html).toContain("katex.min.css");
  });

  test("shows the excerpt where a strip has no note", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "", { text_excerpt: "the opening paragraph" })])],
      unfiled: [],
    });
    expect(html).toContain("the opening paragraph");
  });

  test("makes a strip's picture openable on its own", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    // A data URL cannot be navigated to in a tab, so the page carries the code
    // that opens the picture itself — and the cursor that promises the click.
    expect(html).toContain("cursor: zoom-in");
    expect(html).toContain("window.open");
    expect(html).toContain("Open this picture in a new window");
    // The window takes the picture's whole figure, so the pins' writings printed
    // under it are in it too, with the page's styles made to travel.
    expect(html).toContain("cloneNode(true)");
    expect(html).toContain("function copyStyles(");
    expect(html).toContain("strip-picture");
  });

  test("asks for KaTeX's stylesheet only when a note has math", () => {

    const withMath = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "$e = mc^2$")])],
      unfiled: [],
    });
    expect(withMath).toContain("katex@0.16/dist/katex.min.css");

    const without = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "Plain words.")])],
      unfiled: [],
    });
    expect(without).not.toContain("katex.min.css");
  });

  test("shows a contents rail for a list worth navigating, not for three strips", () => {
    const long = buildNotesHtml({
      ...plain,
      folders: [folder(1, "One", [strip(11, 12, "a")]), folder(2, "Two", [strip(21, 13, "b")])],
      unfiled: [],
    });
    expect(long).toContain('class="toc"');
    expect(long).toContain('href="#strip-11"');

    const short = buildNotesHtml({
      ...plain,
      folders: [folder(1, "One", [strip(11, 12, "a")])],
      unfiled: [],
    });
    expect(short).not.toContain('class="toc"');
  });

  test("escapes the document's own text but not the rendered notes", () => {
    const html = buildNotesHtml({
      documentName: "Tom & Jerry's <script>alert(1)</script>",
      filePath: '/Users/reader/a&b/"quoted".pdf',
      folders: [folder(1, "R&D <draft>", [strip(11, 12, "**bold** & <em>kept</em>")])],
      unfiled: [],
      generatedAt: plain.generatedAt,
    });
    expect(html).toContain("Tom &amp; Jerry&#39;s &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("R&amp;D &lt;draft&gt;");
    expect(html).toContain("a&amp;b/&quot;quoted&quot;.pdf");
    // The note was rendered by the markdown pipeline, so its HTML is markup.
    expect(html).toContain("<strong>bold</strong>");
    expect(html).not.toContain("<title>Tom & Jerry");
  });

  test("stamps the page and the export time in machine-readable form", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
    });
    expect(html).toContain("Page 12");
    expect(html).toContain(new Date(plain.generatedAt).toISOString());
    expect(html).toContain('datetime="' + new Date(strip(11, 12, "").created_at).toISOString() + '"');
  });

  test("lets the strip picture run to the card's edges", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note.")])],
      unfiled: [],
      thumbnails: new Map([[11, "data:image/png;base64,iVBORw0KGgo="]]),
    });
    expect(html).toMatch(/\.strip-picture\s*\{[^}]*padding:\s*0/);
    expect(html).not.toMatch(/\.strip-picture img\s*\{[^}]*border(?:-radius)?:/);
  });

  test("tints each note with the strip list's paper green", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "A note."), strip(12, 13, "   ")])],
      unfiled: [],
    });
    // --notes-card in App.css. Both a written note and an empty one live in
    // .strip-text, so the green covers every card's note, not only the ones
    // that have markdown.
    expect(html).toContain("--note: #d2e4d7");
    expect(html).toContain("--note-ink: #16241d");
    expect(html).toMatch(/\.strip-text\s*\{[^}]*background:\s*var\(--note\)/);
  });

  test("paints a pin's writing in the pin's own ink", () => {
    const html = buildNotesHtml({ ...plain, folders: [], unfiled: [] });
    // The sheet is opened outside the app, so it carries the colour itself instead of
    // reading `--annotation-ink` from App.css: check the copy against the constant the
    // canvas paints with, or a writing would slowly drift away from its mark.
    expect(html).toContain(`--annotation-ink: ${ANNOTATION_INK}`);
    expect(html).toMatch(/\.strip-writings\s*\{[^}]*color:\s*var\(--annotation-ink\)/);
  });

  test("carries its own stylesheet and print rules, so it opens anywhere", () => {
    const html = buildNotesHtml({ ...plain, folders: [], unfiled: [] });
    expect(html).toContain("@media print");
    expect(html).toContain("--ink:");
    // Nothing but KaTeX is fetched, and only for math.
    const remote = html.match(/https?:\/\/[^"' ]+/g) ?? [];
    expect(remote.every((url) => url.includes("katex"))).toBe(true);
  });

  test("says so when a document has no strips at all", () => {
    const html = buildNotesHtml({ ...plain, folders: [], unfiled: [] });
    expect(html).toContain("No strips are saved for this document.");
  });

  test("leaves a folded strip out of the list, and still draws it where an open note points at it", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 12, "See [note:12?width=480] for the passage."),
          strip(12, 13, "Folded away.", { expanded: false }),
        ]),
      ],
      unfiled: [strip(90, 5, "Also folded.", { expanded: false })],
      thumbnails: new Map([[12, "data:image/png;base64,folded"]]),
    });
    expect(html).toContain('id="strip-11"');
    expect(html).toContain("See");
    expect(html).toContain("for the passage.");
    expect(html).toContain('class="nested-note"');
    expect(html).toContain("Folded away.");
    expect(html).toContain("data:image/png;base64,folded");
    expect(html).toContain("Page 13");
    // The dragged width does not travel, and the folded card is not a strip of
    // its own: no anchor, and the count stays the one open card.
    expect(html).not.toContain("?width=");
    expect(html).not.toContain('id="strip-12"');
    expect(html).not.toContain('id="strip-90"');
    expect(html).not.toContain("Also folded.");
    expect(html).toContain("<span>1 strip</span>");
  });

  test("stops when a note points at itself, and says when the note is not in this document", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 12, "Again [note:11], and [note:99].")])],
      unfiled: [],
    });
    expect(html).toContain("Note 11 is already open above");
    expect(html).toContain("Note 99 is not in this document");
    expect(html).not.toContain('id="strip-99"');
  });

  test("a document with only unfiled strips still exports them", () => {
    const html = buildNotesHtml({ ...plain, folders: [], unfiled: [strip(41, 8, "Loose.")] });
    expect(html).toContain("Loose.");
    expect(html).toContain("No folder");
    // Nothing to count as a folder, and the head does not pretend otherwise.
    expect(html).not.toContain("<span>0 folders</span>");
  });
});

describe("a note's `[annotation:<id>]`", () => {
  test("draws the pin where it stands on its own line, with what it says", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 20, "Compare:\n\n[annotation:26]\n\nwith the margin.", {
            annotations: pinsOnPage([pin(26, 20, "the **pinned** words")]),
          }),
        ]),
      ],
      unfiled: [],
    });
    // The reference stops being syntax and becomes the pin it names — the same thing
    // a nested note does with the note it names.
    expect(html).not.toContain("[annotation:26]");
    expect(html).toContain('<div class="ann-ref">');
    expect(html).toContain("Annotation 26");
    expect(html).toContain("Page 20");
    // The writing is markdown, so it is rendered rather than flattened: the emphasis
    // the reader typed is emphasis here.
    expect(html).toContain("<strong>pinned</strong>");
    // The note is still a note around it: a reference replaces itself, not the card.
    expect(html).toContain("Compare:");
    expect(html).toContain("with the margin.");
  });

  test("keeps a reference inside a sentence a pill, with the pin's words in its tooltip", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 20, "As [annotation:26] says.", {
            annotations: pinsOnPage([pin(26, 20, "the pinned words")]),
          }),
        ]),
      ],
      unfiled: [],
    });
    expect(html).toContain('<span class="ann-ref-chip"');
    expect(html).not.toContain('<div class="ann-ref">');
    expect(html).toContain('<span class="ann-ref-label">Annotation 26</span>');
    expect(html).toContain('<span class="ann-ref-page">p.20</span>');
    // A card in the middle of a sentence would break the sentence: the pin's words
    // wait in the tooltip instead.
    expect(html).toContain("As ");
    expect(html).toContain("says.");
    expect(html).toContain("the pinned words");
  });

  test("answers a pin on a page this export has no strip for, from the document's list", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 20, "As [annotation:31] puts it.", {})])],
      unfiled: [],
      annotations: [pin(31, 44, "from a page without a note")],
    });
    // The strips carry the pins on their own pages; a pin elsewhere is answered by
    // the list the host already had in hand.
    expect(html).toContain('<span class="ann-ref-page">p.44</span>');
    expect(html).toContain("from a page without a note");
  });

  test("answers a pin a folded strip carries, though the file does not list that strip", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 20, "The [annotation:52] is over there."),
          strip(12, 21, "Folded away.", {
            expanded: false,
            annotations: pinsOnPage([pin(52, 21, "on the folded card's page")]),
          }),
        ]),
      ],
      unfiled: [],
    });
    expect(html).toContain("on the folded card&#39;s page");
    expect(html).not.toContain('id="strip-12"');
  });

  test("renders the pin's writing as the markdown it is, math included", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 20, "[annotation:26]", {
            annotations: pinsOnPage([pin(26, 20, "$a^2$ in the margin")]),
          }),
        ]),
      ],
      unfiled: [],
    });
    expect(html).toContain('class="ann-ref-body markdown-body"');
    expect(html).toContain('class="katex');
    // Math only in a pin still has to fetch KaTeX, exactly as math in a note does.
    expect(html).toContain("katex.min.css");
  });

  test("leaves the syntax alone in a fenced block, as the app does", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 20, "```md\n[annotation:26]\n```")])],
      unfiled: [],
    });
    expect(html).toContain("[annotation:26]");
    expect(html).not.toContain('class="ann-ref');
  });

  test("does not follow a reference inside a pin's own writing", () => {
    // A pin's writing is drawn without a reference pass: a pin that named another
    // pin would otherwise be a card inside a card, and one that named itself would
    // never finish. Same rule as the app's own card.
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 20, "[annotation:26]", {
            annotations: pinsOnPage([
              pin(26, 20, "see [annotation:27] too"),
              pin(27, 20, "the pin that waits inside a card"),
            ]),
          }),
        ]),
      ],
      unfiled: [],
    });
    expect(html).toContain("see [annotation:27] too");
    expect(html).toContain("Annotation 26");
    expect(html).not.toContain("Annotation 27");
  });

  test("says when a pin is not in this export, instead of showing the syntax", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 20, "[annotation:404]")])],
      unfiled: [],
    });
    expect(html).toContain("Annotation 404 is not in this export");
    expect(html).not.toContain("[annotation:404]");
  });

  test("a pin the file cannot answer keeps the shape of one it can, in a sentence", () => {
    const html = buildNotesHtml({
      ...plain,
      folders: [folder(1, "Read", [strip(11, 20, "as [annotation:404] shows")])],
      unfiled: [],
    });
    expect(html).toContain('<span class="ann-ref-line is-inline"');
    expect(html).toContain("Annotation 404");
    expect(html).not.toContain("[annotation:404]");
  });

  test("draws the reference in the app's own card palette", () => {
    const html = buildNotesHtml({ ...plain, folders: [], unfiled: [] });
    // The file is opened outside the app, so the sheet carries the app's values by
    // hand: a reference is the card's faint neutral sheet with one blue accent, the
    // way the notes column draws it (`--note-ref-*` and `.ann-ref` in App.css) — not
    // a blue wash and not the file's own accent colour.
    expect(html).toContain("--note-ref-surface: rgba(0, 0, 0, 0.055)");
    expect(html).toContain("--note-ref-line: rgba(0, 0, 0, 0.16)");
    expect(html).toContain("--note-ref-warning: #9b3b32");
    expect(html).toMatch(/\.ann-ref\s*\{[^}]*border:\s*1px solid var\(--note-ref-line\)/);
    expect(html).toMatch(/\.ann-ref\s*\{[^}]*background:\s*var\(--note-ref-surface\)/);
    expect(html).toMatch(/\.ann-ref-icon\s*\{[^}]*color:\s*var\(--annotation-ink\)/);
    expect(html).toMatch(/\.ann-ref-line\s*\{[^}]*color:\s*var\(--note-ref-warning\)/);
  });

  test("draws a nested note's page band exactly as a normal card's", () => {
    const picture = "data:image/png;base64,iVBORw0KGgo=";
    const html = buildNotesHtml({
      ...plain,
      folders: [
        folder(1, "Read", [
          strip(11, 20, "Above, and inside: [note:12]"),
          strip(12, 21, "The note drawn inside note 11.", { expanded: false }),
        ]),
      ],
      unfiled: [],
      thumbnails: new Map([[11, picture], [12, picture]]),
    });
    // Both bands are the same figure, so the nested one is the same slice of paper.
    expect(html.match(/class="strip-picture"/g)?.length).toBe(2);
    // A nested note is drawn inside the parent note's markdown body, where the
    // markdown picture rules would frame its band — a radius, a shadow, a max width —
    // while a normal card's band runs flat and edge to edge. The band rules have to
    // outrank those, or the same page reads as two different pictures.
    expect(html).toMatch(
      /\.markdown-body \.strip-picture > img\s*\{[^}]*border-radius:\s*0/,
    );
    expect(html).toMatch(/\.markdown-body \.strip-picture > img\s*\{[^}]*box-shadow:\s*none/);
    expect(html).toMatch(/\.markdown-body \.strip-picture > img\s*\{[^}]*max-width:\s*none/);
    // The card's captions keep the card's rhythm inside that markdown body too.
    expect(html).toMatch(/\.markdown-body \.nested-meta\s*\{[^}]*margin:\s*0\.35em 0 0/);
  });

  test("draws a note's markdown in the card palette, not a page's", () => {
    const html = buildNotesHtml({ ...plain, folders: [], unfiled: [] });
    // A note is the app's card: a link is ink with a line under it, and a code span,
    // a fence, a quote and a table rule are the card's own faint inks — the washes in
    // `.notes-card-markdown` (App.css), not the file's blue accent or a white fill.
    expect(html).toMatch(/\.markdown-body a\s*\{[^}]*color:\s*inherit/);
    expect(html).toContain("--note-code: rgba(0, 0, 0, 0.08)");
    expect(html).toContain("--note-pre: rgba(0, 0, 0, 0.07)");
    expect(html).toContain("--note-quote-rule: rgba(0, 0, 0, 0.24)");
    expect(html).toContain("--note-grid: rgba(0, 0, 0, 0.18)");
    expect(html).toMatch(/\.markdown-body code\s*\{[^}]*background:\s*var\(--note-code\)/);
    expect(html).toMatch(/\.markdown-body pre\s*\{[^}]*background:\s*var\(--note-pre\)/);
    expect(html).toMatch(
      /\.markdown-body blockquote\s*\{[^}]*border-left:\s*3px solid var\(--note-quote-rule\)/,
    );
    // The card's washes are inks on green, so the card keeps no white or grey frame.
    expect(html).not.toContain("accent-color: #2563eb");
    // A nested note is the app's sheet on the card: darker than the card, not lighter.
    expect(html).toMatch(/\.nested-note\s*\{[^}]*background:\s*var\(--note-ref-surface\)/);
  });
});
