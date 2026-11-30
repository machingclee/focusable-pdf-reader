/**
 * `[annotation:<id>]`: how a note points at a piece of text pinned to a PDF.
 *
 * A reference is written into a remark's markdown as plain text rather than as a
 * link, for the same reason `[note:<id>]` is: it names a row in this app's own
 * database, and it has to keep naming it when the note is read in another
 * document, in the popup, or in a card whose list is not loaded. There is no width
 * suffix — an annotation is a sentence or two, not a card to be dragged wider, and
 * the chip reads at the width of the line it sits in.
 *
 * This module owns the syntax and the hast pass that finds it, and nothing else,
 * so the grammar can be asserted in a test without a DOM or a store. What a
 * reference becomes on screen lives in `components/annotation/AnnotationReference.tsx`.
 *
 * The pass runs on hast rather than on the markdown source for the same reason the
 * note pass does: a reference is only text until the parser has decided what is
 * code, a link's label or a heading. Working on the parsed tree is what lets a
 * reference inside a fenced block stay literal while the same characters in a
 * paragraph become the chip.
 */
import type { HastNode } from "./markdown/toc";

/** The custom element the pass emits; react-markdown maps it to a component. */
export const ANNOTATION_REFERENCE_TAG = "annotation-ref";

/** The attribute the reference's id rides on. */
const ID_PROPERTY = "data-annotation-id";

/**
 * Whether the reference stood on its own line.
 *
 * Alone in a paragraph it is a block: the chip gets the whole line, which is what
 * makes a longer annotation readable. Inside a sentence it stays a chip in the
 * line, because a block there would split the sentence it belongs to.
 */
const BLOCK_PROPERTY = "data-annotation-block";

/**
 * The syntax, exactly.
 *
 * Digits only, no leading zero and no whitespace inside the brackets: ids start at
 * 1, so `[annotation:0]` names nothing, and `[annotation: 12]` is prose the reader
 * typed. Silently turning either into a chip would make the rendered note say
 * something the source does not.
 */
const REFERENCE_SOURCE = String.raw`\[annotation:([1-9]\d*)\]`;

/** What a reference is written as, for the "Copy as reference" item. */
export function annotationReferenceMarkdown(id: number): string {
  return `[annotation:${id}]`;
}

/** The annotation id a rendered `<annotation-ref>` names, or null when it is not one. */
export function annotationReferenceIdOf(node: HastNode | undefined): number | null {
  const raw = node?.properties?.[ID_PROPERTY];
  const id = typeof raw === "string" ? Number.parseInt(raw, 10) : typeof raw === "number" ? raw : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Whether the pass marked this reference as standing on its own line. */
export function annotationReferenceIsBlock(node: HastNode | undefined): boolean {
  return node?.properties?.[BLOCK_PROPERTY] !== undefined;
}

/**
 * A fenced block, fence lines and contents alike.
 *
 * The same reason the pass skips `code` and `pre`: a reference written inside a
 * fence is source being shown, so the note is not pointing at that pin. One
 * fence character repeated three or more times, closed by the same, up to three
 * spaces of indent (a fence inside a list item is still a fence).
 */
const FENCED_CODE = /^[ \t]{0,3}(`{3,}|~{3,})[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm;

/** Inline code, one span of backticks at a time — the pass's other literal case. */
const INLINE_CODE = /`[^`\n]*`/g;

/**
 * The ids a piece of markdown names, in the order it names them, without repeats.
 *
 * This is the syntax read backwards, for the callers that need the ids rather than
 * the rendering: a note's markdown is what tells the filter which pins the card
 * shows (`noteFilter.ts`, through `annotationSearch.ts`), and the same list is what
 * a map of pin writings has to be able to answer.
 *
 * It is deliberately the cheap read and not the hast pass: the filter runs on every
 * keystroke, and parsing every note's markdown to be exact about where a reference
 * sits would cost more than the answer is worth. Fenced blocks and inline code —
 * the two shapes a reference takes when the reader is *showing* it rather than
 * pointing with it — are taken out first; everywhere else a reference is prose, and
 * a reference in a link's label, which the pass also leaves literal, is a pin this
 * says the note is about. The reader typed it, and the writing it names is one
 * keystroke away from being worth finding again.
 */
export function annotationReferenceIds(markdown: string): number[] {
  if (!markdown.includes("[annotation:")) return [];

  const prose = markdown.replace(FENCED_CODE, " ").replace(INLINE_CODE, " ");
  const ids: number[] = [];
  const pattern = new RegExp(REFERENCE_SOURCE, "g");
  for (let match = pattern.exec(prose); match !== null; match = pattern.exec(prose)) {
    const id = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Text split into the text it was and the references in it.
 *
 * Exported for its own sake: the split is the whole of the syntax handling, and a
 * test can read it without a renderer. A string with no reference comes back as
 * the one text node it went in as, so an untouched tree is not rebuilt.
 */
export function splitAnnotationReferences(text: string): HastNode[] {
  if (!text.includes("[annotation:")) return [{ type: "text", value: text }];

  const pattern = new RegExp(REFERENCE_SOURCE, "g");
  const parts: HastNode[] = [];
  let position = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (match.index > position) parts.push({ type: "text", value: text.slice(position, match.index) });
    parts.push({
      type: "element",
      tagName: ANNOTATION_REFERENCE_TAG,
      properties: { [ID_PROPERTY]: match[1] },
      // The chip resolves the id itself; the element carries no children so
      // nothing in the text can be mistaken for the annotation's own label.
      children: [],
    });
    position = match.index + match[0].length;
  }
  if (position < text.length) parts.push({ type: "text", value: text.slice(position) });
  return parts;
}

/**
 * Elements whose text is literal: a reference in a fenced block is code being
 * shown, and one in a link's label cannot become a chip without a chip inside a
 * link.
 */
const LITERAL_TAGS = new Set(["code", "pre", "a", "script", "style"]);

/**
 * Rehype pass: turn every `[annotation:<id>]` in prose into an `<annotation-ref>`.
 *
 * A paragraph that holds nothing but one reference is *replaced* by it, so the
 * chip is not a block inside a `<p>`: it reads as its own block, and the note text
 * flows around a real element rather than a paragraph pretending to contain one.
 */
export function rehypeAnnotationReferences() {
  return (tree: HastNode) => {
    if (tree.children) tree.children = transformChildren(tree.children);
  };
}

function transformChildren(children: HastNode[]): HastNode[] {
  const next: HastNode[] = [];
  for (const child of children) {
    if (child.type === "text") {
      next.push(...splitAnnotationReferences(child.value ?? ""));
      continue;
    }
    next.push(...transformElement(child));
  }
  return next;
}

function transformElement(node: HastNode): HastNode[] {
  if (node.type !== "element" || !node.tagName) return [node];
  if (LITERAL_TAGS.has(node.tagName)) return [node];

  if (node.children) node.children = transformChildren(node.children);

  if (node.tagName !== "p" || !node.children) return [node];
  // Whitespace around a lone reference is the line break the reader typed, not
  // content: it must not stop the paragraph from being just the reference.
  const content = node.children.filter(
    (child) => !(child.type === "text" && (child.value ?? "").trim() === ""),
  );
  if (content.length !== 1) return [node];

  const only = content[0];
  if (only.type !== "element" || only.tagName !== ANNOTATION_REFERENCE_TAG) return [node];

  return [
    {
      ...only,
      properties: { ...(only.properties ?? {}), [BLOCK_PROPERTY]: "true" },
    },
  ];
}
