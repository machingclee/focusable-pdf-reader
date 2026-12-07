import { describe, expect, test } from "bun:test";
import { observeWindowFullscreen, type FullscreenTarget } from "../src/windowFullscreen";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("observeWindowFullscreen", () => {
  test("sets data-fullscreen when the window enters full screen and clears it on exit", async () => {
    let fullscreen = false;
    let emitResize!: () => void;
    let resizeUnlistened = false;
    const target: FullscreenTarget = { dataset: {} };

    const stop = observeWindowFullscreen(
      {
        isFullscreen: async () => fullscreen,
        onResized: async (handler) => {
          emitResize = handler;
          return () => {
            resizeUnlistened = true;
          };
        },
      },
      target,
    );

    await flush();
    expect(target.dataset.fullscreen).toBeUndefined();

    fullscreen = true;
    emitResize();
    await flush();
    expect(target.dataset.fullscreen).toBe("true");

    fullscreen = false;
    emitResize();
    await flush();
    expect(target.dataset.fullscreen).toBeUndefined();

    stop();
    await flush();
    expect(resizeUnlistened).toBe(true);
  });

  test("picks up an already-fullscreen window on startup (e.g. after reload)", async () => {
    const target: FullscreenTarget = { dataset: {} };

    const stop = observeWindowFullscreen(
      {
        isFullscreen: async () => true,
        onResized: async () => () => {},
      },
      target,
    );

    await flush();
    expect(target.dataset.fullscreen).toBe("true");

    stop();
    expect(target.dataset.fullscreen).toBeUndefined();
  });

  test("coalesces resize bursts while a query is in flight so the latest state wins", async () => {
    const queries: Array<ReturnType<typeof deferred<boolean>>> = [];
    let emitResize!: () => void;
    const target: FullscreenTarget = { dataset: {} };

    const stop = observeWindowFullscreen(
      {
        isFullscreen: () => {
          const next = deferred<boolean>();
          queries.push(next);
          return next.promise;
        },
        onResized: async (handler) => {
          emitResize = handler;
          return () => {};
        },
      },
      target,
    );

    await flush();
    expect(queries).toHaveLength(1);

    // Three resize events arrive before the first query resolves; they should
    // coalesce into a single follow-up query rather than three concurrent ones.
    emitResize();
    emitResize();
    emitResize();
    expect(queries).toHaveLength(1);

    // First query resolves as fullscreen (stale); follow-up resolves as exited.
    queries[0].resolve(true);
    await flush();
    expect(target.dataset.fullscreen).toBe("true");
    expect(queries).toHaveLength(2);

    queries[1].resolve(false);
    await flush();
    expect(target.dataset.fullscreen).toBeUndefined();
    expect(queries).toHaveLength(2);

    stop();
  });

  test("re-syncs on focus changes and detaches both listeners on cleanup", async () => {
    let fullscreen = true;
    let emitFocus!: () => void;
    let resizeStopped = false;
    let focusStopped = false;
    const target: FullscreenTarget = { dataset: {} };

    const stop = observeWindowFullscreen(
      {
        isFullscreen: async () => fullscreen,
        onResized: async () => () => {
          resizeStopped = true;
        },
        onFocusChanged: async (handler) => {
          emitFocus = handler;
          return () => {
            focusStopped = true;
          };
        },
      },
      target,
    );

    await flush();
    expect(target.dataset.fullscreen).toBe("true");

    fullscreen = false;
    emitFocus();
    await flush();
    expect(target.dataset.fullscreen).toBeUndefined();

    stop();
    await flush();
    expect(resizeStopped).toBe(true);
    expect(focusStopped).toBe(true);
  });

  test("ignores a query that settles after cleanup", async () => {
    const pending = deferred<boolean>();
    const target: FullscreenTarget = { dataset: {} };

    const stop = observeWindowFullscreen(
      {
        isFullscreen: () => pending.promise,
        onResized: async () => () => {},
      },
      target,
    );

    stop();
    pending.resolve(true);
    await flush();
    expect(target.dataset.fullscreen).toBeUndefined();
  });
});
