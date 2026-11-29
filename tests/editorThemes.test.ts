/**
 * One theme per box: the stylesheet, and the token names it is written against.
 *
 * Monaco keeps one theme for the whole page, so a box that wants another one is given
 * the difference as scoped CSS rather than a `setTheme` (`editorThemes.ts` explains
 * why). What has to hold is that the difference is *only* the difference — a colour the
 * two themes resolve alike must not be written, or the sheet grows to the size of a
 * theme and starts disagreeing with Monaco's own for no gain — and that the ink is
 * keyed by the id the page's theme handed out, because that is the id the editor's
 * markup carries.
 */
import { describe, expect, test } from "bun:test";
import {
  editorThemeClassName,
  markdownTokenTypes,
  perEditorThemeCss,
  type EditorPalette,
} from "../src/markdown/editorThemeCss";

const PAGE = "page-theme";
const CARD = "card-theme";

function palette(
  theme: string,
  vars: Record<string, string>,
  tokens: Record<number, string> = {},
): EditorPalette {
  return {
    theme,
    vars: new Map(Object.entries(vars)),
    tokens: new Map(Object.entries(tokens).map(([id, colour]) => [Number(id), colour])),
  };
}

describe("perEditorThemeCss", () => {
  test("a box is written as the difference from the page's theme", () => {
    const page = palette(PAGE, {
      "--vscode-editor-background": "#34343a",
      "--vscode-editor-foreground": "#ffffff",
      "--vscode-editorWidget-background": "#3e3e45",
    });
    const card = palette(CARD, {
      // The card's own surface, and the two colours it shares with the page.
      "--vscode-editor-background": "#b4ccb9",
      "--vscode-editor-foreground": "#ffffff",
      "--vscode-editorWidget-background": "#c4d9c9",
    });

    const css = perEditorThemeCss([page, card], PAGE);

    // The surface it changes, and only that: two identical colours are not written.
    expect(css).toContain("--vscode-editor-background: #b4ccb9;");
    expect(css).toContain("--vscode-editorWidget-background: #c4d9c9;");
    // Not *declared*: the two themes agree on it, so only its use as a variable below
    // (the composing textarea) may mention it.
    expect(css).not.toContain("--vscode-editor-foreground:");
    // Scoped to the box, and to the same three subjects Monaco declares its own
    // colour variables on.
    expect(css).toContain(`.${editorThemeClassName(CARD)} .monaco-editor,`);
    expect(css).toContain(`.${editorThemeClassName(CARD)} .monaco-component\n{`);
    // The page's own class is not written at all: it is what Monaco already paints.
    expect(css).not.toContain(editorThemeClassName(PAGE));
  });

  test("ink is written by the id the page's theme handed a token", () => {
    // The same token is id 7 on the page's theme and id 12 on the card's: the ids are
    // the theme's, so the rule has to carry the page's, and the colour the card's.
    const page = palette(PAGE, {}, { 7: "#d4d4d4", 8: "#569cd6" });
    const card = palette(CARD, {}, { 12: "#16241d", 7: "#16241d" });

    const css = perEditorThemeCss([page, card], PAGE);

    expect(css).toContain(`.${editorThemeClassName(CARD)} .mtk7 { color: #16241d; }`);
    // The card's own id 12 is not a class any markup carries while the page's theme is
    // on: what is written is keyed by the page's ids, never by the box's.
    expect(css).not.toContain(".mtk12");
    // An ink the page's theme already gives that id needs no rule.
    expect(css).not.toContain(".mtk8");
  });

  test("the colours Monaco bakes in rather than passing as variables are re-stated", () => {
    // The wash on the line the caret is on and the caret itself are written into the
    // page's stylesheet as literal colours when a theme is applied, so a box keeping
    // its own has to out-specify that rule: one class heavier, and the two halves of
    // the current-line pair told apart by which one matches rather than by weight.
    const page = palette(PAGE, {});
    const card = palette(CARD, {});
    const scope = `.${editorThemeClassName(CARD)}`;

    const css = perEditorThemeCss([page, card], PAGE);

    // The line the caret is on, and the same line unfocused — both read the box's own
    // variable, so nothing here has to be kept in step with the theme by hand.
    expect(css).toContain(`${scope} .monaco-editor.focused .view-overlays .current-line`);
    expect(css).toContain("var(--vscode-editor-lineHighlightBackground)");
    expect(css).toContain(`${scope} .monaco-editor:not(.focused) .view-overlays .current-line`);
    expect(css).toContain("var(--vscode-editor-inactiveLineHighlightBackground)");
    // The caret, which would otherwise stand on white paper in the chrome's grey.
    expect(css).toContain(`${scope} .monaco-editor .cursors-layer .cursor`);
    expect(css).toContain("var(--vscode-editorCursor-foreground)");
    // The run being composed: Monaco bakes the *page's* current-line colour onto that
    // textarea and writes the page's token colour into it inline, which is the dark
    // block with pale letters that a light box used to show. Both are the box's here.
    expect(css).toContain(`${scope} .monaco-editor .inputarea.ime-input {`);
    expect(css).toContain(
      `${scope} .monaco-editor .inputarea.ime-input { background-color: var(--vscode-editor-lineHighlightBackground) !important; color: var(--vscode-editor-foreground) !important; }`,
    );
    // The wash on the other occurrences of a selected word, at the half alpha Monaco
    // washes it at, and the rules under indentation.
    expect(css).toContain("var(--vscode-editor-selectionHighlightBackground) 50%");
    expect(css).toContain("--indent-color: var(--vscode-editorIndentGuide-background1)");
    // Weight is claimed outright: the rule being beaten is Monaco's own, in a stylesheet
    // this app does not write, so nothing here may depend on source order.
    expect(css).toContain("!important");
    // The page's own box is untouched by any of it.
    expect(css).not.toContain(editorThemeClassName(PAGE));
  });

  test("a box that wears the page's theme is written as nothing", () => {
    const page = palette(PAGE, { "--vscode-editor-background": "#34343a" }, { 1: "#ffffff" });
    expect(perEditorThemeCss([page], PAGE)).toBe("");
    expect(perEditorThemeCss([page, palette(PAGE, {}, {})], PAGE)).toBe("");
  });

  test("a sheet with no page theme to compare against is empty, not wrong", () => {
    // Nothing can be called a difference when the thing to differ from is missing;
    // writing every colour instead would paint boxes a theme they were not given.
    expect(perEditorThemeCss([palette(CARD, { "--vscode-editor-background": "#b4ccb9" })], PAGE)).toBe(
      "",
    );
    expect(perEditorThemeCss([], PAGE)).toBe("");
  });
});

