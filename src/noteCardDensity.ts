/**
 * How many device pixels a note card's picture gets per CSS pixel.
 *
 * Kept apart from `noteCardPng.ts`, which is the half that owns a DOM, pdf.js and the
 * clipboard: this rule is arithmetic, and arithmetic that decides whether a picture
 * can be made at all is worth asserting without a browser. A card can be as tall as
 * its note, a canvas has a ceiling, and the two meet here.
 */

/**
 * Device pixels per CSS pixel in the picture.
 *
 * Two is what a pasted screenshot is expected to survive: a card pasted into a
 * document is read at its own size on a retina screen, and printed from there. One
 * pixel per CSS pixel was soft on both, three would double the file for a difference
 * no screenshot shows.
 */
export const PICTURE_DENSITY = 2;

/**
 * The tallest or widest picture the clipboard is given, in device pixels.
 *
 * A note is shown whole, so a long one makes a long card — and a canvas has a
 * ceiling. Past this the density drops towards one rather than the picture being cut,
 * because a note with a soft last paragraph is the note, and a note cut in half is
 * not.
 */
export const MAX_PICTURE_SIDE = 12000;

/**
 * The density a card of this size is painted at.
 *
 * One floor, one ceiling: never softer than 1:1, never sharper than 2:1, and never
 * past `MAX_PICTURE_SIDE` on its longer side. A card too tall for even 1:1 — a note of
 * tens of thousands of pixels, which would have to be pasted as several pictures
 * anyway — keeps the floor and takes its chances with the canvas limit.
 */
export function pictureDensity(cardWidth: number, cardHeight: number): number {
  return Math.max(
    1,
    Math.min(PICTURE_DENSITY, MAX_PICTURE_SIDE / Math.max(cardWidth, cardHeight)),
  );
}
