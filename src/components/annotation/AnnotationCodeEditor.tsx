/**
 * A pin's markdown in a Monaco pane: the lazy half of both annotation editors.
 *
 * Two boxes write a pin with the same tools, and this is the tools — the note card and
 * the popup's pane (`MarkdownCodeEditor`), which is the same markdown language, the same
 * behaviours (a selection wrapped in `*` or a backtick, a pasted picture, the native IME
 * path) and the same keybindings. A pin is written by the editor a note is written by,
 * which is why this module exists at all rather than a field per box.
 *
 * Where the two boxes differ is the surface under the pane, and that is all
 * `appearance` says:
 *
 * - `"paper"` — a pin being changed **where it stands** (`AnnotationInlineEditor`). The
 *   pane paints no background at all (`ANNOTATION_EDITOR_THEME`): the white sheet the
 *   reader types on belongs to the box around the pane (`App.css`), so it keeps the
 *   box's rounded corners and ring, and a second surface inside the pane would only
 *   paint over them. There is almost no padding either, because the first line has to
 *   land where the writing's first line was instead of being pushed down inside a
 *   field; the leading is the page's, the size is the page's, and so is the **face**
 *   (`PAGE_FONT_FAMILY`): what stands in the writing's place has to read as that
 *   writing, and a code face at the same pixel size does not.
 * - `"chrome"` — the box a **new** pin is written in (`AnnotationEditor`). That box is
 *   part of the window rather than of the page, so its pane wears the popup's own dark
 *   scheme (`EDITOR_THEME`) and a field's padding and leading: there is no writing to
 *   keep in place under it, and the box's surface is the app's, not paper.
 *
 * The height is the shell's business, in both cases. On the page, Monaco is given the
 * whole room below the pin and the shell clips it to the height the text needs, so a new
 * line never re-lays-out the editor (`AnnotationInlineEditor`). In the box, the frame
 * follows the text directly (`annotationDraftBox.ts`).
 */
import { useRef } from "react";
import type { RefObject } from "react";
import { MarkdownCodeEditor } from "../../markdown/MarkdownCodeEditor";
import {
  ANNOTATION_EDITOR_THEME,
  ANNOTATION_EDITOR_THEME_PRIORITY,
  EDITOR_THEME,
  type MonacoEditor,
} from "../../markdown/monaco";
import { annotationEditorLineHeight } from "../../annotationEditorBox";
import { annotationDraftLineHeight } from "../../annotationDraftBox";
// The pane's own styles (`.md-editor-pane`, Monaco's font stack and scrollbars),
// imported with the chunk that needs them rather than in the app shell.
import "../../markdown/markdown.css";

/**
 * The pane's inner padding on the page, in CSS px.
 *
 * A card's 16px is the room a column wants at its edges; here the pane is standing in
 * for a run of words, so almost none: the first line has to land on the line the
 * writing's first line occupied.
 */
const PAPER_PADDING_PX = 2;

/** The pane's inner padding in the box a new pin is written in: a field's own. */
const CHROME_PADDING_PX = 7;

/**
 * The face a pin's writing is drawn in on the page: the app's own.
 *
 * This mirrors `:root` in `App.css`, which is what `.page-annotation-content` inherits
 * and what the rendered markdown is painted in — an `h4`, a paragraph and the math
 * between them all resolve to it. The pane on paper takes the same face, because a
 * monospace pane at the writing's own *pixel size* is still a different size to the
 * eye: the code face carries a taller lower case (about 0.66 of the em against 0.57)
 * and a wider stem, so the words read bigger than the writing they are standing in
 * for. Matching the size but not the face left the one jump a reader could not stop
 * noticing, in an editor whose whole purpose is that there is no jump.
 */
const PAGE_FONT_FAMILY = "system-ui, sans-serif";

/** Where the pane stands, which is what its surface and its type are read from. */
export type AnnotationCodeEditorAppearance = "paper" | "chrome";

export type AnnotationCodeEditorProps = {
  /** The markdown being changed. */
  value: string;
  /**
   * The pane's type, in CSS px.
   *
   * On paper it is the pin's own size — 9 pt times the zoom — so the words being
   * changed are read at the size they are drawn at (`annotationEditorBox.ts`). In the
   * box a new pin is written in it is that box's field size
   * (`ANNOTATION_DRAFT_FONT_PX`), which is the window's and not the page's.
   */
  fontSize: number;
  onChange: (value: string) => void;
  /** The text's own height, reported so the shell can follow it. */
  onContentHeightChange: (height: number) => void;
  /**
   * On the page's paper (a pin being changed in place) or in the box a new pin is
   * written in, which is part of the window's chrome.
   */
  appearance?: AnnotationCodeEditorAppearance;
  /**
   * What a screen reader calls the field.
   *
   * Both shells replace a field that had a name — the page's box a `textarea` labelled
   * "Annotation text" — so they hand the pane that name rather than Monaco's own.
   */
  ariaLabel?: string;
  /**
   * The pane, handed to a shell that has to give it the caret.
   *
   * A box that opens on a press is opened to be typed in, and the caret is not
   * always its when the press is over: another field can still be letting go of it
   * (`AnnotationInlineEditor`, and `editorCaret.ts` for why that happens at all).
   * Optional, so a box that only draws the pane — the one a *new* pin is written in
   * — keeps owning it privately.
   */
  editorRef?: RefObject<MonacoEditor | null>;
};

export function AnnotationCodeEditor({
  value,
  fontSize,
  onChange,
  onContentHeightChange,
  appearance = "paper",
  ariaLabel,
  editorRef,
}: AnnotationCodeEditorProps) {
  const ownRef = useRef<MonacoEditor | null>(null);
  const paneRef = editorRef ?? ownRef;
  const paper = appearance === "paper";

  return (
    <MarkdownCodeEditor
      content={value}
      fontSize={fontSize}
      padding={paper ? PAPER_PADDING_PX : CHROME_PADDING_PX}
      // The page's own leading, so the words do not respace under the editor; the
      // box's own, because there is no paragraph to match there.
      lineHeight={
        paper ? annotationEditorLineHeight(fontSize) : annotationDraftLineHeight(fontSize)
      }
      // The page's face on the page, the code face in the box: one is the writing, the
      // other is a field over it (`PAGE_FONT_FAMILY` above).
      fontFamily={paper ? PAGE_FONT_FAMILY : undefined}
      editorRef={paneRef}
      ariaLabel={ariaLabel}
      onChange={onChange}
      onContentHeightChange={onContentHeightChange}
      // The caret belongs where the writing stopped, as in a card.
      caretAtEnd
      autofocus
      theme={paper ? ANNOTATION_EDITOR_THEME : EDITOR_THEME}
      // One priority for both: a pin's writing and the box a new pin is written in are
      // never on screen together (one draft at a time), and both must beat a note card's
      // green while they are up, and lose to the modal popup above them.
      themePriority={ANNOTATION_EDITOR_THEME_PRIORITY}
    />
  );
}
