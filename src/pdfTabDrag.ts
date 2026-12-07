/**
 * Geometry and hit-testing for tearing a PDF tab off into a new window and
 * dragging a detached PDF window back onto the main window's tab bar.
 *
 * Pure and DOM-free so every threshold, slot calculation and drag-region rule
 * can be tested without a browser or Tauri runtime.
 */

export type TabBarRect = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type TabHorizontalSpan = {
  left: number;
  right: number;
};

/**
 * How far above or below the tab bar the pointer must travel before a drag is
 * treated as tearing the tab out into a new window instead of reordering it.
 */
export const TAB_DETACH_MARGIN_Y = 36;

/**
 * How far past the left or right edge of the tab bar the pointer must travel
 * to detach a tab horizontally (outside the window).
 */
export const TAB_DETACH_MARGIN_X = 48;

/**
 * Vertical hit padding around the main window's PDF tab bar when dragging a
 * detached window back onto it, so landing on the 30px strip feels forgiving.
 */
export const DOCK_HIT_MARGIN_TOP = 10;
export const DOCK_HIT_MARGIN_BOTTOM = 14;

/** Matches `.pdf-tabs` height in `src/App.css`, used when the bar is hidden (< 2 tabs). */
export const DEFAULT_TAB_BAR_HEIGHT = 30;

/**
 * Whether a pointer dragging a PDF tab has left the tab bar's reorder zone
 * and should open the PDF in a new window on release.
 */
export function isTabDraggedOutOfBar(
  pointer: { x: number; y: number },
  barRect: TabBarRect,
): boolean {
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return false;
  return (
    pointer.y < barRect.top - TAB_DETACH_MARGIN_Y ||
    pointer.y > barRect.bottom + TAB_DETACH_MARGIN_Y ||
    pointer.x < barRect.left - TAB_DETACH_MARGIN_X ||
    pointer.x > barRect.right + TAB_DETACH_MARGIN_X
  );
}

/**
 * Whether the cursor of a dragged detached window is over the main window's
 * PDF tab bar drop zone.
 */
export function isPointOverTabBarDockZone(
  pointer: { x: number; y: number },
  barRect: TabBarRect,
): boolean {
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return false;
  return (
    pointer.x >= barRect.left &&
    pointer.x <= barRect.right &&
    pointer.y >= barRect.top - DOCK_HIT_MARGIN_TOP &&
    pointer.y <= barRect.bottom + DOCK_HIT_MARGIN_BOTTOM
  );
}

/**
 * Whether the cursor of a dragged detached window should be collapsed into the
 * main window's PDF tab bar.
 *
 * Entering the bar uses the tighter tab-bar hit zone; once collapsed into a
 * sortable tab, staying in the bar uses the same vertical/horizontal tear-off
 * margin as dragging a normal tab out, preventing flicker while sliding along
 * the strip.
 */
export function isPointInCollapsedTabZone(
  pointer: { x: number; y: number },
  barRect: TabBarRect,
  currentlyCollapsed: boolean,
): boolean {
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return false;
  return currentlyCollapsed
    ? !isTabDraggedOutOfBar(pointer, barRect)
    : isPointOverTabBarDockZone(pointer, barRect);
}

/**
 * The sortable slot (`0..otherTabCount`) for a detached window collapsed into
 * the main tab bar at `pointerX`.
 *
 * Because `.pdf-tabs.is-spread` divides the bar into `otherTabCount + 1` equal
 * flex slots when the collapsed tab joins the row, partitioning the bar width
 * directly keeps the collapsed tab directly under the cursor with zero layout
 * oscillation as sibling tabs slide aside.
 */
export function dockSlotIndex(
  pointerX: number,
  barRect: TabBarRect,
  otherTabCount: number,
): number {
  const safeOthers = Math.max(0, Math.floor(otherTabCount));
  const totalSlots = safeOthers + 1;
  const width = barRect.right - barRect.left;
  if (width <= 0 || !Number.isFinite(pointerX)) return 0;
  const raw = Math.floor(((pointerX - barRect.left) / width) * totalSlots);
  return Math.max(0, Math.min(safeOthers, raw));
}

/**
 * Horizontal position and width (relative to `barRect.left`) for the floating
 * collapsed tab pill tracking the cursor over `.pdf-tabs`.
 */
