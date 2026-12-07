/**
 * Tracks whether the window is in native macOS full screen and publishes that
 * state as `data-fullscreen="true"` on `<html>`.
 *
 * With `titleBarStyle: "Overlay"`, macOS floats the traffic lights over the
 * title strip, so `.titlebar-left` leaves an 88px gutter to the left of Open
 * PDF. In native full screen the traffic lights leave the window (they only
 * slide back in with the system menu bar when the pointer hits the top edge),
 * leaving that gutter as an empty gap. Publishing `data-fullscreen="true"` lets
 * `App.css` drop the gutter to the same 8px edge inset used by the toolbar
 * below and by Windows, moving Open PDF to the leftmost position.
 *
 * `tao`'s macOS window delegate updates its fullscreen state on
 * `windowWillEnterFullScreen:` and `windowDidExitFullScreen:` and emits a
 * resize event after both transitions (`windowDidEnterFullScreen:` and
 * `windowDidExitFullScreen:`), so re-querying on resize (and focus changes as
 * a backstop if an entry animation is aborted) keeps the attribute in sync.
 *
 * Gated by `core:window:allow-is-fullscreen` in
 * `src-tauri/capabilities/default.json` (also part of `core:default`).
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PLATFORM } from "./platform";
import { isTauri } from "./windowBridge";

export type FullscreenSource = {
  isFullscreen: () => Promise<boolean>;
  onResized: (handler: () => void) => Promise<() => void>;
  onFocusChanged?: (handler: () => void) => Promise<() => void>;
};

export type FullscreenTarget = {
  dataset: { fullscreen?: string };
};

/**
 * Keeps `target.dataset.fullscreen` in sync with `source.isFullscreen()`.
 *
 * Only one query is kept in flight at a time: resize events that arrive during
 * an in-flight call coalesce into a single follow-up query once it finishes, so
 * live drag-resizing cannot flood IPC or let an older answer overwrite a newer
 * transition.
 */
export function observeWindowFullscreen(
  source: FullscreenSource,
  target: FullscreenTarget,
  onError: (cause: unknown) => void = (cause) => console.error(cause),
): () => void {
  let cancelled = false;
  let inFlight = false;
  let pending = false;

  const apply = (fullscreen: boolean) => {
    if (fullscreen) {
      target.dataset.fullscreen = "true";
    } else {
      delete target.dataset.fullscreen;
    }
  };

  const sync = () => {
    if (cancelled) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    pending = false;
    source
      .isFullscreen()
      .then((value) => {
        if (!cancelled) apply(value);
      })
      .catch((cause) => {
        if (!cancelled) onError(cause);
      })
      .finally(() => {
        inFlight = false;
        if (!cancelled && pending) sync();
      });
  };

  sync();

  const listeners: Array<Promise<() => void>> = [source.onResized(sync)];
  if (source.onFocusChanged) {
    listeners.push(source.onFocusChanged(sync));
  }
  for (const listener of listeners) {
    listener.catch((cause) => {
      if (!cancelled) onError(cause);
    });
  }

  return () => {
    cancelled = true;
    delete target.dataset.fullscreen;
    for (const listener of listeners) {
      void listener.then(
        (stop) => stop(),
        () => {},
      );
    }
  };
}

/**
 * Starts syncing `html[data-fullscreen]` for the current Tauri window on macOS.
 * Returns a cleanup callback (a no-op outside macOS Tauri builds).
 */
export function startWindowFullscreenSync(): () => void {
  if (PLATFORM !== "macos" || !isTauri() || typeof document === "undefined") {
    return () => {};
  }
  const win = getCurrentWindow();
  return observeWindowFullscreen(
    {
      isFullscreen: () => win.isFullscreen(),
      onResized: (handler) => win.onResized(handler),
      onFocusChanged: (handler) => win.onFocusChanged(handler),
    },
    document.documentElement,
  );
}
