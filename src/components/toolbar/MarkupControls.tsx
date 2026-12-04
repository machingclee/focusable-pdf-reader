/**
 * The two settings that belong to the marking tools rather than to the page: the
 * highlight pen's brush, and the blur the veil outside the reading strip wears.
 *
 * There are no tool buttons here. The pen is `H` (and the page's right-click
 * menus), the annotation tool is `A` (and the same menus), so a pair of buttons
 * said nothing the reader could not reach faster — and the pen's brush only has
 * anything to size once the pen is already down, which is why it appears with the
 * tool rather than beside a button that would arm it.
 *
 * The pen and the brush are the viewer slice's; the blur is the same slice's.
 */
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import { selectPageCount } from "../../store/slices/documentSlice";
import {
  selectHighlightBrush,
  selectHighlightMode,
  highlightBrushChanged,
  stripBlurChanged,
} from "../../store/slices/viewerSlice";
import { MAX_BLUR, MIN_BLUR } from "../../viewerLimits";
import { MAX_BRUSH_PT, MIN_BRUSH_PT } from "../../stripHighlight";

export function MarkupControls() {
  const dispatch = useAppDispatch();
  const enabled = useAppSelector(selectPageCount) > 0;
  const highlightMode = useAppSelector(selectHighlightMode);
  const brush = useAppSelector(selectHighlightBrush);
  const blur = useAppSelector((state) => state.viewer.stripBlur);

  return (
    <div className="toolbar-cluster">
      {highlightMode && (
        <label className="strip-control" title="Brush size">
          <span>{brush}</span>
          <input
            type="range"
            min={MIN_BRUSH_PT}
            max={MAX_BRUSH_PT}
            value={brush}
            aria-label="Brush size"
            onChange={(event) => dispatch(highlightBrushChanged(Number(event.target.value)))}
          />
        </label>
      )}
      <label className="strip-control strip-blur" title="Backdrop blur on the veil outside the reading strip.">
        <span>Blur</span>
        <input
          type="range"
          min={MIN_BLUR}
          max={MAX_BLUR}
          value={Math.round(blur)}
          disabled={!enabled}
          aria-label="Blur"
          onChange={(event) => dispatch(stripBlurChanged(Number(event.target.value)))}
        />
        <span className="strip-readout">{Math.round(blur)} px</span>
      </label>
    </div>
  );
}
