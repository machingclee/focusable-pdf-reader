/**
 * The edit half of the note dialog: a Monaco pane holding the raw markdown.
 *
 * Ported from the shell-script-manager project's `MarkdownCodeEditor`. The
 * differences are the props it no longer needs (there is no second scroll
 * container to restore here, since the dialog mounts fresh each time) and
 * `automaticLayout`: the dialog switches the pane between 0-width, half-width
 * and full-width as the user changes mode, and without it Monaco would keep
 * painting at whatever size it had when it mounted.
 */
import Editor from "@monaco-editor/react";
import type { editor as monacoEditor } from "monaco-editor";
import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import { PAGE_EDITOR_THEME, installMonaco, type MonacoEditor } from "./monaco";
import { editorThemeClassName } from "./editorThemeCss";
import { installMonacoMarkdownBehaviours } from "./monacoMarkdown";

// Side effect: points @monaco-editor/react at the local Monaco and installs the
// editor worker. Must happen before the first <Editor /> mounts.
installMonaco();

/**
 * The face the app writes markdown in, unless its host says otherwise.
 *
 * A code face for source: the markers of markdown line up under each other, and an
 * indent is a column rather than a guess. A pane standing on a *page* is the one
 * exception, because there the pane is the writing rather than a document about it
 * (`fontFamily` below).
 */
export const EDITOR_FONT_FAMILY =
  '"Fira code", "Fira Mono", Consolas, Menlo, Courier, monospace';

export type MarkdownCodeEditorProps = {
  content: string;
  fontSize: number;
  /** Populated with the editor instance after mount. */
  editorRef: RefObject<MonacoEditor | null>;
  onChange: (value: string) => void;
  /** Double-click a line: scroll the preview to the matching block. */
  onRevealInPreview?: (lineNumber: number) => void;
  /**
   * Start with the caret at the end of the text instead of at the top.
   *
   * The popup opens on a note being written from scratch, so the caret at the
   * top is right there; a card opens on a note that already exists and is being
   * added to, so its caret belongs where the writing stopped.
   */
  caretAtEnd?: boolean;
  /**
   * Focus the field when it is created. The card's editor is created while the
   * notes are opening, off-screen, and must not take the caret then.
   */
  autofocus?: boolean;
  /**
   * Which theme this box wears: the popup's by default; a card passes its own, because
   * its surface is paper-green and the popup's neutral grey reads as a hole punched in
   * it.
   *
   * It reaches Monaco as CSS, not as a theme switch. Monaco has one theme for the whole
   * page, so this pane is wrapped in a class named for the theme and `editorThemeCss.ts`
   * writes that theme's colours — surfaces and ink — scoped to it. Opening this editor
   * therefore repaints nothing else, and another editor opening repaints nothing here.
   */
  theme?: string;
  /**
   * The height the text needs, reported on mount and whenever it changes.
   *
   * Monaco fills whatever box it is given and scrolls inside it, so a card that has
   * to grow with its note cannot learn this from CSS — `getContentHeight()` is the
   * only source of it, and `onDidContentSizeChange` is what keeps it current as lines
   * are added, removed and wrapped.
   */
  onContentHeightChange?: (height: number) => void;
  /**
   * The pane's inner padding, in CSS px.
   *
   * The popup's 16px is the room a document wants at its edges. An editor that stands
   * on a page and replaces a run of words needs almost none: its first line has to
   * land where the writing's first line was, and every pixel above it would read as
   * the text having been pushed down by the field around it.
   */
  padding?: number;
  /**
   * The line spacing, in CSS px. Absent, it is the pane's own 1.5 × `fontSize`.
   *
   * An editor that replaces a run of words sets this to the leading those words were
   * drawn at: a different one would respace the paragraph in the instant the editor
   * opened, which is exactly the jump the inline editor exists to avoid.
   */
  lineHeight?: number;
  /**
   * The face the pane draws in. Absent, the pane's own code face.
   *
   * An editor that stands on a page is not a code pane: it is the writing itself, made
   * writable, and the writing is drawn in the app's own face. A source pane in a
   * monospace face at the writing's own *size* still reads at a different size — the
   * monospace face is taller on its lower case and wider on its stems, so the same
   * pixel em is a visibly bigger word. The face travels with the size for that reason
   * (`AnnotationCodeEditor`, `"paper"`).
   */
  fontFamily?: string;
  /**
   * What a screen reader calls this field.
   *
   * Absent, Monaco's own name stands ("Editor content"), which says nothing about what
   * is being written. A pane that replaced a labelled field — an annotation's, say —
   * passes the name that field had, so the swap does not cost the reader the label.
   */
  ariaLabel?: string;
};

