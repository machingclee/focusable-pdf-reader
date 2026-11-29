/**
 * The notes column as a scroll mark remembers it, and as a step puts it back.
 *
 * Two failures are what these cases are about, because both are silent: a place read
 * off a column that was closed (a hidden box reports no offset) would step the reader
 * to the top of the list, and a place written past the end of a list that has got
 * shorter since would step them to a number the list never reached.
 */
import { describe, expect, test } from "bun:test";
import {
  NOTES_PLACE_SLACK_PX,
  notesPlaceChanged,
  notesPlaceOffset,
  notesPlaceSnapshot,
} from "../src/notesPlace";

describe("notesPlaceSnapshot", () => {
  test("a laid-out list records the offset it is resting at", () => {
    expect(notesPlaceSnapshot({ top: 480.4, viewportHeight: 700 })).toEqual({ top: 480 });
  });

  test("a closed column is no place at all", () => {
    // Hidden, not unmounted: the box still exists, with no layout and no offset. A
    // place of 0 would step the reader to the top of a list they never left.
    expect(notesPlaceSnapshot({ top: 0, viewportHeight: 0 })).toBeNull();
    expect(notesPlaceSnapshot({ top: 900, viewportHeight: 0 })).toBeNull();
  });

  test("an offset that is not a number is no place either", () => {
    expect(notesPlaceSnapshot({ top: Number.NaN, viewportHeight: 700 })).toBeNull();
  });

  test("a negative offset is flattened to the top", () => {
    // Some webviews report an elastic overscroll as a negative offset; the list is
    // at its top, and a mark must not carry the rubber band.
    expect(notesPlaceSnapshot({ top: -18, viewportHeight: 700 })).toEqual({ top: 0 });
  });
});

describe("notesPlaceOffset", () => {
  test("a place inside the list is written as it was recorded", () => {
    expect(notesPlaceOffset({ top: 480 }, 1200)).toBe(480);
  });

  test("a place past the end of a shorter list stops at the end", () => {
    // Notes can have been saved or deleted since the mark was taken; the offset it
    // names may no longer exist.
    expect(notesPlaceOffset({ top: 1400 }, 900)).toBe(900);
  });

  test("a place with no list to land in", () => {
    // No place, or a list with no scrollable range: nothing to write.
    expect(notesPlaceOffset(null, 900)).toBeNull();
    expect(notesPlaceOffset({ top: 400 }, 0)).toBe(0);
    expect(notesPlaceOffset({ top: 400 }, -30)).toBe(0);
    expect(notesPlaceOffset({ top: 400 }, Number.NaN)).toBe(0);
  });
});

describe("notesPlaceChanged", () => {
  test("a pixel is measurement noise, not a new place", () => {
    // The recorded side is whole pixels of a box that was laid out once; the live one
    // is a fractional offset of the box that is laid out now.
    expect(notesPlaceChanged({ top: 480 }, 480.6)).toBe(false);
    expect(notesPlaceChanged({ top: 480 }, 480 + NOTES_PLACE_SLACK_PX)).toBe(false);
  });

  test("a real move is worth writing down", () => {
    expect(notesPlaceChanged({ top: 480 }, 500)).toBe(true);
  });

  test("a place that has none is always worth writing", () => {
    expect(notesPlaceChanged(null, 0)).toBe(true);
  });

  test("an unreadable offset never rewrites a place", () => {
    expect(notesPlaceChanged({ top: 480 }, Number.NaN)).toBe(false);
  });
});
