import { describe, expect, test } from "bun:test";
import {
  WHEEL_CADENCE_FORGET_MS,
  WHEEL_SETTLE_MAX_MS,
  WHEEL_SETTLE_MIN_MS,
  wheelGapSince,
  wheelSettle,
} from "../src/wheelCadence";

describe("wheelSettle", () => {
  test("a lone notch waits the floor and no longer", () => {
    // The reader turned the wheel once. Nothing says another notch is coming, so
    // there is nothing to wait for beyond the shortest quiet that is definitely idle.
    expect(wheelSettle(0)).toBe(WHEEL_SETTLE_MIN_MS);
  });

  test("the wait is twice the gap the notches are arriving at", () => {
    expect(wheelSettle(40)).toBe(80);
    expect(wheelSettle(90)).toBe(180);
  });

  test("a fast spin still groups, because the wait outruns its own gaps", () => {
    // The property that matters: every notch arrives before the timer that would
    // end the burst, so the spin stays one burst and one commit.
    for (const gap of [16, 40, 70, 120]) {
      expect(wheelSettle(gap)).toBeGreaterThan(gap);
    }
  });

  test("a slow spin is capped rather than waiting forever", () => {
    // A deliberate turn is still a burst, but the reader should not be left looking
    // at a stretched page while they decide to turn again.
    expect(wheelSettle(500)).toBe(WHEEL_SETTLE_MAX_MS);
    expect(wheelSettle(10_000)).toBe(WHEEL_SETTLE_MAX_MS);
  });

  test("an unusable gap falls back to the floor", () => {
    expect(wheelSettle(-20)).toBe(WHEEL_SETTLE_MIN_MS);
    expect(wheelSettle(Number.NaN)).toBe(WHEEL_SETTLE_MIN_MS);
    expect(wheelSettle(Number.POSITIVE_INFINITY)).toBe(WHEEL_SETTLE_MIN_MS);
  });
});

describe("wheelGapSince", () => {
  test("the first notch of a spin has no gap to report", () => {
    // Nothing has spoken yet, so there is no rhythm to size a wait from.
    expect(wheelGapSince(5_000, 0)).toBe(0);
  });

  test("a notch inside the same spin reports its gap", () => {
    expect(wheelGapSince(5_100, 5_060)).toBe(40);
  });

  test("a pause long enough to be a new spin forgets the old rhythm", () => {
    // Otherwise a single notch turned ten seconds later would wait on the cadence
    // of a spin the reader has long finished.
    expect(wheelGapSince(5_000 + WHEEL_CADENCE_FORGET_MS, 5_000)).toBe(0);
    expect(wheelGapSince(5_000 + WHEEL_CADENCE_FORGET_MS - 1, 5_000)).toBe(
      WHEEL_CADENCE_FORGET_MS - 1,
    );
  });

  test("a clock that went backwards reports no gap rather than a negative one", () => {
    expect(wheelGapSince(4_900, 5_000)).toBe(0);
  });
});
