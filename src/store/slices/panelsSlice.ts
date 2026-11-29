import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { DEFAULT_NOTES_PANEL } from "../../notesPanel";
import { DEFAULT_EVENT_LOG_PANEL } from "../../eventLogPanel";

/**
 * The columns docked beside the page, and the receipts that appear over it.
 *
 * A column's open state and width are read by three different things — the column
 * itself, the toolbar button that toggles it, and the page area that gives up the
 * width — which is exactly the shape of state that a component's own `useState`
 * makes awkward: it has to be threaded through every level between them. In the
 * store, each of those reads the one field it needs.
 *
 * The widths are the *remembered* values. The backend is the durable copy
 * (`useDockedColumnWidth` writes it), and this is the live one a drag moves.
 */
/**
 * A strip a place in the page's history names, as a request to the notes column.
 *
 * The column answers it with the mark a badge's click leaves — the ring, the wobble,
 * the folder opened — so arriving back at a note is *shown* to be about that note.
 * Unlike a reveal it does not have to move the list: a step has already scrolled the
 * column to where the reader left it, and that offset is part of the place.
 */
export type StripMark = {
  /** The strip the place names, or null when it names none. */
  id: number | null;
  /**
   * Put the card on the list's line as well.
   *
   * For a place that has no column offset to be put back to — the column was never on
   * screen when it was recorded — pointing at a card nobody can see answers nothing,
   * so the card is found the way a badge finds it.
   */
  place: boolean;
  /**
   * Always advances, so the same answer twice is still two answers.
   *
   * Without something in the request that differs, stepping onto the same note twice
   * would change no field, move no prop, and leave the column sitting still: the mark
   * would play the first time and never again. It is also what lets a place that names
   * *no* strip be answered — dropping the mark — instead of being ignored as "no
   * request".
   */
  seq: number;
};

export type PanelsState = {
  notesOpen: boolean;
  notesWidth: number;
  /** The column lives in its own window: the inline one is not drawn. */
  notesDetached: boolean;
  /** A strip a note badge asked the column to show. */
  revealStripId: number | null;
  /**
   * The strip the reader's *place* names, waiting for the column to answer it.
   *
   * Written by every step of the scroll history — `null` id included, for a place that
   * names no strip — and cleared by the column once it has pointed at (or dropped) the
   * mark.
   */
  markedStrip: StripMark | null;
  /** A strip that was just saved: its card should take the caret. */
  pendingEditId: number | null;
  eventLogOpen: boolean;
  eventLogWidth: number;
  /** A confirmation that clears itself, e.g. after a save. */
  toast: string | null;
};

const initialState: PanelsState = {
  notesOpen: false,
  notesWidth: DEFAULT_NOTES_PANEL,
  notesDetached: false,
  revealStripId: null,
  markedStrip: null,
  pendingEditId: null,
  eventLogOpen: false,
  eventLogWidth: DEFAULT_EVENT_LOG_PANEL,
  toast: null,
};

const panelsSlice = createSlice({
  name: "panels",
  initialState,
  reducers: {
    notesPanelToggled(state) {
      state.notesOpen = !state.notesOpen;
    },
    notesPanelOpened(state, action: PayloadAction<boolean>) {
      state.notesOpen = action.payload;
    },
    notesPanelWidthChanged(state, action: PayloadAction<number>) {
      state.notesWidth = Math.max(0, Math.round(action.payload));
    },
    notesDetachedChanged(state, action: PayloadAction<boolean>) {
      state.notesDetached = action.payload;
      // Popped out, the inline column is not drawn, so it is not open either.
      if (action.payload) state.notesOpen = false;
    },
    stripRevealed(state, action: PayloadAction<number | null>) {
      state.revealStripId = action.payload;
    },
    /**
     * The place the reader has stepped to names this strip (or none).
     *
     * `null` clears a request that was never answered — the column went away with it
     * still standing. Anything else becomes a fresh request: the sequence advances even
     * when the strip is the one already asked for, which is what makes a second step
     * onto the same note wobble again.
     */
    stripMarked(
      state,
      action: PayloadAction<{ id: number | null; place?: boolean } | null>,
    ) {
      const ask = action.payload;
      if (!ask) {
        state.markedStrip = null;
        return;
      }
      state.markedStrip = {
        id: ask.id,
        place: ask.place ?? false,
        seq: (state.markedStrip?.seq ?? 0) + 1,
      };
    },
    pendingEditChanged(state, action: PayloadAction<number | null>) {
      state.pendingEditId = action.payload;
    },
    eventLogToggled(state) {
      state.eventLogOpen = !state.eventLogOpen;
    },
    eventLogOpened(state, action: PayloadAction<boolean>) {
      state.eventLogOpen = action.payload;
    },
    eventLogWidthChanged(state, action: PayloadAction<number>) {
      state.eventLogWidth = Math.max(0, Math.round(action.payload));
    },
    toastShown(state, action: PayloadAction<string | null>) {
      state.toast = action.payload;
    },
  },
});

export const {
  notesPanelToggled,
  notesPanelOpened,
  notesPanelWidthChanged,
  notesDetachedChanged,
  stripRevealed,
  stripMarked,
  pendingEditChanged,
  eventLogToggled,
  eventLogOpened,
  eventLogWidthChanged,
  toastShown,
} = panelsSlice.actions;

export default panelsSlice.reducer;

type WithPanels = { panels: PanelsState };
export const selectPanels = (state: WithPanels) => state.panels;
export const selectNotesOpen = (state: WithPanels) => state.panels.notesOpen;
export const selectNotesWidth = (state: WithPanels) => state.panels.notesWidth;
export const selectNotesDetached = (state: WithPanels) => state.panels.notesDetached;
export const selectRevealStripId = (state: WithPanels) => state.panels.revealStripId;
export const selectMarkedStrip = (state: WithPanels) => state.panels.markedStrip;
export const selectPendingEditId = (state: WithPanels) => state.panels.pendingEditId;
export const selectEventLogOpen = (state: WithPanels) => state.panels.eventLogOpen;
export const selectEventLogWidth = (state: WithPanels) => state.panels.eventLogWidth;
export const selectToast = (state: WithPanels) => state.panels.toast;
