/**
 * The pool of PDF documents kept open in a viewer window.
 *
 * Switching between open PDFs must not throw away the parsed pdf.js object
 * graph, the rendered page canvases, or the scroll position of the document
 * being left. Instead, every opened PDF stays in this pool — with its own
 * stable React key, zoom, reading page, and zoom-pan offset — until its tab
 * is explicitly closed, detached to another window, or deleted.
 *
 * Pure state transitions live here so the pool's identity, deduplication,
 * rename, and eviction rules can be tested without React or pdf.js.
 */
import type { LoadedPdf } from "./pdf";
import { NO_PAN, type PanPoint } from "./zoomPan";

export type OpenPdfEntry = {
  /** Stable unique identity for React keys (never changes when renamed). */
  readonly key: string;
  /** The parsed pdf.js document and its pages. */
  readonly pdf: LoadedPdf;
  /** Canonical library path, or undefined for an ephemeral browser File. */
  readonly path?: string;
  /** Current display name for the document. */
  readonly name: string;
  /** Last zoom this PDF was viewed at, or null before its first fit-width runs. */
  readonly zoom: number | null;
  /** Last reading page (1-based) this PDF was on. */
  readonly currentPage: number;
  /** Last zoom-pan offset this PDF's page column carried. */
  readonly pan: PanPoint;
};

export type OpenPdfPool = {
  readonly entries: readonly OpenPdfEntry[];
  readonly activeKey: string | null;
};

export type OpenPdfPatch = {
  name?: string;
  zoom?: number | null;
  currentPage?: number;
  pan?: PanPoint;
};

export const EMPTY_OPEN_PDF_POOL: OpenPdfPool = {
  entries: [],
  activeKey: null,
};

/** The open entry matching a library path, or null when not loaded yet. */
export function findOpenPdfByPath(
  pool: OpenPdfPool,
  path: string | null | undefined,
): OpenPdfEntry | null {
  if (!path) return null;
  return pool.entries.find((entry) => entry.path === path) ?? null;
}

/** The currently visible entry, or null when no PDF is shown. */
export function activeOpenPdf(pool: OpenPdfPool): OpenPdfEntry | null {
  if (pool.activeKey === null) return null;
  return pool.entries.find((entry) => entry.key === pool.activeKey) ?? null;
}

function patchEntry(entry: OpenPdfEntry, patch?: OpenPdfPatch): OpenPdfEntry {
  if (!patch) return entry;
  const name = patch.name !== undefined ? patch.name : entry.name;
  const zoom = patch.zoom !== undefined ? patch.zoom : entry.zoom;
  const currentPage = patch.currentPage !== undefined ? patch.currentPage : entry.currentPage;
  const pan = patch.pan !== undefined ? patch.pan : entry.pan;
  if (
    name === entry.name &&
    zoom === entry.zoom &&
    currentPage === entry.currentPage &&
    pan.x === entry.pan.x &&
    pan.y === entry.pan.y
  ) {
    return entry;
  }
  return { ...entry, name, zoom, currentPage, pan };
}

/**
 * Add a newly loaded PDF to the pool and make it active.
 *
 * All previously opened path-backed PDFs stay mounted in the pool. If an entry
 * already exists for the same `path`, it is replaced and returned in `evicted`
 * so the caller can release its pdf.js resources. Ephemeral browser files
 * (which have no `path` and therefore no tab to switch back to) replace any
 * prior ephemeral entry so they do not leak.
 */
export function upsertOpenPdf(
  pool: OpenPdfPool,
  incoming: OpenPdfEntry,
  leavingPatch?: OpenPdfPatch,
): { pool: OpenPdfPool; evicted: OpenPdfEntry[] } {
  const evicted: OpenPdfEntry[] = [];
  const nextEntries: OpenPdfEntry[] = [];
  let replaced = false;

  for (const current of pool.entries) {
    const updated =
      current.key === pool.activeKey ? patchEntry(current, leavingPatch) : current;
    const samePath = incoming.path !== undefined && updated.path === incoming.path;
    const bothEphemeral = incoming.path === undefined && updated.path === undefined;
    if (samePath || bothEphemeral) {
      evicted.push(updated);
      if (!replaced) {
        nextEntries.push(incoming);
        replaced = true;
      }
      continue;
    }
    nextEntries.push(updated);
  }

  if (!replaced) nextEntries.push(incoming);

  return {
    pool: { entries: nextEntries, activeKey: incoming.key },
    evicted,
  };
}