export function MarkdownCodeEditor({
  content,
  fontSize,
  editorRef,
  onChange,
  onRevealInPreview,
  caretAtEnd = false,
  autofocus = true,
  theme = PAGE_EDITOR_THEME,
  onContentHeightChange,
  padding = 16,
  lineHeight,
  fontFamily = EDITOR_FONT_FAMILY,
  ariaLabel,
}: MarkdownCodeEditorProps) {
  // Stable ref so the onMount callback (which captures once) always calls the
  // latest handler.
  const revealRef = useRef(onRevealInPreview);
  revealRef.current = onRevealInPreview;
  const autofocusRef = useRef(autofocus);
  autofocusRef.current = autofocus;
  const caretAtEndRef = useRef(caretAtEnd);
  caretAtEndRef.current = caretAtEnd;
  /** Same, for the height report: the subscription is made once, at mount. */
  const heightRef = useRef(onContentHeightChange);
  heightRef.current = onContentHeightChange;
  const contentSizeSub = useRef<{ dispose: () => void } | null>(null);

  useEffect(
    () => () => {
      contentSizeSub.current?.dispose();
      contentSizeSub.current = null;
    },
    [],
  );

  /* No theme is held for this editor's life any more, and none is switched: `theme`
     names the class on the wrapper below, and `editorThemeCss.ts` has already written
     that theme's colours against it. Monaco itself wears `PAGE_EDITOR_THEME` for
     good, which is what lets two panes with two themes stand on the page at once. */

  const handleChange = useCallback(
    (value?: string) => onChange(value ?? ""),
    [onChange],
  );

  const handleMount = useCallback(
    (editor: MonacoEditor) => {
      editorRef.current = editor;
      // The popup exists to be typed into, so the caret starts in the editor
      // rather than behind the modal with nothing focused. A card editor that is
      // only warming up off-screen passes autofocus false.
      if (autofocusRef.current) {
        editor.focus();
        /* …and once more when the frame that created this pane has finished.
           `focus()` is the right moment to ask for the caret but not always the
           moment it arrives: a pane created by the press that opened it is created
           in the middle of that press, while another field — the notes column's
           card editor, moved off-screen rather than unmounted — may still be
           letting the caret go, and a caret taken in one dispatch can be taken back
           by the next. Asking again, only while the pane still does not hold it, is
           what makes the editor that opens the editor that is typed into; a reader
           who has moved on in the meantime is not overruled, because the question is
           Monaco's own focus and not "did anyone click". */
        requestAnimationFrame(() => {
          if (!editor.hasTextFocus()) editor.focus();
        });
      }
      installMonacoMarkdownBehaviours(editor, {
        // No preview to reveal into when the pane is embedded on its own.
        onDoubleClickLine: (line) => revealRef.current?.(line),
      });
      if (heightRef.current) {
        const report = () => heightRef.current?.(editor.getContentHeight());
        report();
        contentSizeSub.current?.dispose();
        contentSizeSub.current = editor.onDidContentSizeChange((event) => {
          // Only the height: a width change is the layout's business, and reporting
          // it would resize the box on every window drag.
          if (event.contentHeightChanged) report();
        });
      }
      if (caretAtEndRef.current) {
        const model = editor.getModel();
        if (model) {
          const lastLine = model.getLineCount();
          editor.setPosition({ lineNumber: lastLine, column: model.getLineMaxColumn(lastLine) });
          editor.revealPositionInCenterIfOutsideViewport({
            lineNumber: lastLine,
            column: model.getLineMaxColumn(lastLine),
          });
        }
      }
    },
    [editorRef],
  );

  /* The options object must keep its identity between renders.
     `@monaco-editor/react` re-applies it whenever the prop changes by reference, and
     `editor.updateOptions()` re-runs Monaco's layout — so an inline literal here meant
     every keystroke (and every height report) asked the editor to re-lay-out and
     repaint itself, which is the flash that came with each new line. Only `fontSize`,
     `lineHeight`, `fontFamily` and `padding` are real inputs; everything else is a
     constant. */
  const options = useMemo<monacoEditor.IStandaloneEditorConstructionOptions>(
    () => ({
      fontSize,
      lineHeight: lineHeight ?? Math.round(fontSize * 1.5),
      fontFamily,
      wordWrap: "on",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderWhitespace: "none",
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: {
        vertical: "auto",
        horizontal: "hidden",
        // Half of Monaco's default 14px vertical / 12px horizontal sizes.
        verticalScrollbarSize: 7,
        verticalSliderSize: 7,
        horizontalScrollbarSize: 6,
        horizontalSliderSize: 6,
      },
      // Kept in step with `.md-preview`'s top padding in markdown.css: the
      // editor and preview should begin their text at the same height.
      padding: { top: padding, bottom: padding },
      lineNumbers: "off",
      glyphMargin: false,
      folding: false,
      tabSize: 2,
      insertSpaces: true,
      detectIndentation: false,
      contextmenu: false,
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      wordBasedSuggestions: "off",
      parameterHints: { enabled: false },
      automaticLayout: true,
      // Disable Monaco's custom accessibility textarea input path so that
      // CJK IME composition (e.g. 倉頡) is handled natively by the browser —
      // prevents the double-text duplication bug.
      accessibilitySupport: "off",
      ariaLabel,
    }),
    [fontSize, lineHeight, fontFamily, padding, ariaLabel],
  );

  return (
    <div className={`md-editor-pane ${editorThemeClassName(theme)}`}>
      <Editor
        height="100%"
        defaultLanguage="markdown"
        value={content}
        // The page's theme, always: this is the one Monaco has on, and the pane's own
        // colours are the class above. Passing `theme` here would switch the page.
        theme={PAGE_EDITOR_THEME}
        onMount={handleMount}
        onChange={handleChange}
        options={options}
        loading={null}
      />
    </div>
  );
}
