/**
 * What the page column is holding, and how badly the frames are missing.
 *
 * Two measurements, both of which the investigation needs and neither of which the
 * webview will give up any other way:
 *
 * - **What is held.** How many page canvases still have a bitmap, and how many megabytes
 *   that is. Read against a scroll: a count that stays flat while the process still grows
 *   means the growth is not the visible canvases, which is the difference between "the
 *   release is broken" and "something else is caching".
 * - **How badly frames are missed.** WebKit does not report long tasks, so measure the
 *   *gaps between animation frames* instead: a frame that took longer than two frames'
 *   worth is a frame in which the compositor had nothing new to show, which is the tear.
 *
 * Both are off unless the `probe` switch is set (`src/perfFlags.ts`), and both go to the
 * console. Add `hud` as well to also draw the numbers in a corner of the window — useful
 * when the inspector is not open, and the only way to photograph a measurement.
 */
import { perf } from "./perfFlags";

/** A frame longer than this is a dropped frame at 30fps: the tear's unit. */
const SLOW_FRAME_MS = 32;

const HUD_ID = "perf-hud";

type Totals = { count: number; bytes: number };

function canvasesIn(selector: string): Totals {
  let count = 0;
  let bytes = 0;
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>(selector)) {
    if (canvas.width <= 1 || canvas.height <= 1) continue;
    count += 1;
    bytes += canvas.width * canvas.height * 4;
  }
  return { count, bytes };
}

const mb = (bytes: number) => Math.round(bytes / 1e5) / 10;

/** Text spans hold their share of the DOM; a retained page carries thousands. */
function spanCount(): number {
  return document.querySelectorAll(".textLayer span").length;
}

function heapMB(): number | undefined {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? Math.round(memory.usedJSHeapSize / 1e5) / 10 : undefined;
}

let worstFrameMs = 0;
let slowFrames = 0;

function watchFrames(): void {
  let last = performance.now();
  const tick = (now: number) => {
    const gap = now - last;
    last = now;
    if (gap > SLOW_FRAME_MS) slowFrames += 1;
    if (gap > worstFrameMs) worstFrameMs = gap;
    window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
}

function hud(): HTMLElement {
  const existing = document.getElementById(HUD_ID);
  if (existing) return existing;
  const node = document.createElement("div");
  node.id = HUD_ID;
  node.style.cssText = [
    "position:fixed",
    "left:8px",
    "bottom:8px",
    "z-index:2147483647",
    "padding:6px 8px",
    "border-radius:6px",
    "background:rgba(0,0,0,.72)",
    "color:#9df",
    "font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace",
    "white-space:pre",
    "pointer-events:none",
  ].join(";");
  document.body.append(node);
  return node;
}

/** Start the probe. A no-op unless the `probe` switch is on. */
export function startDevProbe(): void {
  if (!perf("probe")) return;
  const withHud = perf("hud");

  watchFrames();

  window.setInterval(() => {
    const pages = canvasesIn(".page-shell canvas");
    const thumbs = canvasesIn(".thumb canvas");
    const jank = { slow: slowFrames, worstMs: Math.round(worstFrameMs) };
    slowFrames = 0;
    worstFrameMs = 0;

    const sample = {
      painted: pages.count,
      canvasMB: mb(pages.bytes),
      thumbs: thumbs.count,
      thumbMB: mb(thumbs.bytes),
      spans: spanCount(),
      jsHeapMB: heapMB(),
      slowFrames: jank.slow,
      worstFrameMs: jank.worstMs,
    };
    console.log("[probe]", sample);

    if (withHud) {
      const { painted, canvasMB, thumbs: thumbCount, thumbMB, spans, slowFrames: slow, worstFrameMs: worst } = sample;
      hud().textContent = [
        `painted ${painted}  canvas ${canvasMB}MB`,
        `thumbs  ${thumbCount}  ${thumbMB}MB`,
        `spans   ${spans}`,
        `slow    ${slow}  worst ${worst}ms`,
      ].join("\n");
    }
  }, 2000);
}
