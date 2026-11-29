/**
 * The stylesheet that gives each box its own theme, and the token names it is keyed by.
 *
 * The reasoning is in `editorThemes.ts`, which reads Monaco's themes and hands them
 * here; this half knows only strings and maps, so it can be reasoned about (and
 * tested) without an editor.
 */
import { language as markdownLanguage } from "monaco-editor/languages/definitions/markdown/markdown.js";

/** The element a box's pane is wrapped in, and the class that says whose colours it wears. */
export function editorThemeClassName(theme: string): string {
  return `md-theme-${theme}`;
}

/**
 * Everything one theme says about the page, resolved.
 *
 * `vars` is keyed by the custom property Monaco would declare for a colour id
 * (`editor.background` → `--vscode-editor-background`), already resolved down to a
 * colour string; `tokens` is keyed by the page's own `.mtk` id, which is the id an
 * editor's markup carries whatever theme asked for it.
 */
export type EditorPalette = {
  theme: string;
  vars: ReadonlyMap<string, string>;
  tokens: ReadonlyMap<number, string>;
};

/** The subjects Monaco's own colour variables are declared on, in its own order. */
const EDITOR_SUBJECTS = [".monaco-editor", ".monaco-diff-editor", ".monaco-component"] as const;

/**
 * The colours Monaco writes into its own stylesheet as literals rather than handing them
 * out as variables.
 *
 * Almost everything a theme says reaches an editor as a custom property, which a box can
 * simply carry its own of. These do not: when a theme is applied they are baked into the
 * page's stylesheet as colours, so a box wearing another theme kept the *page's* — the
 * dark band that used to appear under the line a note card's caret was on
 * (`currentLineHighlight`), a chrome-grey caret standing on white paper (`viewCursors`),
 * the wash over the other occurrences of the text being selected (`highlightDecorations`,
 * which halves the theme's alpha), and the faint vertical rules under indentation
 * (`indentGuides`).
 *
 * Each is re-stated against the box's own variable, which the surfaces block has already
 * given it, so nothing here has to be kept in step with a theme by hand. The weight is
 * claimed outright (`!important`) because the rule being beaten is Monaco's own,
 * generated into a stylesheet this app does not write; the *subject* is still written as
 * the element it is about, so the two halves of the current-line pair are told apart by
 * which one matches rather than by weight.
 *
 * A theme that leaves one of these colours undefined has no variable for it, the
 * declaration drops, and Monaco's own rule stands — the page's colours, exactly as it was
 * before any of this.
 */
const BAKED_RULES: readonly { selector: string; declarations: readonly string[] }[] = [
  {
    // The line the caret is on, while the editor holds the focus…
    selector: ".monaco-editor.focused .view-overlays .current-line",
    declarations: ["background-color: var(--vscode-editor-lineHighlightBackground) !important"],
  },
  {
    // …and with the focus elsewhere. Its colour is the theme's `lineHighlightBackground`
    // unless the theme names one of its own (`editorInactiveLineHighlightBackground`).
    selector: ".monaco-editor:not(.focused) .view-overlays .current-line",
    declarations: [
      "background-color: var(--vscode-editor-inactiveLineHighlightBackground) !important",
    ],
  },
  {
    selector: ".monaco-editor .cursors-layer .cursor",
    declarations: [
      "background-color: var(--vscode-editorCursor-foreground) !important",
      "border-color: var(--vscode-editorCursor-foreground) !important",
    ],
  },
  {
    // Monaco washes these at half the theme's alpha; so does this, rather than making the
    // highlighting twice as heavy as every other surface's.
    selector: ".monaco-editor .selectionHighlight",
    declarations: [
      "background-color: color-mix(in srgb, var(--vscode-editor-selectionHighlightBackground) 50%, transparent) !important",
    ],
  },
  {
    /**
     * The run being composed, which Monaco draws in its own `<textarea>`.
     *
     * Two colours of the *page's* theme land on that element: a background Monaco bakes
     * in (`editorColorRegistry`: `editor.lineHighlightBackground`, or the editor's own
     * background when that is transparent), and the token colour it writes onto the
     * element **inline** while composing, which no plain rule can outrank. So a light
     * box showed the reader's half-typed Chinese as pale letters on a chrome-dark block
     * — the block was the dark theme's current-line colour, not a selection and not an
     * IME artefact, which is why nothing that hid the selection moved it.
     *
     * Both are put back to the box's own: the wash the caret sits on, and the ink the
     * box writes in. The composition then reads as the writing, with only the input
     * method's own underline left.
     */
    selector: ".monaco-editor .inputarea.ime-input",
    declarations: [
      "background-color: var(--vscode-editor-lineHighlightBackground) !important",
      "color: var(--vscode-editor-foreground) !important",
    ],
  },
  {
    // One custom property per level, cycled over six colours; the themes here name only
    // the first, which is what every level therefore wears.
    selector: ".monaco-editor .lines-content .core-guide-indent",
    declarations: [
      "--indent-color: var(--vscode-editorIndentGuide-background1) !important",
      "--indent-color-active: var(--vscode-editorIndentGuide-activeBackground1) !important",
    ],
  },
];

