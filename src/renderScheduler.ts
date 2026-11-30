/**
 * Who is allowed to draw, and when.
 *
 * A page is painted on the main thread: pdf.js parses in a worker but draws onto the
 * canvas here, in slices of about fifteen milliseconds (`EXECUTION_TIME`), and a text
 * layer is a couple of thousand spans inserted into the live DOM. When the reading page
 * changes, several pages can want that at once — the lookahead asks for four pages ahead
 * and four behind — and while any of it is running the webview has almost no main thread
 * left in which to paint the tile the reader is scrolling towards. What the reader sees
 * is the page area tearing open onto the stage background, then filling in: the scroll
 * is being answered by whatever finished, not by what was asked for.
 *
 * So work is admitted rather than started:
 *
 * - **One canvas render at a time.** Serialising them costs nothing the reader can see —
 *   they are all off-screen — and it leaves the frame's main-thread budget to the paint
 *   that the scroll actually needs. pdf.js's own per-canvas rule ("cannot use the same
 *   canvas during multiple render() operations") is satisfied by this too.
 * - **Far work waits for the scroll to go quiet.** A job that is not in the band around
 *   the window may only start once the reader has stopped moving the page area for
 *   `idleMs`. The lookahead is not a deadline: a page four ahead only has to be ready
 *   four pages from now, and the reader is not moving in the meantime.
 * - **Near work goes first, always.** A page that is on screen, or a page height from it,
 *   reports a negative priority and is admitted even mid-flick, ahead of anything far.
 * - **Layers do not run beside a canvas.** Building a text layer inserts thousands of
 *   spans, which is a layout of the whole scrolled content; it waits for the canvas
 *   render to finish, and for the scroll to be quiet unless the page is in the band.
 *
 * Everything here is a function of two numbers — the reading page, and how long ago the
 * page area last moved — so the module has no React, no DOM and no timer of its own: the
 * clock and the scheduler are injected, which is what makes it testable.
 */
import { perf } from "./perfFlags";

export type RenderKind = "canvas" | "layer" | "thumb";

/** Flipped by the caller when the work is no longer wanted; a queued job then never starts. */
export type RenderToken = { cancelled: boolean };

export type SchedulerOptions = {
  now?: () => number;
  schedule?: (run: () => void, ms: number) => number;
  clear?: (handle: number) => void;
  /** How long the page area has to sit still before far work may start. */
  idleMs?: number;
  /** Canvas renders allowed at once. One is enough to keep the thread available. */
  maxCanvas?: number;
  /**
   * Start nothing at all while this is true.
   *
   * The investigation's one discriminating experiment: a document in which the pages
   * around the reader are already painted, scrolled with every render frozen, tears only
   * if the tear is about painting tiles rather than about the main thread competing with
   * them. Off by default; the `freeze-render` dev switch wires it up.
   */
  frozen?: () => boolean;
};

export type RenderScheduler = {
  /**
   * Wait for permission to start, then resolve with the function that gives it back.
   *
   * `priority` is asked every time the queue is re-sorted — the reading page moves, so a
   * number captured at request time would be stale — and a negative priority means "in
   * the band around the window".
   */
  acquire: (kind: RenderKind, priority: () => number, token: RenderToken) => Promise<() => void>;
  /** The page area moved: far work stands down until it has been quiet for `idleMs`. */
  noteScroll: () => void;
  /** Which page the reader is on; re-sorts the queue. */
  setReadingPage: (page: number) => void;
  readPage: () => number;
  distanceFromReader: (page: number) => number;
  /** What is queued and running, for the dev probe and the tests. */
  stats: () => { queued: number; runningCanvas: number; runningLayer: number; runningThumb: number };
};

type Job = {
  kind: RenderKind;
  priority: () => number;
  token: RenderToken;
  settle: (release: () => void) => void;
};

const noop = () => {};

