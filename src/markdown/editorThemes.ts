/**
 * One theme per box, on an editor that keeps one theme for the page.
 *
 * `monaco.editor.setTheme` is the whole page's, not one editor's: a theme is a
 * stylesheet Monaco writes once, and it paints every editor on the page from it. Two
 * editors that want different themes therefore cannot both have their way — opening
 * the box a new pin is written in repainted the card's editor grey, and the card's
 * editor opening repainted the popup's — however carefully the two were ranked
 * (`editorThemeHold.ts`, which this replaces: there is no order that makes one theme
 * two).
 *
 * But a theme resolves into two kinds of thing, and only one of them has to be shared:
 *
 * - **Surfaces** are CSS custom properties — `--vscode-editor-background` and the
 *   hundreds beside it — declared by a rule whose subject is the editor element
 *   itself. A declaration from a more specific selector (`.md-theme-card
 *   .monaco-editor`) wins on that element, so a box can carry its own surfaces
 *   without asking Monaco anything.
 * - **Ink** is `.mtkN { color }`, keyed by the colour *id* the theme handed a token,
 *   and those ids belong to the theme rather than to the token: the same markdown
 *   heading is `.mtk7` under one theme and `.mtk12` under another. A box can only be
 *   given its own ink if it overrides the ids the *page's* theme handed out.
 *
 * So this module gives the page one theme and never switches it again, and then, for
 * every box whose theme differs, writes down the difference as scoped CSS
 * (`editorThemeCss.ts`): the surfaces that theme resolves differently, and the ink for
 * each token, addressed by the id the page's theme uses for that same token. Nothing is
 * switched, so nothing leaks: a card and a pin's box can stand on screen together and
 * each wears its own colours.
 *
 * What is written is not guessed. Both halves are read back from Monaco itself — the
 * theme service resolves every registered colour id the way it would for its own
 * stylesheet, and a theme's own token theme resolves each token type to the colour it
 * would paint — so a box's colours are the colours it would have had if its theme had
 * been the page's.
 *
 * A box's **appearance** (`color-scheme`) stays the window's. It is the obvious thing to
 * give a light box too, and it buys nothing: the colours here are all painted by CSS,
 * while a `color-scheme` only changes what the platform draws for native pieces — the
 * selection fill over composing text, above all, which is wanted *less* in a light box,
 * not more.
 *
 * A token's **font style** is the one thing that cannot differ: it is a class Monaco puts
 * beside the colour (`.mtki`, `.mtkb`), and that class is decided by the page's theme for
 * every editor at once; nothing here can give one box an italic a page full of upright
 * ones does not have, so no theme should ask for one.
 */
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { IStandaloneThemeService } from "monaco-editor/editor/standalone/common/standaloneTheme.js";
import { Registry } from "monaco-editor/platform/registry/common/platform.js";
import { Extensions } from "monaco-editor/platform/theme/common/colorUtils.js";
import {
  markdownTokenTypes,
  perEditorThemeCss,
  type EditorPalette,
} from "./editorThemeCss";

/** The attribute the generated stylesheet is found by, so a second pass rewrites it. */
const STYLE_ATTRIBUTE = "data-editor-themes";

/**
 * Give the page one theme, and every box whose theme differs its own colours.
 *
 * Called once, from `installMonaco`, after the themes are defined and before the first
 * editor exists — nothing has painted yet, so there is no moment at which a box wears
 * the wrong colours. The page's theme is then never switched again; the only theme any
 * editor asks Monaco for is this one (`MarkdownCodeEditor` passes it, and nothing else
 * asks), which is what keeps the ids the written rules are keyed by where they are.
 *
 * If Monaco's own view of its themes cannot be reached — it is read through a corner
 * with no public API (see `monaco-internals.d.ts`) — nothing is written and every box
 * wears the page's theme. That is a worse-looking window and a working one, and it says
 * so in the console: a build that cannot theme its boxes should be noticed.
 *
 * It never throws. This runs while the editor chunk is being evaluated, so an exception
 * here would take the whole chunk down — no note editor, no annotation editor — over a
 * matter of colour. A window with the wrong palette is the failure this accepts.
 */
export function installEditorThemes(themeNames: readonly string[], pageTheme: string): void {
  try {
    writeEditorThemes(themeNames, pageTheme);
  } catch (cause) {
    console.error(
      "[monaco] Per-editor themes could not be built, so every editor wears the page's theme.",
      cause,
    );
  }
}