export function dockOverlayFrame(
  pointerX: number,
  barRect: TabBarRect,
  otherTabCount: number,
): { left: number; width: number } {
  const safeOthers = Math.max(0, Math.floor(otherTabCount));
  const totalSlots = safeOthers + 1;
  const barWidth = Math.max(0, barRect.right - barRect.left);
  const width = barWidth / totalSlots;
  if (!Number.isFinite(pointerX) || barWidth <= 0) return { left: 0, width };
  const unclamped = pointerX - barRect.left - width / 2;
  const left = Math.max(0, Math.min(Math.max(0, barWidth - width), unclamped));
  return { left, width };
}

/**
 * The tab bar rectangle directly below the toolbar when the real `.pdf-tabs`
 * element is hidden (0 or 1 open PDFs).
 */
export function virtualTabBarRect(toolbarRect: TabBarRect): TabBarRect {
  return {
    left: toolbarRect.left,
    right: toolbarRect.right,
    top: toolbarRect.bottom,
    bottom: toolbarRect.bottom + DEFAULT_TAB_BAR_HEIGHT,
  };
}

/**
 * The insertion slot (`0..tabRects.length`) for a cursor at `pointerX` over a
 * left-to-right row of tabs, splitting each tab at its horizontal midpoint.
 */
export function tabInsertionIndex(
  pointerX: number,
  tabRects: readonly TabHorizontalSpan[],
): number {
  for (let index = 0; index < tabRects.length; index += 1) {
    const rect = tabRects[index]!;
    const midpoint = (rect.left + rect.right) / 2;
    if (pointerX < midpoint) return index;
  }
  return tabRects.length;
}

/**
 * Horizontal position (in pixels inside `.pdf-tabs`'s scroll content) for the
 * vertical insertion bar previewing a dock drop at `insertIndex`.
 *
 * Returns `null` when there are no existing tabs (the bar renders a full-width
 * placeholder tab instead of a seam line).
 */
export function dockIndicatorX(
  insertIndex: number,
  barRect: TabBarRect,
  tabRects: readonly TabHorizontalSpan[],
  scrollLeft = 0,
  scrollWidth = Math.max(0, barRect.right - barRect.left),
): number | null {
  if (tabRects.length === 0) return null;
  const maxX = Math.max(2, scrollWidth - 2);
  if (insertIndex <= 0) {
    return Math.max(2, Math.min(maxX, tabRects[0]!.left - barRect.left + scrollLeft));
  }
  if (insertIndex < tabRects.length) {
    return Math.max(2, Math.min(maxX, tabRects[insertIndex]!.left - barRect.left + scrollLeft));
  }
  const last = tabRects[tabRects.length - 1]!;
  return Math.max(2, Math.min(maxX, last.right - barRect.left + scrollLeft));
}

const CLICKABLE_TAGS = new Set([
  "A",
  "BUTTON",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "LABEL",
  "SUMMARY",
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "option",
]);

export type DragPathNode = {
  tagName?: string;
  getAttribute?: (name: string) => string | null;
  hasAttribute?: (name: string) => boolean;
};

function isClickableNode(node: DragPathNode): boolean {
  const tag = node.tagName?.toUpperCase() ?? "";
  if (CLICKABLE_TAGS.has(tag)) return true;
  if (node.hasAttribute?.("contenteditable") && node.getAttribute?.("contenteditable") !== "false") {
    return true;
  }
  if (node.hasAttribute?.("tabindex") && node.getAttribute?.("tabindex") !== "-1") {
    return true;
  }
  const role = node.getAttribute?.("role");
  return role != null && INTERACTIVE_ROLES.has(role);
}

/**
 * Matches Tauri 2.11's `drag.js` `isDragRegion` rules so our dockable window
 * drag listener intercepts the exact same presses that start a native window
 * drag and never steals clicks from buttons, tabs or inputs.
 */
export function isWindowDragRegionPath(composedPath: readonly unknown[]): boolean {
  for (let index = 0; index < composedPath.length; index += 1) {
    const raw = composedPath[index];
    if (!raw || typeof raw !== "object") continue;
    const node = raw as DragPathNode;
    if (typeof node.getAttribute !== "function") continue;

    const attr = node.getAttribute("data-tauri-drag-region");
    if (isClickableNode(node) && attr === null) return false;
    if (attr === null) continue;
    if (attr === "false") return false;
    if (attr === "deep") return true;
    if (attr === "" || attr === "true") return index === 0;
  }
  return false;
}
