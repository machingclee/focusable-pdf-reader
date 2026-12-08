import { describe, expect, test } from "bun:test";
import type { LoadedPdf } from "../src/pdf";
import {
  EMPTY_OPEN_PDF_POOL,
  activateOpenPdf,
  activeOpenPdf,
  clearOpenPdfPool,
  createOpenPdfEntry,
  findOpenPdfByPath,
  removeOpenPdfByPath,
  syncOpenPdfNames,
  updateOpenPdf,
  upsertOpenPdf,
} from "../src/openPdfPool";

function fakePdf(sourceName: string): LoadedPdf {
  return {
    sourceName,
    document: {} as LoadedPdf["document"],
    pages: [],
  };
}

describe("openPdfPool", () => {
  test("keeps all path-backed PDFs open when adding another PDF", () => {
    const a = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("Alpha.pdf"),
      path: "/lib/a.pdf",
      name: "Alpha.pdf",
      zoom: 1.2,
      currentPage: 5,
    });
    const b = createOpenPdfEntry({
      key: "doc-2",
      pdf: fakePdf("Beta.pdf"),
      path: "/lib/b.pdf",
      name: "Beta.pdf",
      zoom: null,
      currentPage: 1,
    });

    const first = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a);
    expect(first.evicted).toEqual([]);
    expect(activeOpenPdf(first.pool)?.key).toBe("doc-1");

    const second = upsertOpenPdf(first.pool, b, {
      zoom: 1.45,
      currentPage: 12,
      pan: { x: 8, y: -4 },
    });
    expect(second.evicted).toEqual([]);
    expect(second.pool.entries).toHaveLength(2);
    expect(activeOpenPdf(second.pool)?.key).toBe("doc-2");
    // Leaving PDF kept its updated view state without being evicted.
    const savedA = findOpenPdfByPath(second.pool, "/lib/a.pdf");
    expect(savedA?.zoom).toBe(1.45);
    expect(savedA?.currentPage).toBe(12);
    expect(savedA?.pan).toEqual({ x: 8, y: -4 });
  });

  test("switches back to an already-open PDF while snapshotting the leaving one", () => {
    const a = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("Alpha.pdf"),
      path: "/lib/a.pdf",
      name: "Alpha.pdf",
      zoom: 1.4,
      currentPage: 9,
    });
    const b = createOpenPdfEntry({
      key: "doc-2",
      pdf: fakePdf("Beta.pdf"),
      path: "/lib/b.pdf",
      name: "Beta.pdf",
      zoom: 0.95,
      currentPage: 2,
    });

    let pool = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a).pool;
    pool = upsertOpenPdf(pool, b).pool;

    pool = activateOpenPdf(pool, "doc-1", {
      leavingPatch: { zoom: 1.1, currentPage: 18, pan: { x: 3, y: 0 } },
      targetPatch: { name: "Alpha Renamed.pdf" },
    });

    expect(activeOpenPdf(pool)?.key).toBe("doc-1");
    expect(activeOpenPdf(pool)?.name).toBe("Alpha Renamed.pdf");
    expect(activeOpenPdf(pool)?.zoom).toBe(1.4);
    expect(activeOpenPdf(pool)?.currentPage).toBe(9);

    const savedB = findOpenPdfByPath(pool, "/lib/b.pdf");
    expect(savedB?.zoom).toBe(1.1);
    expect(savedB?.currentPage).toBe(18);
    expect(savedB?.pan).toEqual({ x: 3, y: 0 });
  });

  test("replaces an existing entry when the same path is loaded again", () => {
    const a1 = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("Alpha.pdf"),
      path: "/lib/a.pdf",
      name: "Alpha.pdf",
      zoom: 1,
      currentPage: 1,
    });
    const a2 = createOpenPdfEntry({
      key: "doc-2",
      pdf: fakePdf("Alpha.pdf"),
      path: "/lib/a.pdf",
      name: "Alpha.pdf",
      zoom: null,
      currentPage: 1,
    });

    const first = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a1);
    const second = upsertOpenPdf(first.pool, a2);
    expect(second.pool.entries.map((entry) => entry.key)).toEqual(["doc-2"]);
    expect(second.evicted.map((entry) => entry.key)).toEqual(["doc-1"]);
  });

  test("replaces prior ephemeral browser files without touching path-backed PDFs", () => {
    const backed = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("Backed.pdf"),
      path: "/lib/backed.pdf",
      name: "Backed.pdf",
      zoom: 1,
      currentPage: 1,
    });
    const e1 = createOpenPdfEntry({
      key: "doc-2",
      pdf: fakePdf("Temp1.pdf"),
      name: "Temp1.pdf",
      zoom: 1,
      currentPage: 1,
    });
    const e2 = createOpenPdfEntry({
      key: "doc-3",
      pdf: fakePdf("Temp2.pdf"),
      name: "Temp2.pdf",
      zoom: 1,
      currentPage: 1,
    });

    let pool = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, backed).pool;
    pool = upsertOpenPdf(pool, e1).pool;
    const res = upsertOpenPdf(pool, e2);

    expect(res.evicted.map((entry) => entry.key)).toEqual(["doc-2"]);
    expect(res.pool.entries.map((entry) => entry.key)).toEqual(["doc-1", "doc-3"]);
  });

  test("evicting an inactive PDF leaves the active PDF untouched", () => {
    const a = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("A.pdf"),
      path: "/lib/a.pdf",
      name: "A.pdf",
      zoom: 1,
      currentPage: 1,
    });
    const b = createOpenPdfEntry({
      key: "doc-2",
      pdf: fakePdf("B.pdf"),
      path: "/lib/b.pdf",
      name: "B.pdf",
      zoom: 1,
      currentPage: 1,
    });

    let pool = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a).pool;
    pool = upsertOpenPdf(pool, b).pool;

    const removed = removeOpenPdfByPath(pool, "/lib/a.pdf");
    expect(removed.evicted?.key).toBe("doc-1");
    expect(removed.pool.activeKey).toBe("doc-2");
    expect(removed.pool.entries.map((entry) => entry.key)).toEqual(["doc-2"]);
  });

  test("evicting the active PDF clears activeKey while preserving other entries", () => {
    const a = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("A.pdf"),
      path: "/lib/a.pdf",
      name: "A.pdf",
      zoom: 1,
      currentPage: 1,
    });
    const b = createOpenPdfEntry({
      key: "doc-2",
      pdf: fakePdf("B.pdf"),
      path: "/lib/b.pdf",
      name: "B.pdf",
      zoom: 1,
      currentPage: 1,
    });

    let pool = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a).pool;
    pool = upsertOpenPdf(pool, b).pool;

    const removed = removeOpenPdfByPath(pool, "/lib/b.pdf");
    expect(removed.evicted?.key).toBe("doc-2");
    expect(removed.pool.activeKey).toBeNull();
    expect(removed.pool.entries.map((entry) => entry.key)).toEqual(["doc-1"]);
  });

  test("syncs library renames in place without changing keys", () => {
    const a = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("Old.pdf"),
      path: "/lib/a.pdf",
      name: "Old.pdf",
      zoom: 1,
      currentPage: 1,
    });
    const pool = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a).pool;
    const synced = syncOpenPdfNames(pool, new Map([["/lib/a.pdf", "New.pdf"]]));
    expect(synced.entries[0]?.key).toBe("doc-1");
    expect(synced.entries[0]?.name).toBe("New.pdf");
    // Unchanged names return the same pool object.
    expect(syncOpenPdfNames(synced, new Map([["/lib/a.pdf", "New.pdf"]]))).toBe(synced);
  });

  test("updates an entry's zoom/page and clears the pool cleanly", () => {
    const a = createOpenPdfEntry({
      key: "doc-1",
      pdf: fakePdf("A.pdf"),
      path: "/lib/a.pdf",
      name: "A.pdf",
      zoom: null,
      currentPage: 1,
    });
    let pool = upsertOpenPdf(EMPTY_OPEN_PDF_POOL, a).pool;
    pool = updateOpenPdf(pool, "doc-1", { zoom: 1.35, currentPage: 4 });
    expect(activeOpenPdf(pool)?.zoom).toBe(1.35);
    expect(activeOpenPdf(pool)?.currentPage).toBe(4);
    expect(updateOpenPdf(pool, "doc-1", { zoom: 1.35, currentPage: 4 })).toBe(pool);

    const cleared = clearOpenPdfPool(pool);
    expect(cleared.pool).toEqual(EMPTY_OPEN_PDF_POOL);
    expect(cleared.evicted).toHaveLength(1);
  });
});
