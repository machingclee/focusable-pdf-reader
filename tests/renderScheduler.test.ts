/**
 * Who is allowed to draw, and in what order.
 *
 * The scheduler exists to keep the main thread free while the reader is moving the page
 * area — pdf.js draws on the main thread in 15 ms slices, and a tile the scroll is waiting
 * for cannot be painted in what is left. So the two properties worth pinning down are the
 * ones that do that: far work stands down until the scroll has been quiet for a while, and
 * only one canvas render runs at a time. The rest is ordering, which is what decides
 * whether the page about to be seen is the one painted first.
 *
 * The clock and the timers are injected for exactly this: the module has no React, no DOM
 * and no timer of its own, so a test can say "200 ms passed" without waiting.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { createRenderScheduler, type RenderScheduler, type RenderToken } from "../src/renderScheduler";

type Harness = {
  scheduler: RenderScheduler;
  /** Let the pending promise callbacks run. */
  flush: () => Promise<void>;
  advance: (ms: number) => Promise<void>;
  now: () => number;
};

function harness(options: { idleMs?: number; maxCanvas?: number } = {}): Harness {
  let clock = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextTimer = 1;

  const scheduler = createRenderScheduler({
    now: () => clock,
    schedule: (run, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: clock + ms, run });
      return id;
    },
    clear: (handle) => {
      timers.delete(handle);
    },
    idleMs: options.idleMs ?? 150,
    maxCanvas: options.maxCanvas ?? 1,
  });

  const flush = async () => {
    // A settle resolves a promise, whose continuations may queue more work.
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  const advance = async (ms: number) => {
    const target = clock + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = due[1].at;
      due[1].run();
      await flush();
    }
    clock = target;
    await flush();
  };

  return { scheduler, flush, advance, now: () => clock };
}

/** A token plus the release function the scheduler handed back, once it runs. */
function job(scheduler: RenderScheduler, priority: number, kind: "canvas" | "layer" | "thumb" = "canvas") {
  const token: RenderToken = { cancelled: false };
  const started: { release: (() => void) | null } = { release: null };
  const waiting = scheduler.acquire(kind, () => priority, token).then((release) => {
    started.release = release;
    return release;
  });
  return { token, started, waiting };
}

