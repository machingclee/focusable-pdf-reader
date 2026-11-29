import { describe, expect, mock, test } from "bun:test";
import type { PDFDocumentProxy } from "pdfjs-dist";

/**
 * `notesPreview` imports `./pdf`, which pulls pdf.js's worker through Vite's
 * `?url` — an import the test runner cannot resolve. Nothing here needs a real
 * document: the question is only whether the painter agrees to paint.
 */
mock.module("../src/pdf", () => ({
  openPdfDocument: () => {
    throw new Error("this test never opens a document");
  },
}));

const { renderStripBand } = await import("../src/notesPreview");

const BAND = { page_number: 1, top: 100, height: 50, page_width: 595 };
const TARGET_WIDTH = 300;

type Log = { renders: number; calls: string[] };

function fakeCanvas(log: Log): HTMLCanvasElement {
  const context = {
    fillStyle: "",
    fillRect: (_x: number, _y: number, width: number, height: number) => {
      log.calls.push(`fillRect ${width}x${height}`);
    },
    translate: (x: number, y: number) => {
      log.calls.push(`translate ${x},${y}`);
    },
    save: () => {
      log.calls.push("save");
    },
    restore: () => {
      log.calls.push("restore");
    },
  };
  return {
    width: 0,
    height: 0,
    // The HTML export paints into a canvas it never attaches, then reads the
    // pixels back with `toDataURL`. This false is the regression: the painter used
    // to treat a detached canvas as one nobody wanted, so every exported
    // thumbnail came out blank.
    isConnected: false,
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
}

function fakeDocument(log: Log): PDFDocumentProxy {
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
    render: () => {
      log.renders += 1;
      return { promise: Promise.resolve(), cancel: () => undefined };
    },
  };
  return { getPage: async () => page } as unknown as PDFDocumentProxy;
}

function setup(): { log: Log; canvas: HTMLCanvasElement; document: PDFDocumentProxy } {
  const log: Log = { renders: 0, calls: [] };
  return { log, canvas: fakeCanvas(log), document: fakeDocument(log) };
}

describe("renderStripBand", () => {
  test("paints a canvas that is not in the document", async () => {
    const { log, canvas, document } = setup();
    await renderStripBand(canvas, document, BAND, TARGET_WIDTH).promise;

    expect(log.renders).toBe(1);
    // The band is laid out at the asked-for width, in the band's own aspect ratio.
    expect(canvas.width).toBe(300);
    expect(canvas.height).toBe(25);
    // Paper first, then the band shifted up to the canvas origin.
    expect(log.calls).toContain("fillRect 300x25");
    expect(log.calls).toContain("translate 0,-50.42016806722689");
    // The shift is only for the page paint. The context is put back, so a
    // highlight drawn next is in canvas pixels.
    expect(log.calls.at(-1)).toBe("restore");
  });

  test("cancelling before the queued paint starts stops it", async () => {
    const { log, canvas, document } = setup();
    const render = renderStripBand(canvas, document, BAND, TARGET_WIDTH);
    // `cancel` has to reach the queued work: the render task does not exist yet,
    // so cancelling the task alone would let the paint run anyway.
    render.cancel();

    let error: unknown = null;
    try {
      await render.promise;
    } catch (cause) {
      error = cause;
    }
    expect(log.renders).toBe(0);
    expect((error as Error).name).toBe("RenderingCancelledException");
  });
});

/**
 * Paints held open on purpose, so a test can watch how many are in flight.
 *
 * Each `getPage` answers with its own page: the queue is about *different* rows
 * asking at once, and a shared page would be serialised by pdf.js' own
 * one-render-per-page rule instead.
 */
function paintGate() {
  let inFlight = 0;
  let peak = 0;
  let started = 0;
  /** One per paint holding a slot, oldest first. Calling one ends that paint. */
  const held: Array<() => void> = [];

  const page = () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
    render: () => {
      started += 1;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        inFlight -= 1;
      };
      let settle: () => void = () => undefined;
      const promise = new Promise<void>((resolve) => {
        settle = () => {
          finish();
          resolve();
        };
        held.push(settle);
      });
      // A real render task rejects when it is cancelled; ending it either way is
      // what lets the caller's `finally` hand the slot on.
      return { promise, cancel: settle };
    },
  });

  return {
    document: { getPage: async () => page() } as unknown as PDFDocumentProxy,
    /** Let the oldest held paint finish. */
    release: () => held.shift()?.(),
    /** Let every held paint finish, and every queued row behind them start and end. */
    async drain() {
      for (let step = 0; step < 32 && held.length > 0; step += 1) {
        held.shift()?.();
        await flush();
      }
    },
    /** How many paints pdf.js has been asked for. */
    get started() {
      return started;
    },
    get peak() {
      return peak;
    },
    get holding() {
      return held.length;
    },
  };
}

/** Let every queued continuation (the awaits before a paint) run. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Paints that announce themselves, so the order pdf.js is asked in can be read off
 * a list instead of inferred from a count.
 *
 * Same rule as `paintGate` about pages, for the same reason: one page object per
 * paint, so what orders them is the queue rather than pdf.js' one-render-per-page
 * chain. Every paint is held open until the test releases it.
 */
