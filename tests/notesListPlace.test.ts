/**
 * Where one document's notes list was left, as the Dashboard's remount reads it back.
 *
 * Two silent failures are what these cases are about. A memory that answered the wrong
 * document's folds would open someone else's folders, and one that handed back the set
 * it keeps would let a list's fold rewrite the history it was read from. And an offset
 * written back past the end of a list that has since got shorter would put the reader
 * somewhere the list cannot go — the same clamp `notesPlaceOffset` gives a scroll mark.
 */
import { describe, expect, test } from "bun:test";
import {
  forgetNotesListPlace,
  rememberedListTop,
  rememberedOpenGroups,
  rememberListTop,
  rememberOpenGroups,
  restoreListTop,
} from "../src/notesListPlace";

/**
 * Ids in the thousands: the module keeps one map for the life of the test run, and a
 * case must not read another one's place.
 */
let nextId = 1000;

describe("the folds of one document's list", () => {
  test("a document nobody has opened answers the list's own default", () => {
    // Every group closed, which is what an empty set means to `folderCollapse.ts`.
    expect(rememberedOpenGroups(nextId++)).toEqual(new Set());
  });

  test("the folds are remembered on their own, per document", () => {
    const first = nextId++;
    const second = nextId++;
    rememberOpenGroups(first, new Set([7, null]));
    rememberOpenGroups(second, new Set([9]));

    expect(rememberedOpenGroups(first)).toEqual(new Set([7, null]));
    expect(rememberedOpenGroups(second)).toEqual(new Set([9]));
  });

  test("the unfiled group is a fold like any other", () => {
    const document = nextId++;
    rememberOpenGroups(document, new Set([null]));
    expect(rememberedOpenGroups(document).has(null)).toBe(true);
  });

  test("remembering no folds at all is remembered as none", () => {
    const document = nextId++;
    rememberOpenGroups(document, new Set([3]));
    rememberOpenGroups(document, new Set());
    expect(rememberedOpenGroups(document).size).toBe(0);
  });

  test("the answered set is a copy, so a list's fold cannot rewrite the memory", () => {
    const document = nextId++;
    rememberOpenGroups(document, new Set([4]));

    // The list mutates what it was handed, as a board's toggle might.
    const handed = rememberedOpenGroups(document);
    handed.add(5);
    expect(rememberedOpenGroups(document)).toEqual(new Set([4]));
  });

  test("the remembered set is a copy, so the caller's later edits are not the memory's", () => {
    const document = nextId++;
    const source = new Set<number | null>([6]);
    rememberOpenGroups(document, source);
    source.add(8);
    expect(rememberedOpenGroups(document)).toEqual(new Set([6]));
  });
});

describe("where one document's list stands", () => {
  test("a document nobody has scrolled answers the top", () => {
    expect(rememberedListTop(nextId++)).toBe(0);
  });

  test("the offset is kept in the whole pixels a scroller is written in", () => {
    const document = nextId++;
    rememberListTop(document, 480.4);
    expect(rememberedListTop(document)).toBe(480);
  });

  test("an elastic overscroll is flattened to the top, not kept as a place above it", () => {
    const document = nextId++;
    rememberListTop(document, -18);
    expect(rememberedListTop(document)).toBe(0);
  });

  test("an offset that is not a number is not a place", () => {
    const document = nextId++;
    rememberListTop(document, 300);
    rememberListTop(document, Number.NaN);
    rememberListTop(document, Number.POSITIVE_INFINITY);
    // The last real place stands: a broken reading does not drag the list to the top.
    expect(rememberedListTop(document)).toBe(300);
  });

  test("the offset is per document too", () => {
    const first = nextId++;
    const second = nextId++;
    rememberListTop(first, 120);
    rememberListTop(second, 640);
    expect(rememberedListTop(first)).toBe(120);
    expect(rememberedListTop(second)).toBe(640);
  });
});

describe("restoreListTop", () => {
  test("a place inside the list is written as it was left", () => {
    expect(restoreListTop(480, 1200)).toBe(480);
  });

  test("a place past the end of a list that got shorter stops at the end", () => {
    // Notes can have been saved or deleted since the offset was taken.
    expect(restoreListTop(1400, 900)).toBe(900);
  });

  test("a list that does not scroll answers the top", () => {
    expect(restoreListTop(400, 0)).toBe(0);
    expect(restoreListTop(400, -30)).toBe(0);
    expect(restoreListTop(400, Number.NaN)).toBe(0);
  });

  test("a place that is not a number answers the top rather than the end", () => {
    expect(restoreListTop(Number.NaN, 900)).toBe(0);
  });

  test("both ends are whole pixels, as the scroller reports them", () => {
    expect(restoreListTop(480.6, 900.4)).toBe(481);
  });
});

describe("forgetting a document", () => {
  test("both halves of its place go with it", () => {
    const document = nextId++;
    rememberOpenGroups(document, new Set([2]));
    rememberListTop(document, 500);

    forgetNotesListPlace(document);

    // A row that is gone starts a new document's list when it comes back, not one
    // standing halfway down a list nobody has read for weeks.
    expect(rememberedOpenGroups(document)).toEqual(new Set());
    expect(rememberedListTop(document)).toBe(0);
  });

  test("the other documents keep theirs", () => {
    const deleted = nextId++;
    const kept = nextId++;
    rememberOpenGroups(kept, new Set([1]));
    rememberListTop(kept, 200);

    forgetNotesListPlace(deleted);

    expect(rememberedOpenGroups(kept)).toEqual(new Set([1]));
    expect(rememberedListTop(kept)).toBe(200);
  });
});
