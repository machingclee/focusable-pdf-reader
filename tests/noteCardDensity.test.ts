/**
 * How big a card's picture is allowed to be.
 *
 * A card is as tall as its note and a canvas has a ceiling, so the density is what
 * gives way — and a picture that cannot be painted at all is the failure this rule
 * exists to avoid. Pure arithmetic, so it is asserted without a browser.
 */
import { describe, expect, test } from "bun:test";
import { MAX_PICTURE_SIDE, PICTURE_DENSITY, pictureDensity } from "../src/noteCardDensity";

describe("pictureDensity", () => {
  test("an ordinary card is painted at twice its size", () => {
    expect(pictureDensity(716, 900)).toBe(PICTURE_DENSITY);
  });

  test("a card exactly at the ceiling is still twice its size", () => {
    // 6000 × 2 is the last height that lands on the cap rather than under it.
    const density = pictureDensity(716, 6000);
    expect(density).toBe(PICTURE_DENSITY);
    expect(Math.round(6000 * density)).toBe(MAX_PICTURE_SIDE);
  });

  test("a long card gives up sharpness, not content", () => {
    // The picture is still the whole note: 9000 CSS px at the cap's density.
    const density = pictureDensity(716, 9000);
    expect(density).toBe(MAX_PICTURE_SIDE / 9000);
    expect(Math.round(9000 * density)).toBe(MAX_PICTURE_SIDE);
  });

  test("a very long card is never painted finer than 1:1 to fit", () => {
    // A note of 30 000 px is past squeezing: the floor wins and the card takes its
    // chances with the canvas, rather than the picture being cut.
    expect(pictureDensity(716, 30000)).toBe(1);
  });

  test("a wide card is capped by its width, not its height", () => {
    expect(pictureDensity(13000, 100)).toBe(1);
  });
});