function orderedPaints() {
  const order: string[] = [];
  const held: Array<() => void> = [];

  const documentFor = (name: string) =>
    ({
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
        render: () => {
          order.push(name);
          let settle: () => void = () => undefined;
          const promise = new Promise<void>((resolve) => {
            settle = resolve;
          });
          held.push(settle);
          return { promise, cancel: settle };
        },
      }),
    }) as unknown as PDFDocumentProxy;

  return {
    documentFor,
    /** The paints pdf.js was asked for, in the order it was asked. */
    order,
    /** Let the oldest held paint finish. */
    release: () => held.shift()?.(),
    async drain() {
      for (let step = 0; step < 32 && held.length > 0; step += 1) {
        held.shift()?.();
        await flush();
      }
    },
  };
}

describe("the paint queue", () => {
  test("a screenful of cards does not put a screenful of paints on the main thread", async () => {
    const gate = paintGate();
    const log: Log = { renders: 0, calls: [] };
    const renders = [0, 1, 2, 3].map(() =>
      renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH),
    );

    await flush();
    // Four rows came into view together: two paint, two wait their turn.
    const startedWhileBusy = gate.started;
    // Then one finishes and the queue moves up by exactly one.
    gate.release();
    await flush();
    const startedAfterOneSlot = gate.started;

    await gate.drain();
    await Promise.all(renders.map((render) => render.promise));

    expect(startedWhileBusy).toBe(2);
    expect(startedAfterOneSlot).toBe(3);
    expect(gate.started).toBe(4);
    // The ceiling is the queue's whole purpose: never three paints at once.
    expect(gate.peak).toBe(2);
  });

  test("a cancelled paint hands its slot on instead of stalling the list", async () => {
    const gate = paintGate();
    const log: Log = { renders: 0, calls: [] };

    const painted = renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH);
    const stopped = renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH);
    const behind = renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH);

    await flush();
    // The second row is in pdf.js when the notes column closes and this card is
    // torn down: its paint has to end, or the row behind it waits for ever.
    const holdingBefore = gate.holding;
    stopped.cancel();
    await flush();
    const startedAfterCancel = gate.started;

    await gate.drain();
    await painted.promise;
    await behind.promise;
    await stopped.promise.catch(() => undefined);

    expect(holdingBefore).toBe(2);
    expect(startedAfterCancel).toBe(3);
    expect(gate.peak).toBe(2);
  });

  test("a card the reader has scrolled to goes ahead of the cards above it", async () => {
    // Every card in the list is asked for as it mounts, so the queue holds the
    // column's own order. The row being looked at is the one card whose blank box
    // is on screen, and it must not arrive behind everything above it.
    const paints = orderedPaints();
    const log: Log = { renders: 0, calls: [] };
    const column = ["first", "second", "third"].map((name) =>
      renderStripBand(fakeCanvas(log), paints.documentFor(name), BAND, TARGET_WIDTH),
    );

    await flush();
    // Two slots: the third card is still waiting its turn.
    expect(paints.order).toEqual(["first", "second"]);

    const reached = renderStripBand(
      fakeCanvas(log),
      paints.documentFor("reached"),
      BAND,
      TARGET_WIDTH,
      { urgent: true },
    );
    await flush();
    // A busy queue starts nothing, however urgent the newcomer is.
    expect(paints.order).toEqual(["first", "second"]);

    paints.release();
    await flush();
    expect(paints.order).toEqual(["first", "second", "reached"]);

    await paints.drain();
    await Promise.all([...column.map((render) => render.promise), reached.promise]);
    // The column's own order survives behind it.
    expect(paints.order).toEqual(["first", "second", "reached", "third"]);
  });

  test("urgent rows keep the order they were scrolled over in", async () => {
    const paints = orderedPaints();
    const log: Log = { renders: 0, calls: [] };
    const column = ["first", "second", "third", "fourth"].map((name) =>
      renderStripBand(fakeCanvas(log), paints.documentFor(name), BAND, TARGET_WIDTH),
    );
    await flush();

    // A flick down the list reaches two rows in one gesture: the first of them is
    // read first, so it paints first.
    const nearer = renderStripBand(fakeCanvas(log), paints.documentFor("nearer"), BAND, TARGET_WIDTH, {
      urgent: true,
    });
    const further = renderStripBand(fakeCanvas(log), paints.documentFor("further"), BAND, TARGET_WIDTH, {
      urgent: true,
    });
    await flush();
    paints.release();
    await flush();
    expect(paints.order).toEqual(["first", "second", "nearer"]);
    paints.release();
    await flush();
    expect(paints.order).toEqual(["first", "second", "nearer", "further"]);

    await paints.drain();
    await Promise.all([...column.map((render) => render.promise), nearer.promise, further.promise]);
  });

  test("a paint says whether pdf.js has begun it", async () => {
    // What the card uses to decide whether asking again is a re-queue or a
    // restart: a paint still waiting may be given up, one on the main thread may not.
    const gate = paintGate();
    const log: Log = { renders: 0, calls: [] };

    const painting = renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH);
    const waiting = renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH);
    const queued = renderStripBand(fakeCanvas(log), gate.document, BAND, TARGET_WIDTH);
    await flush();

    expect(painting.hasStarted()).toBe(true);
    expect(waiting.hasStarted()).toBe(true);
    expect(queued.hasStarted()).toBe(false);

    gate.release();
    await flush();
    expect(queued.hasStarted()).toBe(true);

    await gate.drain();
    await Promise.all([painting.promise, waiting.promise, queued.promise]);
  });
});
