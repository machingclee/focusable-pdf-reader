/**
 * KaTeX's stylesheet, with its fonts inside it, for the picture of a card.
 *
 * A note's math is KaTeX's own HTML — spans placed by KaTeX's own CSS, set in
 * KaTeX's own faces. Two things follow, and both are why this module exists:
 *
 * - The card is staged in a **shadow root**, so that the export's sheet cannot
 *   restyle the app and the app's sheet cannot restyle the card. Shadow roots do not
 *   inherit document stylesheets, so the KaTeX rules a card's math is laid out with
 *   have to be part of the card's own sheet — without them the math in the picture is
 *   the raw markup, formula and MathML both printed side by side.
 * - The picture is an SVG used as an image, and an SVG used as an image loads
 *   **nothing** from outside itself: every `url(fonts/…)` in this sheet would resolve
 *   to nothing and the glyphs would come out in a fallback face. So each `@font-face`
 *   is rewritten to carry its woff2 as a data URL, and the others (`woff`, `ttf` —
 *   what an engine falls back to when it cannot read woff2) are dropped with it.
 *
 * Done once per session, and only for a note that has math in it: twenty faces is a
 * few hundred kilobytes and a dozen round trips, and a note without a formula should
 * pay for neither.
 */
import katexCss from "katex/dist/katex.min.css?inline";

/**
 * One `@font-face` block of the minified sheet. The braces are what bound a block:
 * nothing inside one is ever another block.
 */
const FACE = /@font-face\{[^}]*\}/g;

/** The first woff2 a face offers, which is the one worth carrying. */
const WOFF2 = /url\((["']?)([^)"']+\.woff2[^)"']*)\1\)/;

/** The face's whole `src:` list, whatever formats it offers. */
const SOURCE = /src:[^;}]*/;

let inlined: Promise<string> | null = null;

/**
 * The sheet, ready to travel inside a card and into the picture made of it.
 *
 * A face that cannot be fetched is left exactly as it was, which is a wrong glyph
 * shape in a picture rather than a picture that cannot be made — and the same
 * promise answers for the rest of the session, so a failure is not retried on
 * every copy.
 */
export function katexCssForPicture(): Promise<string> {
  if (!inlined) inlined = inlineWoff2(katexCss).catch(() => katexCss);
  return inlined;
}

async function inlineWoff2(sheet: string): Promise<string> {
  const fonts = new Map<string, string>();
  const faces = [...sheet.matchAll(FACE)].map((match) => match[0]);
  if (faces.length === 0) return sheet;

  await Promise.all(
    faces.map(async (face) => {
      const source = WOFF2.exec(face)?.[2];
      if (!source || fonts.has(source)) return;
      try {
        // Relative to the window, because that is where Vite serves the file from:
        // a hashed asset in a build, a source path in development.
        const response = await fetch(new URL(source, window.location.href));
        if (!response.ok) return;
        fonts.set(source, dataUrl(await response.arrayBuffer(), "font/woff2"));
      } catch {
        // Left as it is; see the doc comment above.
      }
    }),
  );

  let out = "";
  let done = 0;
  for (const match of sheet.matchAll(FACE)) {
    out += sheet.slice(done, match.index);
    out += rewrite(match[0], fonts);
    done = match.index + match[0].length;
  }
  return out + sheet.slice(done);
}

/** One face, carrying its woff2 inline and offering nothing else. */
function rewrite(face: string, fonts: ReadonlyMap<string, string>): string {
  const source = WOFF2.exec(face)?.[2];
  const data = source ? fonts.get(source) : undefined;
  if (!data) return face;
  return face.replace(SOURCE, `src:url(${data}) format("woff2")`);
}

/** Bytes as a data URL. A font is not text, so this is base64 rather than `TextEncoder`. */
function dataUrl(bytes: ArrayBuffer, type: string): string {
  let binary = "";
  const view = new Uint8Array(bytes);
  // In chunks: `String.fromCharCode(...all)` over a megabyte of bytes overflows the
  // argument stack, and a font is small but the rule is the same one `noteImages.ts`
  // follows for the pictures it inlines.
  const chunk = 0x8000;
  for (let index = 0; index < view.length; index += chunk) {
    binary += String.fromCharCode(...view.subarray(index, index + chunk));
  }
  return `data:${type};base64,${btoa(binary)}`;
}
