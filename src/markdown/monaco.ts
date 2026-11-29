/**
 * Monaco boots once, from here.
 *
 * Three things have to happen before the first editor instance is created, which
 * is why this module is imported for its side effects by the editor component
 * rather than called from a React effect (an effect runs after Monaco has
 * already tried to spawn its worker):
 *
 * 1. `loader.config({ monaco })` points `@monaco-editor/react` at the copy in
 *    `node_modules`. Its default is a CDN — a packaged Tauri app has no network
 *    and offline dev would silently get two Monaco copies.
 * 2. `MonacoEnvironment.getWorker` gives the editor its worker. Notes are
 *    markdown, which has no language server, but the editor worker still backs
 *    things like find-all and diffing; without it the console fills with
 *    "You must define a function MonacoEnvironment.getWorker" and those degrade.
 * 3. The themes are defined, one of them is made the page's, and every box that
 *    wears another is given its colours as CSS (`installEditorThemes`, and the
 *    comment on `PAGE_EDITOR_THEME` for why a theme cannot simply be switched).
 *
 * Only the plain editor worker is wired: no JSON/CSS/TS language workers are
 * pulled in, so nothing language-specific ships in the bundle.
 */
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import { loader } from "@monaco-editor/react";
import { installEditorThemes } from "./editorThemes";

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment;
  }
}

let installed = false;

/**
 * The theme the note popup's editor wears.
 *
 * `vs-dark` paints its surface #1e1e1e, which reads as a hole rather than a field
 * against the app's surfaces, so this theme keeps `vs-dark`'s token colours
 * (`inherit: true`) and lifts the surfaces instead: the editor one step below the
 * dialog it sits in, the widgets and selection a step above it.
 *
 * The hex values are the CSS variables they mirror, repeated rather than read:
 * Monaco themes take colour strings, not custom properties.
 */
export const EDITOR_THEME = "pdf-focus-viewer";

/**
 * The theme the *card's* editor wears.
 *
 * A card is paper-green, and the editor inside it is that paper a step darker: bright
 * enough to keep the card's character, dark enough to read as a field written *in* the
 * card rather than the card itself. Because the surface is light, this theme inherits
 * from `vs` (the light base) rather than `vs-dark` — its token colours are the dark
 * ones a light surface needs, so the markdown reads instead of vanishing.
 *
 * The colours mirror `--notes-card-editor` and the two steps beside it in `App.css`;
 * Monaco takes colour strings and cannot read custom properties, so keep the pairs in
 * step.
 */
export const CARD_EDITOR_THEME = "pdf-focus-viewer-card";

/**
 * The theme a pin's inline editor wears: **no surface at all**.
 *
 * That editor stands on the *page*, where the writing being changed is already drawn on
 * paper. The white sheet under it belongs to the box that holds the pane (`App.css`),
 * not to the pane: a surface inside the editor would paint over that box's rounded
 * corners and hide the ring that marks the field, so the pane has to show the box
 * through. Its background is therefore fully transparent (`#00000000` — Monaco reads
 * the alpha of an eight-digit hex), and everything a light surface needs to stay
 * legible stays from `vs`: dark tokens, a blue caret and selection of the annotation's
 * own ink. `App.css` forces the same transparency on Monaco's backing layers, because
 * a colour written by the theme is not the same thing as a layer that paints nothing.
 */
export const ANNOTATION_EDITOR_THEME = "pdf-focus-viewer-annotation";

/**
 * The theme **Monaco itself** wears — the page's, not any one box's.
 *
 * Monaco has one theme for the whole page (a stylesheet it writes for all editors at
 * once), so the themes above cannot each be handed to it in turn: whichever was set
 * last would repaint every editor on screen, which is the bug the note card's green
 * used to lose to the box a pin is written in. Instead the page keeps this one theme
 * for good, and every box that wears another is given its colours by scoped CSS
 * (`editorThemes.ts`) — so the editors are genuinely independent, and no editor is
 * ever repainted because another one opened or closed.
 *
 * This is the chrome theme because two of the three boxes wear it (the popup and the
 * box a new pin is written in), so it is the one that costs nothing to be the page's;
 * and should the scoped rules ever fail, the writing surfaces are the ones left
 * looking right.
 */
export const PAGE_EDITOR_THEME = EDITOR_THEME;

const THEME_COLORS = {
  "editor.background": "#34343a",
  "editorGutter.background": "#34343a",
  "editor.lineHighlightBackground": "#3c3c43",
  "editor.selectionHighlightBackground": "#3f3f47",
  "editorWidget.background": "#3e3e45",
  "editorWidget.border": "#56565f",
  "scrollbarSlider.background": "#ffffff33",
  "scrollbarSlider.hoverBackground": "#ffffff4d",
  "scrollbarSlider.activeBackground": "#ffffff66",
};

