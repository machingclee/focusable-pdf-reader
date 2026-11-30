/**
 * Where one document's notes list was left, so that coming back to it is coming back
 * rather than starting over.
 *
 * The Dashboard draws a list per selected document: choosing another document in the
 * rail mounts a fresh `StripList` (a different document is a different list, and the
 * local editing state must not cross over), and everything the list kept in its own
 * state starts again at the defaults — every folder closed, the list at its top.
 * Those defaults are right for a document nobody has opened, and wrong for the one
 * the reader was in a click ago: the rail is a place to look around in, and looking at
 * the next document must not throw away the folds and the scroll of the last one.
 *
 * So the two things that make a list a *place* are kept here, beside the component
 * rather than inside it, keyed by document id: which groups the reader had opened, and
 * how far down the list it stood. `StripList` reads them when it mounts and writes
 * them as they change.
 *
 * Module state, like `documentTagClipboard.ts`: it is one window's browsing place, and
 * it lives as long as the window does. Persisting it would put the reader at an offset
 * measured against a layout from another launch — and the library is exactly where
 * starting at the beginning is right.
 *
 * Kept free of the DOM and React: the set copy, the round and the clamp are the whole
 * rule, which is what lets them be held still in the tests without a scroller.
 */
import type { GroupId } from "./folderCollapse";

/** One document's list as the reader left it. */
type NotesListPlace = {
  /** The groups that were open. Empty is the list's own default: all closed. */
  open: Set<GroupId>;
  /** The list's resting offset, in whole CSS px. */
  top: number;
};

/** Every document the reader has visited, by id. */
const places = new Map<number, NotesListPlace>();

/** One document's place, made on first use. */
function placeOf(documentId: number): NotesListPlace {
  const existing = places.get(documentId);
  if (existing) return existing;
  const fresh: NotesListPlace = { open: new Set(), top: 0 };
  places.set(documentId, fresh);
  return fresh;
}

/**
 * The groups this document's list had open.
 *
 * A copy, so a list that mutates the set it was handed — every fold in the board goes
 * through `toggleGroup`, which makes a new set, but nothing says one always will —
 * cannot write its own history back through the memory. A document nobody has visited
 * answers the empty set, which is the list's own default.
 */
export function rememberedOpenGroups(documentId: number): Set<GroupId> {
  const place = places.get(documentId);
  return place ? new Set(place.open) : new Set();
}

/** Remember the groups this document's list has open — including none of them. */
export function rememberOpenGroups(
  documentId: number,
  open: ReadonlySet<GroupId>,
): void {
  placeOf(documentId).open = new Set(open);
}

/** The offset this document's list stood at, in whole CSS px; zero when unknown. */
export function rememberedListTop(documentId: number): number {
  return places.get(documentId)?.top ?? 0;
}

/**
 * Remember where this document's list stands.
 *
 * Rounded and flattened the way a scroller reports: a webview hands back fractions of
 * a pixel on a trackpad and a negative offset for an elastic overscroll, and a place
 * is the whole non-negative pixel the reader can come back to. A value that is not a
 * number is not a place, so it is dropped rather than written down as the top.
 */
export function rememberListTop(documentId: number, top: number): void {
  if (!Number.isFinite(top)) return;
  placeOf(documentId).top = Math.max(0, Math.round(top));
}

/**
 * The offset to write when the list comes back.
 *
 * Clamped to what the list accepts *now*, because notes can have been saved or deleted
 * since the offset was taken. A place past the end of a shorter list is where the
 * reader would land today, not a number nobody can see.
 */
export function restoreListTop(top: number, maxScrollTop: number): number {
  if (!Number.isFinite(top)) return 0;
  const limit = Number.isFinite(maxScrollTop) ? Math.max(0, Math.round(maxScrollTop)) : 0;
  return Math.min(Math.max(0, Math.round(top)), limit);
}

/** Forget a document's list: it is gone from the library, so its place is too. */
export function forgetNotesListPlace(documentId: number): void {
  places.delete(documentId);
}
