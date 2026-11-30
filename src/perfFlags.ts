/**
 * Dev-only switches for the scroll-tearing investigation.
 *
 * A flick that tears the page column is a whole-system symptom: memory pressure, the
 * cost of painting one tile, the main thread being busy, and how the compositor tiles a
 * very tall layer all produce the same picture. The only honest way to tell them apart is
 * to turn one thing off at a time, on the real document, and watch — so this file is the
 * switchboard, and the switches are read once, here, before the first paint.
 *
 * In a production bundle `import.meta.env.DEV` is `false`, so every read below folds to a
 * constant, and the `html[data-perf~=…]` rules at the end of `App.css` can never match.
 *
 * Turn a switch on from the inspector console, then reload:
 *
 *     localStorage.pdfPerf = "no-pan-layer no-blend"; location.reload()
 *
 * and clear them with `localStorage.pdfPerf = ""`. The same words are written to
 * `documentElement.dataset.perf`, which is what the stylesheet keys off; the JavaScript
 * switches are read with `perf("<name>")` where the work happens.
 */
const PERF_KEY = "pdfPerf";

const DEV = import.meta.env.DEV;

function readFlags(): Set<string> {
  if (!DEV) return new Set();
  try {
    const raw = window.localStorage.getItem(PERF_KEY) ?? "";
    return new Set(raw.split(/\s+/).filter(Boolean));
  } catch {
    // A webview with storage denied is not a reason to fail to start.
    return new Set();
  }
}

const flags = readFlags();

/** Whether a dev switch is on. Always `false` in a production build. */
export function perf(name: string): boolean {
  return flags.has(name);
}

/** The switches that are on, for the probe's line and for the console. */
export function perfFlags(): string[] {
  return [...flags];
}

if (DEV && flags.size > 0) {
  // Before the first paint, so no frame is drawn in the old shape and then corrected.
  document.documentElement.dataset.perf = [...flags].join(" ");
  console.info(`[perf] ${[...flags].join(" ")}`);
}