describe("markdownTokenTypes", () => {
  test("token names are read out of a grammar, postfix and all", () => {
    const grammar = {
      tokenPostfix: ".md",
      tokenizer: {
        root: [
          [/^#+/, "keyword"],
          [/^>/, { token: "comment", next: "@quote" }],
          { include: "@linecontent" },
        ],
        linecontent: [[/\*/, ["emphasis", "@pop"]]],
      },
    };

    const types = markdownTokenTypes(grammar);

    expect(types).toContain("keyword.md");
    expect(types).toContain("comment.md");
    // A token reached through an array of actions is a token like any other.
    expect(types).toContain("emphasis.md");
    // Plain text: the paragraph the markdown is written in.
    expect(types).toContain("");
    // `@quote` and `@linecontent` are state names, not token names.
    expect(types.some((type) => type.startsWith("@"))).toBe(false);
  });

  test("the note grammar's own types are all there", () => {
    // The real grammar the editors tokenize with: a token name it uses and this list
    // does not carry is an ink rule that would never be written.
    const types = markdownTokenTypes();
    for (const type of ["", "keyword.md", "comment.md", "string.md", "string.link.md"]) {
      expect(types).toContain(type);
    }
  });

  test("a grammar with no postfix keeps its names as they are", () => {
    expect(markdownTokenTypes({ tokenizer: { root: [[/x/, "keyword"]] } })).toEqual([
      "",
      "keyword",
    ]);
  });
});