describe("renderScheduler", () => {
  let bed: Harness;

  beforeEach(() => {
    bed = harness();
  });

  test("canvas renders run one at a time, and the next starts on release", async () => {
    // pdf.js draws a page on the main thread in slices; two at once is two slices of every
    // frame taken from the paint the scroll is waiting for.
    const first = job(bed.scheduler, 1);
    const second = job(bed.scheduler, 2);
    await bed.flush();
    expect(first.started.release).not.toBeNull();
    expect(second.started.release).toBeNull();
    expect(bed.scheduler.stats().runningCanvas).toBe(1);

    first.started.release?.();
    await bed.flush();
    expect(second.started.release).not.toBeNull();
    expect(bed.scheduler.stats().runningCanvas).toBe(1);
  });

  test("far work waits for the scroll to go quiet, and a page in the band does not", async () => {
    // This is the whole fix: while the reader is scrolling, only what is being looked at
    // may draw, so the tiles the scroll needs can be painted.
    bed.scheduler.noteScroll();
    const far = job(bed.scheduler, 7);
    const near = job(bed.scheduler, -2);
    await bed.flush();
    expect(near.started.release).not.toBeNull();
    expect(far.started.release).toBeNull();

    near.started.release?.();
    await bed.flush();
    expect(far.started.release).toBeNull();

    await bed.advance(150);
    expect(far.started.release).not.toBeNull();
  });

  test("queued work starts nearest first", async () => {
    const order: string[] = [];
    bed.scheduler.noteScroll();
    for (const [name, priority] of [["far", 9], ["near", 5], ["nearest", 2]] as const) {
      void bed.scheduler.acquire("canvas", () => priority, { cancelled: false }).then((release) => {
        order.push(name);
        release();
      });
    }
    await bed.advance(200);
    expect(order).toEqual(["nearest", "near", "far"]);
  });

  test("the reading page re-sorts work that is already queued", async () => {
    // A priority is a question, not a number: the render that was four pages away is the
    // nearest one the moment the reader gets there, and the queue is re-sorted to say so.
    bed.scheduler.setReadingPage(10);
    bed.scheduler.noteScroll();
    const started: string[] = [];
    const queue = (page: number) => {
      void bed.scheduler
        .acquire("canvas", () => bed.scheduler.distanceFromReader(page), { cancelled: false })
        .then((release) => {
          started.push(`page ${page}`);
          release();
        });
    };
    queue(30);
    queue(40);
    await bed.flush();
    // Neither may start while the page area is still moving.
    expect(started).toEqual([]);

    bed.scheduler.setReadingPage(40);
    await bed.advance(200);
    expect(started[0]).toBe("page 40");
  });

  test("a cancelled job never starts, and its waiter is let go", async () => {
    // Queued, not started: the reader is scrolling, so a far page has to wait.
    bed.scheduler.noteScroll();
    const pending = job(bed.scheduler, 1);
    await bed.flush();
    expect(pending.started.release).toBeNull();

    pending.token.cancelled = true;
    await bed.advance(200);
    // Settled, so a render effect's promise does not hang — but never started, and it
    // left nothing running or queued behind it.
    expect(pending.started.release).not.toBeNull();
    expect(bed.scheduler.stats().runningCanvas).toBe(0);
    expect(bed.scheduler.stats().queued).toBe(0);
  });

  test("a layer never runs beside a canvas render", async () => {
    // A text layer is thousands of inserted spans, which lays out everything below it —
    // it must not interleave with the render that layout is expensive for.
    const canvas = job(bed.scheduler, -2, "canvas");
    const layer = job(bed.scheduler, -1, "layer");
    await bed.flush();
    expect(canvas.started.release).not.toBeNull();
    expect(layer.started.release).toBeNull();

    canvas.started.release?.();
    await bed.flush();
    expect(layer.started.release).not.toBeNull();
  });

  test("thumbs are admitted last, and only when the scroll is quiet", async () => {
    bed.scheduler.noteScroll();
    const thumb = job(bed.scheduler, 2_000, "thumb");
    const page = job(bed.scheduler, 5, "canvas");
    await bed.advance(150);
    // Quiet by then: the far canvas first (lower priority), the thumb after it.
    expect(page.started.release).not.toBeNull();
    expect(thumb.started.release).toBeNull();
    page.started.release?.();
    await bed.flush();
    expect(thumb.started.release).not.toBeNull();
  });

  test("distance is measured from the page being read", async () => {
    bed.scheduler.setReadingPage(100);
    expect(bed.scheduler.distanceFromReader(104)).toBe(4);
    expect(bed.scheduler.readPage()).toBe(100);
    // A page number from another document is ignored rather than trusted.
    bed.scheduler.setReadingPage(0);
    expect(bed.scheduler.readPage()).toBe(100);
  });

  test("a frozen scheduler starts nothing, queued work included", async () => {
    // The B3 experiment: scroll over pages that are already painted with every render
    // frozen. If it still tears, the tear is about painting, not about the main thread.
    let frozen = true;
    const bed = createRenderScheduler({
      now: () => 0,
      schedule: () => 0,
      clear: () => {},
      frozen: () => frozen,
    });
    const token = { cancelled: false };
    let started = false;
    void bed.acquire("canvas", () => -2, token).then(() => {
      started = true;
    });
    await Promise.resolve();
    expect(started).toBe(false);
    frozen = false;
    bed.noteScroll();
    bed.setReadingPage(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBe(true);
  });

  test("two canvases are allowed when the scheduler is told to", async () => {
    // The plan's "try 2 if 1 starves": the cap is a number, not a law.
    bed = harness({ maxCanvas: 2 });
    const first = job(bed.scheduler, 1);
    const second = job(bed.scheduler, 2);
    await bed.flush();
    expect(first.started.release).not.toBeNull();
    expect(second.started.release).not.toBeNull();
    expect(bed.scheduler.stats().runningCanvas).toBe(2);
  });
});
