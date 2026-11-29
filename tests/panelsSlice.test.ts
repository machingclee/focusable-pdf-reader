/**
 * The column's two requests from the page, and the difference between them.
 *
 * Both name one strip and both make its card wobble, so it matters that they are not
 * one field: a badge's click *finds* a card — it opens its folder and puts it on the
 * list's line — while a step in the scroll history has already put the column back
 * where the reader left it and must not scroll it again. These cases pin that they
 * stay two requests, that each is cleared by the column that answered it, and that two
 * steps onto the same note are two answers.
 */
import { describe, expect, test } from "bun:test";
import panelsReducer, {
  selectMarkedStrip,
  selectRevealStripId,
  stripMarked,
  stripRevealed,
  type PanelsState,
} from "../src/store/slices/panelsSlice";

/** The selectors read the app's root state; the reducer here works on its own slice. */
const reveal = (state: PanelsState) => selectRevealStripId({ panels: state });
const marked = (state: PanelsState) => selectMarkedStrip({ panels: state });

describe("panelsSlice", () => {
  test("starts with nothing asked of the column", () => {
    const state = panelsReducer(undefined, { type: "@@init" });
    expect(reveal(state)).toBeNull();
    expect(marked(state)).toBeNull();
  });

  test("a step's card is marked without being revealed", () => {
    const state = panelsReducer(undefined, stripMarked({ id: 12 }));
    expect(marked(state)?.id).toBe(12);
    // A reveal scrolls the list onto the card's line, which is the one thing a step
    // must not do with a place it has just restored.
    expect(reveal(state)).toBeNull();
    // ...and a step never places: the column's offset is part of the place.
    expect(marked(state)?.place).toBe(false);
  });

  test("a place with no column offset asks for the card to be placed as well", () => {
    expect(marked(panelsReducer(undefined, stripMarked({ id: 12, place: true })))?.place).toBe(true);
  });

  test("a badge's card is revealed without being marked", () => {
    const state = panelsReducer(undefined, stripRevealed(12));
    expect(reveal(state)).toBe(12);
    expect(marked(state)).toBeNull();
  });

  test("two steps onto the same note are two answers", () => {
    // The column keeps nothing between answers, so a request that carried only the id
    // would be the same value the second time: no field would change, no prop would
    // move, and the mark would only ever play once.
    const first = panelsReducer(undefined, stripMarked({ id: 12 }));
    const second = panelsReducer(first, stripMarked({ id: 12 }));
    expect(marked(second)?.id).toBe(12);
    expect(second.markedStrip?.seq).toBe(first.markedStrip!.seq + 1);
  });

  test("a place that names no strip drops the mark", () => {
    const state = panelsReducer(undefined, stripMarked({ id: null }));
    expect(marked(state)).toEqual({ id: null, place: false, seq: 1 });
  });

  test("the answer clears the request, so the same strip can be asked for again", () => {
    let state = panelsReducer(undefined, stripMarked({ id: 12 }));
    state = panelsReducer(state, stripMarked(null));
    expect(marked(state)).toBeNull();

    const askedAgain = panelsReducer(state, stripMarked({ id: 12 }));
    expect(marked(askedAgain)?.id).toBe(12);
  });
});