function writeEditorThemes(themeNames: readonly string[], pageTheme: string): void {
  const page = knownTheme(pageTheme);
  const palettes = page === null ? [null] : themeNames.map((theme) => readPalette(theme, page));
  if (palettes.some((palette) => palette === null)) {
    console.error(
      "[monaco] Monaco's themes could not be read, so every editor wears the page's theme.",
    );
    return;
  }
  const css = perEditorThemeCss(palettes as EditorPalette[], pageTheme);
  if (typeof document === "undefined") return;
  let style = document.querySelector<HTMLStyleElement>(`style[${STYLE_ATTRIBUTE}]`);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute(STYLE_ATTRIBUTE, "");
    document.head.appendChild(style);
  }
  style.textContent = css;
}

/**
 * One theme, as Monaco resolved it.
 *
 * `page` is the theme Monaco itself wears, whose ids are the ones the editor's markup
 * carries — the page's own palette among them, where the two ids are the same one.
 */
function readPalette(theme: string, page: ResolvedTheme): EditorPalette | null {
  const resolved = knownTheme(theme);
  if (!resolved) return null;

  // The colours a theme can name. An empty list is not a theme with no colours: it is
  // the registry not answering, which would leave a box with its own ink on the page's
  // surface — half a theme, and the unreadable half. Better the page's colours and the
  // console message.
  const ids = registeredColours();
  if (ids.length === 0) return null;

  const vars = new Map<string, string>();
  for (const { id } of ids) {
    // `true`: a colour the theme does not name is the registry's default *for that
    // theme's kind* — the light one for a light theme, the dark one for a dark theme —
    // which is exactly what Monaco resolves for its own stylesheet
    // (`_updateThemeOrColorMap`).
    const colour = resolved.getColor(id, true);
    if (colour) vars.set(`--vscode-${id.replace(/\./g, "-")}`, colour.toString());
  }

  const tokens = new Map<number, string>();
  const colourMap = resolved.tokenTheme.getColorMap();
  for (const type of markdownTokenTypes()) {
    // Two ids: the one this theme gives the token, and the one the page's theme gives
    // it. The colour is the first's — that is what this theme paints — and the class it
    // has to be written against is the second's, because that is the class the markup
    // carries while the page's theme is on.
    const id = foregroundIdOf(resolved.tokenTheme.match(0, type));
    const pageId = foregroundIdOf(page.tokenTheme.match(0, type));
    const colour = colourMap[id];
    // Two token types can share one id (a theme gives them one colour); the first
    // colour wins, because the markup has one class per id and cannot say which token it
    // was.
    if (colour && !tokens.has(pageId)) tokens.set(pageId, colour.toString());
  }

  return { theme, vars, tokens };
}

/**
 * The foreground a token's metadata names.
 *
 * `MetadataConsts` packs a token's font style, foreground and background into one
 * number: the foreground is nine bits from bit 15 up. Those ids are the ones
 * `generateTokensCSSForColorMap` writes `.mtkN` rules for, which is why this is the
 * number a scoped ink rule has to be keyed by.
 */
const FOREGROUND_MASK = 0xff8000;
const FOREGROUND_OFFSET = 15;
function foregroundIdOf(metadata: number): number {
  return (metadata & FOREGROUND_MASK) >>> FOREGROUND_OFFSET;
}

/** A theme as Monaco holds it: its colours resolved, and its token theme. */
type ResolvedTheme = {
  getColor(id: string, useDefault?: boolean): { toString(): string } | undefined;
  tokenTheme: {
    /** A token type's metadata, as the editor would encode it. */
    match(languageId: number, token: string): number;
    /** The colour each id stands for; index 0 is "no colour". */
    getColorMap(): readonly ({ toString(): string } | undefined)[];
  };
};

/**
 * One of the themes Monaco knows, by name.
 *
 * The service is reached through its own registry entry, which is the same instance
 * `monaco.editor.defineTheme` and `setTheme` write to, so what is read here is what the
 * page is painted with. `_knownThemes` is the one private field this app touches:
 * Monaco offers no way to ask a theme what it resolves a colour to.
 */
function knownTheme(theme: string): ResolvedTheme | null {
  try {
    const service = StandaloneServices.get(IStandaloneThemeService) as unknown as {
      _knownThemes?: Map<string, ResolvedTheme>;
    };
    return service?._knownThemes?.get(theme) ?? null;
  } catch {
    return null;
  }
}

/** The colour ids a theme can define, in the order Monaco declares them. */
function registeredColours(): { id: string }[] {
  try {
    return Registry.as<{ getColors(): { id: string }[] }>(Extensions.ColorContribution).getColors();
  } catch {
    return [];
  }
}