/**
 * Switch the active PDF to an entry already in the pool, optionally saving the
 * leaving entry's latest view state and updating the target's display name.
 */
export function activateOpenPdf(
  pool: OpenPdfPool,
  targetKey: string,
  options: { leavingPatch?: OpenPdfPatch; targetPatch?: OpenPdfPatch } = {},
): OpenPdfPool {
  if (!pool.entries.some((entry) => entry.key === targetKey)) return pool;
  let changed = pool.activeKey !== targetKey;
  const nextEntries = pool.entries.map((entry) => {
    let next = entry;
    if (entry.key === pool.activeKey && entry.key !== targetKey && options.leavingPatch) {
      next = patchEntry(next, options.leavingPatch);
    }
    if (entry.key === targetKey && options.targetPatch) {
      next = patchEntry(next, options.targetPatch);
    }
    if (next !== entry) changed = true;
    return next;
  });
  if (!changed) return pool;
  return { entries: nextEntries, activeKey: targetKey };
}

/** Update fields on a specific entry without disturbing any other entry. */
export function updateOpenPdf(
  pool: OpenPdfPool,
  key: string,
  patch: OpenPdfPatch,
): OpenPdfPool {
  let changed = false;
  const nextEntries = pool.entries.map((entry) => {
    if (entry.key !== key) return entry;
    const next = patchEntry(entry, patch);
    if (next !== entry) changed = true;
    return next;
  });
  return changed ? { ...pool, entries: nextEntries } : pool;
}

/** Sync display names from the library into open entries without remounting them. */
export function syncOpenPdfNames(
  pool: OpenPdfPool,
  namesByPath: ReadonlyMap<string, string>,
): OpenPdfPool {
  let changed = false;
  const nextEntries = pool.entries.map((entry) => {
    if (!entry.path) return entry;
    const nextName = namesByPath.get(entry.path);
    if (!nextName || nextName === entry.name) return entry;
    changed = true;
    return { ...entry, name: nextName };
  });
  return changed ? { ...pool, entries: nextEntries } : pool;
}

/**
 * Evict an open PDF by path (e.g. when its tab is closed, detached, or deleted).
 *
 * If the evicted entry was active, `activeKey` becomes `null` so the caller can
 * activate the neighbour tab or show the empty state; otherwise the active PDF
 * stays untouched.
 */
export function removeOpenPdfByPath(
  pool: OpenPdfPool,
  path: string,
): { pool: OpenPdfPool; evicted: OpenPdfEntry | null } {
  const index = pool.entries.findIndex((entry) => entry.path === path);
  if (index < 0) return { pool, evicted: null };
  const evicted = pool.entries[index]!;
  const nextEntries = pool.entries.filter((_, i) => i !== index);
  const nextActiveKey = pool.activeKey === evicted.key ? null : pool.activeKey;
  return {
    pool: { entries: nextEntries, activeKey: nextActiveKey },
    evicted,
  };
}

/** Evict every open PDF in the pool (when the last tab closes or window unmounts). */
export function clearOpenPdfPool(
  pool: OpenPdfPool,
): { pool: OpenPdfPool; evicted: readonly OpenPdfEntry[] } {
  if (pool.entries.length === 0 && pool.activeKey === null) {
    return { pool, evicted: [] };
  }
  return {
    pool: EMPTY_OPEN_PDF_POOL,
    evicted: pool.entries,
  };
}

/** Convenience factory with default pan. */
export function createOpenPdfEntry(params: {
  key: string;
  pdf: LoadedPdf;
  path?: string;
  name: string;
  zoom: number | null;
  currentPage: number;
  pan?: PanPoint;
}): OpenPdfEntry {
  return {
    key: params.key,
    pdf: params.pdf,
    path: params.path,
    name: params.name,
    zoom: params.zoom,
    currentPage: params.currentPage,
    pan: params.pan ?? NO_PAN,
  };
}
