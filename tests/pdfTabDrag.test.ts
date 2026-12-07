import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TAB_BAR_HEIGHT,
  DOCK_HIT_MARGIN_BOTTOM,
  DOCK_HIT_MARGIN_TOP,
  TAB_DETACH_MARGIN_X,
  TAB_DETACH_MARGIN_Y,
  dockIndicatorX,
  dockOverlayFrame,
  dockSlotIndex,
  isPointInCollapsedTabZone,
  isPointOverTabBarDockZone,
  isTabDraggedOutOfBar,
  isWindowDragRegionPath,
  tabInsertionIndex,
  virtualTabBarRect,
  type DragPathNode,
} from "../src/pdfTabDrag";

const bar = { left: 0, right: 900, top: 76, bottom: 106 };

function node(tagName: string, attrs: Record<string, string> = {}): DragPathNode {
  return {
    tagName,
    getAttribute: (name) => (name in attrs ? attrs[name]! : null),
    hasAttribute: (name) => name in attrs,
  };
}

describe("tab detach geometry", () => {
  test("stays in reorder mode while the pointer remains within the tab bar band", () => {
    expect(isTabDraggedOutOfBar({ x: 300, y: 90 }, bar)).toBe(false);
    expect(isTabDraggedOutOfBar({ x: 300, y: bar.top - TAB_DETACH_MARGIN_Y }, bar)).toBe(false);
    expect(isTabDraggedOutOfBar({ x: 300, y: bar.bottom + TAB_DETACH_MARGIN_Y }, bar)).toBe(false);
    expect(isTabDraggedOutOfBar({ x: bar.left - TAB_DETACH_MARGIN_X, y: 90 }, bar)).toBe(false);
    expect(isTabDraggedOutOfBar({ x: bar.right + TAB_DETACH_MARGIN_X, y: 90 }, bar)).toBe(false);
  });

  test("detaches once the pointer leaves the strip vertically or horizontally", () => {
    expect(isTabDraggedOutOfBar({ x: 300, y: bar.bottom + TAB_DETACH_MARGIN_Y + 1 }, bar)).toBe(true);
    expect(isTabDraggedOutOfBar({ x: 300, y: bar.top - TAB_DETACH_MARGIN_Y - 1 }, bar)).toBe(true);
    expect(isTabDraggedOutOfBar({ x: bar.left - TAB_DETACH_MARGIN_X - 1, y: 90 }, bar)).toBe(true);
    expect(isTabDraggedOutOfBar({ x: bar.right + TAB_DETACH_MARGIN_X + 1, y: 90 }, bar)).toBe(true);
  });

  test("ignores non-finite pointer values", () => {
    expect(isTabDraggedOutOfBar({ x: Number.NaN, y: 90 }, bar)).toBe(false);
    expect(isTabDraggedOutOfBar({ x: 300, y: Number.POSITIVE_INFINITY }, bar)).toBe(false);
  });
});