export function createRenderScheduler(options: SchedulerOptions = {}): RenderScheduler {
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? ((run, ms) => window.setTimeout(run, ms));
  const clear = options.clear ?? ((handle) => window.clearTimeout(handle));
  const idleMs = options.idleMs ?? 150;
  const maxCanvas = Math.max(1, options.maxCanvas ?? 1);
  const frozen = options.frozen ?? (() => false);

  const queued: Job[] = [];
  /** When the page area last moved. `-Infinity` so the first document paints at once. */
  let lastScrollAt = -Infinity;
  let reading = 1;
  let runningCanvas = 0;
  let runningLayer = 0;
  let runningThumb = 0;
  let wakeUp: number | null = null;

  const quiet = () => now() - lastScrollAt >= idleMs;
  const inBand = (job: Job) => job.priority() < 0;

  const canStart = (job: Job): boolean => {
    if (frozen()) return false;
    if (job.kind === "canvas") {
      if (runningCanvas >= maxCanvas) return false;
      return inBand(job) || quiet();
    }
    // A layer or a thumb is DOM work: it never runs beside a canvas render, because the
    // layout it forces is the one the canvas render is in the middle of paying for.
    if (runningCanvas > 0) return false;
    if (!inBand(job) && !quiet()) return false;
    return job.kind === "layer" ? runningLayer === 0 : runningThumb === 0;
  };

  const start = (job: Job) => {
    if (job.kind === "canvas") runningCanvas += 1;
    else if (job.kind === "layer") runningLayer += 1;
    else runningThumb += 1;

    let given = false;
    job.settle(() => {
      if (given) return;
      given = true;
      if (job.kind === "canvas") runningCanvas -= 1;
      else if (job.kind === "layer") runningLayer -= 1;
      else runningThumb -= 1;
      pump();
    });
  };

  function pump(): void {
    if (wakeUp !== null) {
      clear(wakeUp);
      wakeUp = null;
    }

    // A job whose work was cancelled while it waited is let go without ever starting; the
    // caller checks its own token and returns. Settling it matters: a promise that never
    // resolves would keep its render effect's cleanup hanging.
    for (let at = queued.length - 1; at >= 0; at -= 1) {
      const job = queued[at]!;
      if (job.token.cancelled) {
        queued.splice(at, 1);
        job.settle(noop);
      }
    }

    // Priorities are asked again here rather than at request time: the reading page moves
    // while a job waits, and the whole point is that the nearest page goes first.
    queued.sort((left, right) => left.priority() - right.priority());

    for (;;) {
      const next = queued.findIndex(canStart);
      if (next < 0) break;
      const [job] = queued.splice(next, 1);
      start(job!);
    }

    if (queued.length === 0 || wakeUp !== null) return;
    // Something is waiting that only time can unlock: come back when the quiet window has
    // passed. A release also pumps, so this is only for the case where nothing is running.
    const wait = Math.max(16, idleMs - (now() - lastScrollAt));
    wakeUp = schedule(() => {
      wakeUp = null;
      pump();
    }, wait);
  }

  return {
    acquire(kind, priority, token) {
      if (token.cancelled) return Promise.resolve(noop);
      return new Promise<() => void>((settle) => {
        queued.push({ kind, priority, token, settle });
        pump();
      });
    },
    noteScroll() {
      lastScrollAt = now();
      pump();
    },
    setReadingPage(page) {
      if (!Number.isFinite(page) || page < 1 || page === reading) return;
      reading = Math.round(page);
      pump();
    },
    readPage: () => reading,
    distanceFromReader: (page) => Math.abs(page - reading),
    stats: () => ({
      queued: queued.length,
      runningCanvas,
      runningLayer,
      runningThumb,
    }),
  };
}

/**
 * The one the app uses: the page area's reading page and its scroll, one scheduler.
 *
 * Two dev switches reach it (`src/perfFlags.ts`): `render-parallel` allows a second canvas
 * render at once, for the case where serialising starves the lookahead; `freeze-render`
 * stops new work ten seconds after the window opens, which is the experiment that tells a
 * main-thread contention from a paint problem.
 */
const frozenAt = performance.now() + 10_000;

export const scheduler = createRenderScheduler({
  maxCanvas: perf("render-parallel") ? 2 : 1,
  frozen: () => perf("freeze-render") && performance.now() > frozenAt,
});

export const acquire = scheduler.acquire;
export const noteScroll = scheduler.noteScroll;
export const setReadingPage = scheduler.setReadingPage;
export const distanceFromReader = scheduler.distanceFromReader;
