/**
 * What the page is shown at: the page layout, the zoom steppers and readout,
 * Fit, and the PDF dark mode toggle.
 *
 * The steppers are icons rather than the `−` / `+` characters: a glyph sits on
 * the font's baseline in whatever width the font gives it, so the two halves of
 * one control were different sizes and neither was centred in its square. A 15px
 * stroked icon is the same mark in both, inside the row's own pill height
 * (`.zoom-step`). The two steppers and their readout sit inside `.zoom-stepper`
 * with zero gap so they read as one compact control.
 *
 * Find is not here. ⌘F opens the box (and the Edit menu's Find, Find Next and
 * Find Previous do the same by accelerator), so a button would only be a second
 * way to do what the chord already does — and there is nothing for it to say:
 * the box is on screen or it is not.
 *
 * The layout, dark mode and readout are the viewer slice's; the zoom moves are
 * commands, because each one measures the page area before it changes anything.
 */
import { Minus, Moon, Plus } from "lucide-react";
import { PageLayoutMenu } from "../PageLayoutMenu";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import { selectPageCount } from "../../store/slices/documentSlice";
import {
  pdfDarkModeToggled,
  selectPageLayout,
  selectPdfDarkMode,
  selectZoom,
} from "../../store/slices/viewerSlice";
import { useViewerCommands } from "../app/viewerCommands";
import { ZOOM_STEP } from "../../viewerLimits";

export function ZoomControls() {
  const dispatch = useAppDispatch();
  const enabled = useAppSelector(selectPageCount) > 0;
  const layout = useAppSelector(selectPageLayout);
  const zoom = useAppSelector(selectZoom);
  const pdfDarkMode = useAppSelector(selectPdfDarkMode);
  const { chooseLayout, zoomBy, fitWidth } = useViewerCommands();

  return (
    <div className="toolbar-cluster">
      <PageLayoutMenu layout={layout} onChange={chooseLayout} />
      <div className="zoom-stepper">
        <button
          className="icon zoom-step"
          onClick={() => zoomBy(1 / ZOOM_STEP)}
          disabled={!enabled}
          aria-label="Zoom out"
        >
          <Minus size={15} aria-hidden />
        </button>
        <span className="zoom-readout">{Math.round(zoom * 100)}%</span>
        <button
          className="icon zoom-step"
          onClick={() => zoomBy(ZOOM_STEP)}
          disabled={!enabled}
          aria-label="Zoom in"
        >
          <Plus size={15} aria-hidden />
        </button>
      </div>
      <button className="ghost" onClick={() => fitWidth()} disabled={!enabled}>
        Fit
      </button>
      <button
        type="button"
        className={`icon zoom-step pdf-dark-toggle${pdfDarkMode ? " active" : ""}`}
        onClick={() => dispatch(pdfDarkModeToggled())}
        aria-pressed={pdfDarkMode}
        aria-label="Dark mode"
        title={pdfDarkMode ? "Switch PDF to light mode" : "Switch PDF to dark mode"}
      >
        <Moon size={15} aria-hidden />
      </button>
    </div>
  );
}