describe("tab bar dock hit-testing and slot selection", () => {
  test("detects cursor inside the tab bar drop zone with forgiving vertical padding", () => {
    expect(isPointOverTabBarDockZone({ x: 200, y: 90 }, bar)).toBe(true);
    expect(isPointOverTabBarDockZone({ x: 200, y: bar.top - DOCK_HIT_MARGIN_TOP }, bar)).toBe(true);
    expect(isPointOverTabBarDockZone({ x: 200, y: bar.bottom + DOCK_HIT_MARGIN_BOTTOM }, bar)).toBe(true);

    expect(isPointOverTabBarDockZone({ x: 200, y: bar.top - DOCK_HIT_MARGIN_TOP - 1 }, bar)).toBe(false);
    expect(isPointOverTabBarDockZone({ x: 200, y: bar.bottom + DOCK_HIT_MARGIN_BOTTOM + 1 }, bar)).toBe(false);
    expect(isPointOverTabBarDockZone({ x: -1, y: 90 }, bar)).toBe(false);
    expect(isPointOverTabBarDockZone({ x: 901, y: 90 }, bar)).toBe(false);
  });

  test("places the virtual tab bar directly beneath the toolbar", () => {
    const toolbar = { left: 0, right: 900, top: 36, bottom: 76 };
    expect(virtualTabBarRect(toolbar)).toEqual({
      left: 0,
      right: 900,
      top: 76,
      bottom: 76 + DEFAULT_TAB_BAR_HEIGHT,
    });
  });

  test("picks the insertion index from tab horizontal midpoints", () => {
    const spans = [
      { left: 0, right: 300 },
      { left: 300, right: 600 },
      { left: 600, right: 900 },
    ];
    expect(tabInsertionIndex(50, spans)).toBe(0);
    expect(tabInsertionIndex(149, spans)).toBe(0);
    expect(tabInsertionIndex(150, spans)).toBe(1);
    expect(tabInsertionIndex(449, spans)).toBe(1);
    expect(tabInsertionIndex(450, spans)).toBe(2);
    expect(tabInsertionIndex(749, spans)).toBe(2);
    expect(tabInsertionIndex(750, spans)).toBe(3);

    expect(tabInsertionIndex(100, [])).toBe(0);
    expect(tabInsertionIndex(200, [{ left: 0, right: 900 }])).toBe(0);
    expect(tabInsertionIndex(700, [{ left: 0, right: 900 }])).toBe(1);
  });

  test("computes the vertical insertion indicator offset without shifting layout", () => {
    const spans = [
      { left: 0, right: 300 },
      { left: 300, right: 600 },
      { left: 600, right: 900 },
    ];
    expect(dockIndicatorX(0, bar, [])).toBeNull();
    expect(dockIndicatorX(0, bar, spans)).toBe(2);
    expect(dockIndicatorX(1, bar, spans)).toBe(300);
    expect(dockIndicatorX(2, bar, spans)).toBe(600);
    expect(dockIndicatorX(3, bar, spans)).toBe(898);
    expect(dockIndicatorX(1, bar, spans, 40, 1000)).toBe(340);
  });

  test("applies sticky hysteresis once the subwindow collapses into the tab bar", () => {
    const insideEntry = { x: 400, y: bar.bottom + DOCK_HIT_MARGIN_BOTTOM };
    const midBand = { x: 400, y: bar.bottom + DOCK_HIT_MARGIN_BOTTOM + 10 };
    const pastDetach = { x: 400, y: bar.bottom + TAB_DETACH_MARGIN_Y + 1 };

    // Entering requires landing in the tighter tab-bar hit zone.
    expect(isPointInCollapsedTabZone(insideEntry, bar, false)).toBe(true);
    expect(isPointInCollapsedTabZone(midBand, bar, false)).toBe(false);

    // Once collapsed, stays inside until pulled past the tab tear-off threshold.
    expect(isPointInCollapsedTabZone(midBand, bar, true)).toBe(true);
    expect(isPointInCollapsedTabZone(pastDetach, bar, true)).toBe(false);
  });

  test("partitions the tab bar into equal sortable slots with zero oscillation", () => {
    // 2 existing tabs + 1 collapsed tab = 3 slots of 300px each across 900px bar.
    expect(dockSlotIndex(0, bar, 2)).toBe(0);
    expect(dockSlotIndex(299, bar, 2)).toBe(0);
    expect(dockSlotIndex(300, bar, 2)).toBe(1);
    expect(dockSlotIndex(599, bar, 2)).toBe(1);
    expect(dockSlotIndex(600, bar, 2)).toBe(2);
    expect(dockSlotIndex(900, bar, 2)).toBe(2);

    // 1 existing tab + 1 collapsed tab = 2 slots of 450px each.
    expect(dockSlotIndex(200, bar, 1)).toBe(0);
    expect(dockSlotIndex(600, bar, 1)).toBe(1);

    // 0 existing tabs -> always slot 0.
    expect(dockSlotIndex(500, bar, 0)).toBe(0);
  });

  test("clamps the floating collapsed tab frame inside the tab bar width", () => {
    // 2 existing tabs -> floating tab width is 300px, centered on cursor and clamped to [0, 600].
    expect(dockOverlayFrame(50, bar, 2)).toEqual({ left: 0, width: 300 });
    expect(dockOverlayFrame(450, bar, 2)).toEqual({ left: 300, width: 300 });
    expect(dockOverlayFrame(880, bar, 2)).toEqual({ left: 600, width: 300 });
    expect(dockOverlayFrame(450, bar, 0)).toEqual({ left: 0, width: 900 });
  });
});

describe("window drag region path matching", () => {
  test("allows presses on deep drag regions and their non-clickable descendants", () => {
    const titleSpan = node("SPAN");
    const titleCenter = node("DIV");
    const titlebar = node("DIV", { "data-tauri-drag-region": "deep" });
    expect(isWindowDragRegionPath([titleSpan, titleCenter, titlebar])).toBe(true);
    expect(isWindowDragRegionPath([titlebar])).toBe(true);
  });

  test("blocks presses that cross clickable elements or disabled drag regions", () => {
    const svg = node("SVG");
    const button = node("BUTTON");
    const tab = node("DIV", { role: "tab" });
    const disabled = node("DIV", { "data-tauri-drag-region": "false" });
    const titlebar = node("DIV", { "data-tauri-drag-region": "deep" });

    expect(isWindowDragRegionPath([svg, button, titlebar])).toBe(false);
    expect(isWindowDragRegionPath([tab, titlebar])).toBe(false);
    expect(isWindowDragRegionPath([node("SPAN"), disabled, titlebar])).toBe(false);
    expect(isWindowDragRegionPath([node("INPUT"), titlebar])).toBe(false);
  });

  test("treats bare true drag regions as direct-target only", () => {
    const selfDrag = node("DIV", { "data-tauri-drag-region": "true" });
    expect(isWindowDragRegionPath([selfDrag])).toBe(true);
    expect(isWindowDragRegionPath([node("SPAN"), selfDrag])).toBe(false);
  });
});
