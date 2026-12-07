/**
 * Files handed to the app by the OS — dragged onto the macOS Dock icon, or
 * opened via Finder's "Open With".
 *
 * Rust queues incoming paths per full app window (`src-tauri/src/open_files.rs`)
 * and emits `app:opened-files` to that window. Draining on mount catches files
 * delivered during a cold launch before the webview was listening; draining on
 * the event catches warm-launch drops while the app is already running. Because
 * `take_opened_files` drains atomically, a file arriving during startup is
 * neither lost nor opened twice.
 */
import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { pdfPaths } from "./pdfDrop";
import { isTauri, subscribe } from "./windowBridge";

/** Event Rust emits to the target full app window when new OS-opened paths are queued. */
export const OPENED_FILES_EVENT = "app:opened-files";
/** Tauri command that atomically drains this window's queued OS-opened paths. */
export const TAKE_OPENED_FILES_COMMAND = "take_opened_files";

export type OpenedFilesHandlers = {
  /** Open the PDFs at these filesystem paths, in arrival order. */
  openPaths: (paths: string[]) => Promise<unknown> | void;
  /** The OS delivered file paths, none of which were PDFs. */
  onRejected: () => void;
};

export type OpenedFilesOptions = OpenedFilesHandlers & {
  /** Only full app windows accept OS-opened files; dedicated viewers opt out. */
  enabled: boolean;
};

/** Route a batch of OS-delivered paths the same way a window drop does. */
export function dispatchOpenedFiles(
  paths: readonly string[],
  { openPaths, onRejected }: OpenedFilesHandlers,
): void {
  const pdfs = pdfPaths(paths);
  if (pdfs.length > 0) {
    void openPaths(pdfs);
    return;
  }
  if (paths.length > 0) onRejected();
}

export function useOpenedFiles({ enabled, openPaths, onRejected }: OpenedFilesOptions): void {
  // Keep callbacks in a ref so the mount drain and listener always run the
  // newest intentions without re-subscribing on every render.
  const latest = useRef<OpenedFilesHandlers>({ openPaths, onRejected });
  latest.current = { openPaths, onRejected };

  // Track live mount state across React StrictMode's synchronous double-mount:
  // a `take_opened_files` call started on mount 1 drains Rust's queue, and by
  // the time its promise resolves mount 2 is active (`mountedRef.current === true`),
  // so cold-launch files are never dropped in dev mode.
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    mountedRef.current = true;

    const drain = () => {
      void invoke<string[]>(TAKE_OPENED_FILES_COMMAND)
        .then((paths) => {
          if (!mountedRef.current || !Array.isArray(paths) || paths.length === 0) return;
          dispatchOpenedFiles(paths, latest.current);
        })
        .catch((cause) => {
          console.error(cause);
        });
    };

    const unsubscribe = subscribe<unknown>(OPENED_FILES_EVENT, drain);
    drain();

    return () => {
      mountedRef.current = false;
      unsubscribe();
    };
  }, [enabled]);
}
