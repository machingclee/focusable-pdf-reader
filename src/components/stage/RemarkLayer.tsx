/**
 * A note badge per saved strip, on the passage it belongs to.
 *
 * Every saved strip gets one, written about or not: the row exists because the
 * reader saved the passage, and the badge is how they can see on the page that
 * they did. Which strips wear one is `badgedStrips`' decision — this file only
 * draws them, and draws a strip whose note is still blank hollow (`is-blank`) so
 * "saved" and "written about" are told apart without hovering.
 *
 * A layer of its own, above the veil: in focus mode the band covers the strip the
 * badge sits on, and a badge under it could not be clicked. Its position is not
 * CSS's to work out — a layer cannot ride the page's own scroll — so every badge
 * registers its element here and `useBandLayout` places it.
 *
 * One control, two actions: a click shows the note in the notes column, a
 * double-click puts the strip on the page.
 */
import type { MouseEvent as ReactMouseEvent } from "react";
import { StickyNote } from "lucide-react";
import type { Note } from "../../types/dto";
import { hasNoteText, noteSummary } from "../../notesText";

/** What a badge says when its strip was saved but nothing was written yet. */
const BLANK_LABEL = "saved, no note written yet";

export type RemarkLayerProps = {
  /** The strips wearing a badge, in draw order. */
  strips: Note[];
  /** Hand a badge's element to the layout pass, or `null` when it unmounts. */
  registerNode: (id: number, node: HTMLButtonElement | null) => void;
  onRemarkClick: (strip: Note, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onRemarkDoubleClick: (strip: Note) => void;
};

export function RemarkLayer({
  strips,
  registerNode,
  onRemarkClick,
  onRemarkDoubleClick,
}: RemarkLayerProps) {
  return (
    <div className="remark-layer" role="group" aria-label="Notes of this PDF">
      {strips.map((strip) => {
        const written = hasNoteText(strip.remark);
        // The hover hint carries a line of the note; a blank strip has none, and
        // saying so is more use than an em dash after the page number.
        const what = written ? noteSummary(strip.remark, 140) : BLANK_LABEL;
        return (
          <button
            key={strip.id}
            type="button"
            ref={(node) => registerNode(strip.id, node)}
            className={`remark-marker${written ? "" : " is-blank"}`}
            title={`Page ${strip.page_number} — ${what}\nClick to show it in Notes of this PDF, double-click to put the strip on the page.`}
            aria-label={`Note on page ${strip.page_number}: ${written ? noteSummary(strip.remark, 60) : BLANK_LABEL}. Click to show it in Notes of this PDF, double-click to put the strip on the page.`}
            onClick={(event) => onRemarkClick(strip, event)}
            onDoubleClick={() => onRemarkDoubleClick(strip)}
          >
            {/* The face is what grows under the pointer; the line below it
            must keep the length the strip gave it. */}
            <span className="remark-marker-face">
              <StickyNote size={14} aria-hidden />
            </span>
          </button>
        );
      })}
    </div>
  );
}