/** The card's editor: the card green (#d2e4d7) taken down a step, still bright. */
const CARD_THEME_COLORS = {
  "editor.background": "#b4ccb9",
  "editorGutter.background": "#b4ccb9",
  "editor.lineHighlightBackground": "#c0d6c4",
  "editor.selectionHighlightBackground": "#9fbba8",
  "editorWidget.background": "#c4d9c9",
  "editorWidget.border": "#8ba394",
  // Dark, because the surface is light: light sliders on it would be invisible.
  "scrollbarSlider.background": "#00000026",
  "scrollbarSlider.hoverBackground": "#00000040",
  "scrollbarSlider.activeBackground": "#00000059",
};

/**
 * The annotation editor: every surface layer fully transparent, the ink the page's.
 *
 * `editor.background` and the gutter are `#00000000` rather than a colour close to
 * paper, because the paper is the page's own canvas and it changes under the editor
 * as the reader zooms. The rest is what has to exist *on* the writing: a caret, a
 * selection and a current-line wash in the annotation's blue (`ANNOTATION_INK` in
 * `annotation.ts`), so the reader can see where they are without a field being drawn.
 */
const ANNOTATION_THEME_COLORS = {
  "editor.background": "#00000000",
  "editorGutter.background": "#00000000",
  "editor.lineHighlightBackground": "#2f6fed14",
  "editor.lineHighlightBorder": "#00000000",
  "editor.selectionBackground": "#2f6fed33",
  "editor.inactiveSelectionBackground": "#2f6fed1f",
  "editor.selectionHighlightBackground": "#2f6fed26",
  "editorCursor.foreground": "#2f6fed",
  "editorWidget.background": "#ffffff",
  "editorWidget.border": "#2f6fed66",
  // Dark sliders: the paper is light, and a light one would not be seen on it.
  "scrollbarSlider.background": "#2f6fed33",
  "scrollbarSlider.hoverBackground": "#2f6fed4d",
  "scrollbarSlider.activeBackground": "#2f6fed66",
};

/** Idempotent: safe to touch from two components in the same tree. */
export function installMonaco(): typeof monaco {
  if (!installed) {
    installed = true;
    window.MonacoEnvironment = {
      getWorker: () => new EditorWorker(),
    };
    loader.config({ monaco });
    monaco.editor.defineTheme(EDITOR_THEME, {
      base: "vs-dark",
      inherit: true,
      rules: [],
      colors: THEME_COLORS,
    });
    monaco.editor.defineTheme(CARD_EDITOR_THEME, {
      // The light base: this surface is bright, so the tokens on it must be dark.
      base: "vs",
      inherit: true,
      // The base's own comment green is unreadable on a green surface, and it is the
      // one colour a green page cannot inherit. The rest of the light palette (blue
      // headings, dark red strings) already sits well on it.
      //
      // Only colours: a box is given its *colours* per box, while a font style is
      // Monaco's own class beside the colour (`.mtki`, `.mtkb`), which the page's
      // theme supplies for every editor at once (`editorThemes.ts`). The two styles
      // here are the page's own, which is why they are stated; a style it did not ask
      // for could not be added here.
      rules: [
        { token: "comment", foreground: "3f5a4c" },
        { token: "emphasis", fontStyle: "italic" },
        { token: "strong", fontStyle: "bold" },
      ],
      colors: CARD_THEME_COLORS,
    });
    monaco.editor.defineTheme(ANNOTATION_EDITOR_THEME, {
      // The light base, like the card's: the page the writing stands on is white.
      base: "vs",
      inherit: true,
      // The plain text is the annotation's own ink — the pin's blue, which is the ink
      // of the writing on every other surface — so the editor reads as the words it
      // replaced rather than as source code pasted onto the paper. The colour cannot be
      // read from CSS here (`--annotation-ink` in App.css); a theme takes strings.
      // Colours only, for the reason the card's theme gives: a font style is the page's.
      rules: [
        { token: "", foreground: "2f6fed" },
        { token: "comment", foreground: "3f5a4c" },
        { token: "emphasis", fontStyle: "italic" },
        { token: "strong", fontStyle: "bold" },
      ],
      colors: ANNOTATION_THEME_COLORS,
    });
    // The page's theme, chosen once. `installEditorThemes` then gives every box that
    // wears another one its own colours as scoped CSS, read back from Monaco's own
    // resolution of these definitions (`editorThemes.ts`), so no later `setTheme` is
    // ever needed — and none is made: a theme switch paints every editor on the page.
    monaco.editor.setTheme(PAGE_EDITOR_THEME);
    installEditorThemes(
      [EDITOR_THEME, CARD_EDITOR_THEME, ANNOTATION_EDITOR_THEME],
      PAGE_EDITOR_THEME,
    );
  }
  return monaco;
}

export type MonacoEditor = monaco.editor.IStandaloneCodeEditor;