/**
 * The rules that give each box its theme, as one stylesheet.
 *
 * `pageTheme` is the theme Monaco itself wears (`editorThemes.ts`): it is the theme
 * every box already has, so nothing is written for it, and every other box is written
 * as the difference from it — a colour the two themes resolve alike needs no rule, and
 * leaving it out keeps the sheet the size of what actually differs.
 *
 * Ink can only be written for a token whose id the two themes give two colours: the
 * markup carries one class per id, so a token the page's theme cannot tell from
 * another cannot be told apart on the box either.
 *
 * A box must **not** declare a `color-scheme` of its own, however light its surface is.
 * It is the obvious thing to reach for, and it is wrong on WebKit: an editor that says
 * `color-scheme: light` has its IME composition drawn the way WebKit has drawn marked
 * text since it was a black-on-white page — a black block with pale glyphs and a blue
 * bar, in the middle of a green note. The window's `:root { color-scheme: dark }` is what
 * keeps composing text plain, so the appearance stays the window's, not the box's.
 */
export function perEditorThemeCss(
  palettes: readonly EditorPalette[],
  pageTheme: string,
): string {
  const page = palettes.find((palette) => palette.theme === pageTheme);
  if (!page) return "";

  const blocks: string[] = [];
  for (const palette of palettes) {
    if (palette.theme === pageTheme) continue;
    const scope = `.${editorThemeClassName(palette.theme)}`;

    const surfaces = [...palette.vars].filter(([name, colour]) => page.vars.get(name) !== colour);
    if (surfaces.length > 0) {
      blocks.push(
        [
          EDITOR_SUBJECTS.map((subject) => `${scope} ${subject}`).join(",\n"),
          "{",
          ...surfaces.map(([name, colour]) => `  ${name}: ${colour};`),
          "}",
        ].join("\n"),
      );
    }

    // Ink is keyed by the *page's* id for the token: that is the class the editor's
    // markup carries while the page's theme is the one Monaco has on. An id the page's
    // theme never hands out is no class at all, so it is not written.
    const ink = [...palette.tokens].filter(
      ([id, colour]) => page.tokens.has(id) && page.tokens.get(id) !== colour,
    );
    if (ink.length > 0) {
      blocks.push(ink.map(([id, colour]) => `${scope} .mtk${id} { color: ${colour}; }`).join("\n"));
    }

    // The colours Monaco bakes in rather than passing as variables: always re-stated,
    // because "does this differ" is not a question the box's palette can answer — the
    // declaration reads the variable, whatever it turned out to be.
    blocks.push(
      ...BAKED_RULES.map(
        ({ selector, declarations }) =>
          `${scope} ${selector} { ${declarations.join("; ")}; }`,
      ),
    );
  }
  return blocks.join("\n");
}

/**
 * Every token type the note grammar can paint, postfix and all (`keyword.md`).
 *
 * A token type is the only name a theme knows a colour by, so this list is the only way
 * to ask "what colour would this theme give the words this token draws". It is walked
 * out of the grammar rather than listed because the grammar is Monaco's own markdown
 * definition, which `monacoMarkdown.ts` then edits — and every edit there has to be
 * looked at here, because a rule that paints a token this list does not name keeps the
 * page's ink. (`NOTE_REFERENCE_RULE`, the one rule the app adds, paints plain text,
 * which the list always carries as `""`.)
 *
 * Strings that are not token names — `@pop`, `$1`, the postfix on its own — are
 * collected too, and it does not matter: a name no theme has a rule for resolves to
 * that theme's default, every theme answers the same for it, and no rule is written.
 */
export function markdownTokenTypes(grammar: unknown = markdownLanguage): string[] {
  const names = new Set<string>();
  collectStrings(grammar, names);
  const postfix = tokenPostfixOf(grammar);
  const types = new Set<string>();
  // Plain text is the token type `""`, and the one every theme has an answer for: it is
  // the paragraph the markdown is written in.
  types.add("");
  for (const name of names) {
    if (name === "" || name.startsWith("@")) continue;
    types.add(`${name}${postfix}`);
  }
  return [...types].sort();
}

function collectStrings(node: unknown, into: Set<string>, seen = new Set<unknown>()): void {
  if (typeof node === "string") {
    into.add(node);
    return;
  }
  if (node === null || typeof node !== "object" || node instanceof RegExp) return;
  // A grammar is a tree of arrays and objects, and one state can be reached twice;
  // walking a shared state once is enough, and a cycle would never end.
  if (seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) collectStrings(child, into, seen);
    return;
  }
  for (const child of Object.values(node)) collectStrings(child, into, seen);
}

/** The string Monarch appends to every token name of a grammar (`".md"`). */
function tokenPostfixOf(grammar: unknown): string {
  const postfix = (grammar as { tokenPostfix?: unknown } | null)?.tokenPostfix;
  return typeof postfix === "string" ? postfix : "";
}
