//! Track a detached PDF viewer window being dragged by its top bar so it can
//! dock back into the main window's PDF tab bar.
//!
//! Native window dragging (`start_dragging` → `performWindowDragWithEvent:` on
//! macOS, `WM_NCLBUTTONDOWN` on Windows) runs an OS modal loop that consumes
//! DOM pointer events inside the dragged webview. While that modal loop runs,
//! a lightweight watcher polls the live OS cursor position and primary mouse
//! button state without touching the main thread, converts the cursor into the
//! main window's logical viewport coordinates, and emits `window-dock:move` and
//! `window-dock:drop` to `"main"`.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

/// Event emitted to `"main"` while a detached viewer window is dragged past the
/// move threshold.
pub const EVENT_MOVE: &str = "window-dock:move";
/// Event emitted to `"main"` when the primary mouse button is released after
/// dragging a detached viewer window past the move threshold.
pub const EVENT_DROP: &str = "window-dock:drop";
/// Event emitted to `"main"` if a tracked drag is cancelled (e.g. the dragged
/// window closes mid-drag).
pub const EVENT_CANCEL: &str = "window-dock:cancel";

/// Minimum logical-pixel movement before a titlebar press counts as a drag
/// rather than a simple click to focus.
const DRAG_MOVE_THRESHOLD_PX: f64 = 6.0;
/// Polling cadence while a dockable window drag is active (~120 Hz for smooth
/// window tracking and responsive tab sliding).
const POLL_INTERVAL: Duration = Duration::from_millis(8);
/// Defensive upper bound on a single drag watcher so a stuck state cannot leak.
const MAX_WATCH_DURATION: Duration = Duration::from_secs(300);
/// Delay before ensuring a dropped window that was not docked is visible again.
const RESTORE_SAFETY_DELAY: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockDragDocument {
    pub document_id: Option<i64>,
    pub file_path: String,
    pub document_name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockDragEventPayload {
    pub source_label: String,
    pub document_id: Option<i64>,
    pub file_path: String,
    pub document_name: String,
    /// Cursor position relative to the `"main"` window's content origin in CSS pixels.
    pub client_x: f64,
    pub client_y: f64,
    /// True once the cursor moved at least `DRAG_MOVE_THRESHOLD_PX` from press.
    pub moved: bool,
}

#[derive(Default)]
struct ActiveDrag {
    next_session: u64,
    active: Option<(u64, String)>,
}

/// Tracks the single in-flight dockable window drag, if any.
#[derive(Default)]
pub struct WindowDockState {
    inner: Mutex<ActiveDrag>,
}

impl WindowDockState {
    fn begin(&self, source_label: String) -> u64 {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.next_session = guard.next_session.wrapping_add(1).max(1);
        let session = guard.next_session;
        guard.active = Some((session, source_label));
        session
    }

    fn is_active(&self, session: u64) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.active.as_ref().is_some_and(|(id, _)| *id == session)
    }

    fn is_source_active(&self, label: &str) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.active.as_ref().is_some_and(|(_, src)| src == label)
    }

    fn finish(&self, session: u64) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.active.as_ref().is_some_and(|(id, _)| *id == session) {
            guard.active = None;
            true
        } else {
            false
        }
    }

    /// Cancel an active drag belonging to `label` (called when a window closes).
    pub fn cancel_for_window(&self, label: &str) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.active.as_ref().is_some_and(|(_, src)| src == label) {
            guard.active = None;
            true
        } else {
            false
        }
    }
}

/// Convert a global logical top-left cursor position into target-window client
/// coordinates given the target window's content origin in logical pixels.
#[allow(dead_code)]
pub fn client_point_from_logical(
    cursor: (f64, f64),
    origin_logical: (f64, f64),
) -> (f64, f64) {
    (cursor.0 - origin_logical.0, cursor.1 - origin_logical.1)
}

/// Convert a global physical cursor position into target-window logical client
/// coordinates given the target window's physical content origin and scale factor.
#[allow(dead_code)]
pub fn client_point_from_physical(
    cursor_phys: (f64, f64),
    origin_phys: (f64, f64),
    scale_factor: f64,
) -> (f64, f64) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (
        (cursor_phys.0 - origin_phys.0) / scale,
        (cursor_phys.1 - origin_phys.1) / scale,
    )
}

/// Whether the pointer moved far enough from its initial position to count as a drag.
pub fn drag_exceeded_threshold(start: (f64, f64), current: (f64, f64)) -> bool {
    (current.0 - start.0).hypot(current.1 - start.1) >= DRAG_MOVE_THRESHOLD_PX
}

/// Whether two client points differ by at least half a CSS pixel.
pub fn point_changed(a: (f64, f64), b: (f64, f64)) -> bool {
    (a.0 - b.0).abs() >= 0.5 || (a.1 - b.1).abs() >= 0.5
}

/// Computes the next window origin from the current cursor position and the
/// grab offset recorded at drag start.
pub fn next_window_origin(cursor: (f64, f64), grab_offset: (f64, f64)) -> (f64, f64) {
    (cursor.0 - grab_offset.0, cursor.1 - grab_offset.1)
}

/// Captured geometry of the `"main"` window at drag start (main does not move
/// while the user drags a different window).
#[derive(Clone, Copy)]
struct TargetOrigin {
    /// Logical origin on macOS; physical origin on Windows.
    x: f64,
    y: f64,
    #[allow(dead_code)]
    scale_factor: f64,
}

/// Captured handle and pointer-to-origin grab offset for moving the dragged
/// subwindow directly without entering an OS modal drag loop that aborts when
/// the window collapses to alpha 0 over the main tab bar.
#[derive(Clone, Copy)]
struct WindowMoveSession {
    #[allow(dead_code)]
    raw_handle: usize,
    #[allow(dead_code)]
    grab_dx: f64,
    #[allow(dead_code)]
    grab_dy: f64,
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{client_point_from_logical, next_window_origin, TargetOrigin, WindowMoveSession};
    use objc2_app_kit::{NSEvent, NSWindow};
    use objc2_foundation::NSPoint;
    use tauri::{AppHandle, Manager};

    /// `kCGEventSourceStateCombinedSessionState`: reflects the real mouse
    /// button state (including user left/right swap) and never drops early when
    /// an NSWindow's alpha is set to 0.
    const CG_EVENT_SOURCE_COMBINED_SESSION_STATE: i32 = 0;
    const CG_MOUSE_BUTTON_LEFT: u32 = 0;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGDisplayPixelsHigh(display: u32) -> usize;
        fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
    }

    pub fn make_target_origin(inner_pos_phys: (i32, i32), scale_factor: f64) -> TargetOrigin {
        let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
            scale_factor
        } else {
            1.0
        };
        TargetOrigin {
            x: inner_pos_phys.0 as f64 / scale,
            y: inner_pos_phys.1 as f64 / scale,
            scale_factor: scale,
        }
    }

    pub fn read_cursor_in_target(target: TargetOrigin) -> Option<(f64, f64)> {
        let point = NSEvent::mouseLocation();
        let main_height = unsafe { CGDisplayPixelsHigh(CGMainDisplayID()) as f64 };
        let logical_top_left = (point.x, main_height - point.y);
        Some(client_point_from_logical(logical_top_left, (target.x, target.y)))
    }

    pub fn primary_mouse_button_down() -> bool {
        unsafe { CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION_STATE, CG_MOUSE_BUTTON_LEFT) }
    }

    pub fn begin_window_move(app: &AppHandle, label: &str) -> Option<WindowMoveSession> {
        let win = app.get_webview_window(label)?;
        let raw = win.ns_window().ok()? as usize;
        let (tx, rx) = std::sync::mpsc::channel();
        let app_main = app.clone();
        let label_main = label.to_string();
        app.run_on_main_thread(move || {
            let origin = app_main.get_webview_window(&label_main).map(|_| {
                let ns_window = unsafe { &*(raw as *const NSWindow) };
                let frame = ns_window.frame();
                (frame.origin.x, frame.origin.y)
            });
            let _ = tx.send(origin);
        })
        .ok()?;
        let (origin_x, origin_y) = rx.recv().ok()??;
        let mouse = NSEvent::mouseLocation();
        Some(WindowMoveSession {
            raw_handle: raw,
            grab_dx: mouse.x - origin_x,
            grab_dy: mouse.y - origin_y,
        })
    }

    pub fn move_window_to_cursor(app: &AppHandle, label: &str, session: WindowMoveSession) {
        let mouse = NSEvent::mouseLocation();
        let (next_x, next_y) = next_window_origin((mouse.x, mouse.y), (session.grab_dx, session.grab_dy));
        let raw = session.raw_handle;
        let app_main = app.clone();
        let label_main = label.to_string();
        let _ = app.run_on_main_thread(move || {
            if app_main.get_webview_window(&label_main).is_none() {
                return;
            }
            let ns_window = unsafe { &*(raw as *const NSWindow) };
            ns_window.setFrameOrigin(NSPoint::new(next_x, next_y));
        });
    }

    /// Hide or restore the dragged window via `alphaValue` while our own drag
    /// loop continues tracking the cursor and moving the window.
    pub fn set_window_collapsed(app: &AppHandle, label: &str, collapsed: bool) {
        let Some(win) = app.get_webview_window(label) else {
            return;
        };
        let Ok(raw) = win.ns_window() else {
            return;
        };
        let raw_addr = raw as usize;
        let app_main = app.clone();
        let label_main = label.to_string();
        let _ = app.run_on_main_thread(move || {
            // Re-verify on the main thread that the window has not been destroyed.
            if app_main.get_webview_window(&label_main).is_none() {
                return;
            }
            let ns_window = unsafe { &*(raw_addr as *const NSWindow) };
            ns_window.setAlphaValue(if collapsed { 0.0 } else { 1.0 });
        });
    }
}

#[cfg(windows)]
mod platform {
    use super::{client_point_from_physical, next_window_origin, TargetOrigin, WindowMoveSession};
    use std::ffi::c_void;
    use tauri::{AppHandle, Manager};

    type HWND = *mut c_void;

    #[repr(C)]
    struct POINT {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    const VK_LBUTTON: i32 = 0x01;
    const VK_RBUTTON: i32 = 0x02;
    const SM_SWAPBUTTON: i32 = 23;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_LAYERED: isize = 0x0008_0000;
    const LWA_ALPHA: u32 = 0x0000_0002;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;

    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(lp_point: *mut POINT) -> i32;
        fn GetWindowRect(h_wnd: HWND, lp_rect: *mut RECT) -> i32;
        fn SetWindowPos(
            h_wnd: HWND,
            h_wnd_insert_after: HWND,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn GetAsyncKeyState(v_key: i32) -> i16;
        fn GetSystemMetrics(n_index: i32) -> i32;
        fn GetWindowLongPtrW(h_wnd: HWND, n_index: i32) -> isize;
        fn SetWindowLongPtrW(h_wnd: HWND, n_index: i32, dw_new_long: isize) -> isize;
        fn SetLayeredWindowAttributes(h_wnd: HWND, cr_key: u32, b_alpha: u8, dw_flags: u32) -> i32;
    }

    pub fn make_target_origin(inner_pos_phys: (i32, i32), scale_factor: f64) -> TargetOrigin {
        TargetOrigin {
            x: inner_pos_phys.0 as f64,
            y: inner_pos_phys.1 as f64,
            scale_factor,
        }
    }

    pub fn read_cursor_in_target(target: TargetOrigin) -> Option<(f64, f64)> {
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) } == 0 {
            return None;
        }
        Some(client_point_from_physical(
            (pt.x as f64, pt.y as f64),
            (target.x, target.y),
            target.scale_factor,
        ))
    }

    pub fn primary_mouse_button_down() -> bool {
        let vk = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
            VK_RBUTTON
        } else {
            VK_LBUTTON
        };
        (unsafe { GetAsyncKeyState(vk) } as u16 & 0x8000) != 0
    }

    pub fn begin_window_move(app: &AppHandle, label: &str) -> Option<WindowMoveSession> {
        let win = app.get_webview_window(label)?;
        let hwnd = win.hwnd().ok()?;
        let hwnd_ptr = hwnd.0 as HWND;
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetWindowRect(hwnd_ptr, &mut rect) } == 0
            || unsafe { GetCursorPos(&mut pt) } == 0
        {
            return None;
        }
        Some(WindowMoveSession {
            raw_handle: hwnd.0 as usize,
            grab_dx: (pt.x - rect.left) as f64,
            grab_dy: (pt.y - rect.top) as f64,
        })
    }

    pub fn move_window_to_cursor(app: &AppHandle, label: &str, session: WindowMoveSession) {
        if app.get_webview_window(label).is_none() {
            return;
        }
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) } == 0 {
            return;
        }
        let (next_x, next_y) = next_window_origin(
            (pt.x as f64, pt.y as f64),
            (session.grab_dx, session.grab_dy),
        );
        unsafe {
            SetWindowPos(
                session.raw_handle as HWND,
                std::ptr::null_mut(),
                next_x.round() as i32,
                next_y.round() as i32,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    /// Make the dragged window invisible via layered alpha while our drag loop
    /// keeps moving the window smoothly.
    pub fn set_window_collapsed(app: &AppHandle, label: &str, collapsed: bool) {
        let Some(win) = app.get_webview_window(label) else {
            return;
        };
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_ptr = hwnd.0 as HWND;
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE);
            if collapsed {
                if (ex_style & WS_EX_LAYERED) == 0 {
                    SetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE, ex_style | WS_EX_LAYERED);
                }
                SetLayeredWindowAttributes(hwnd_ptr, 0, 0, LWA_ALPHA);
            } else {
                SetLayeredWindowAttributes(hwnd_ptr, 0, 255, LWA_ALPHA);
                if (ex_style & WS_EX_LAYERED) != 0 {
                    SetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE, ex_style & !WS_EX_LAYERED);
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    use super::{TargetOrigin, WindowMoveSession};
    use tauri::AppHandle;

    pub fn make_target_origin(inner_pos_phys: (i32, i32), scale_factor: f64) -> TargetOrigin {
        TargetOrigin {
            x: inner_pos_phys.0 as f64,
            y: inner_pos_phys.1 as f64,
            scale_factor,
        }
    }

    pub fn read_cursor_in_target(_target: TargetOrigin) -> Option<(f64, f64)> {
        None
    }

    pub fn primary_mouse_button_down() -> bool {
        false
    }

    pub fn begin_window_move(_app: &AppHandle, _label: &str) -> Option<WindowMoveSession> {
        None
    }

    pub fn move_window_to_cursor(_app: &AppHandle, _label: &str, _session: WindowMoveSession) {}

    pub fn set_window_collapsed(_app: &AppHandle, _label: &str, _collapsed: bool) {}
}

/// Start dragging `window` natively while reporting live cursor coordinates
/// relative to `"main"` so dropping on `"main"`'s PDF tab bar docks the PDF
/// back into the main window.
#[tauri::command]
pub async fn start_dockable_window_drag(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, WindowDockState>,
    document: DockDragDocument,
) -> Result<(), String> {
    let source_label = window.label().to_string();
    let target_origin = if source_label == "main" {
        None
    } else if let Some(main) = app.get_webview_window("main") {
        let visible = main.is_visible().unwrap_or(false);
        let minimized = main.is_minimized().unwrap_or(false);
        if visible && !minimized {
            match (main.inner_position(), main.scale_factor()) {
                (Ok(pos), Ok(scale)) => Some(platform::make_target_origin((pos.x, pos.y), scale)),
                _ => None,
            }
        } else {
            None
        }
    } else {
        None
    };

    let watch_session = target_origin.and_then(|target| {
        let start_point = platform::read_cursor_in_target(target)?;
        let move_session = platform::begin_window_move(&app, &source_label)?;
        let session = state.begin(source_label.clone());
        Some((session, target, start_point, move_session))
    });

    // When `"main"` is not available to dock into (or on platforms without
    // direct window moving), fall back to Tauri's standard native window drag.
    let Some((session, target, start_point, move_session)) = watch_session else {
        return window.start_dragging().map_err(|error| error.to_string());
    };

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let started_at = Instant::now();
        let mut moved = false;
        let mut last_moved_cursor = start_point;
        let mut last_emitted: Option<(f64, f64)> = None;
        let mut last_point = start_point;

        loop {
            tokio::time::sleep(POLL_INTERVAL).await;

            let dock_state = app_handle.state::<WindowDockState>();
            if !dock_state.is_active(session) {
                break;
            }

            if let Some(current) = platform::read_cursor_in_target(target) {
                last_point = current;
                if !moved && drag_exceeded_threshold(start_point, current) {
                    moved = true;
                }
            }

            let still_down = platform::primary_mouse_button_down();
            if still_down && started_at.elapsed() < MAX_WATCH_DURATION {
                if point_changed(last_moved_cursor, last_point) {
                    last_moved_cursor = last_point;
                    platform::move_window_to_cursor(&app_handle, &source_label, move_session);
                }
                if moved
                    && last_emitted
                        .map(|prev| point_changed(prev, last_point))
                        .unwrap_or(true)
                {
                    last_emitted = Some(last_point);
                    let _ = app_handle.emit_to(
                        "main",
                        EVENT_MOVE,
                        DockDragEventPayload {
                            source_label: source_label.clone(),
                            document_id: document.document_id,
                            file_path: document.file_path.clone(),
                            document_name: document.document_name.clone(),
                            client_x: last_point.0,
                            client_y: last_point.1,
                            moved: true,
                        },
                    );
                }
                continue;
            }

            if dock_state.finish(session) {
                if !still_down && moved {
                    let _ = app_handle.emit_to(
                        "main",
                        EVENT_DROP,
                        DockDragEventPayload {
                            source_label: source_label.clone(),
                            document_id: document.document_id,
                            file_path: document.file_path.clone(),
                            document_name: document.document_name.clone(),
                            client_x: last_point.0,
                            client_y: last_point.1,
                            moved: true,
                        },
                    );
                    // Safety net: if the drop did not dock/close the window,
                    // make sure it can never remain invisible.
                    let restore_app = app_handle.clone();
                    let restore_label = source_label.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(RESTORE_SAFETY_DELAY).await;
                        let state = restore_app.state::<WindowDockState>();
                        if !state.is_source_active(&restore_label) {
                            platform::set_window_collapsed(&restore_app, &restore_label, false);
                        }
                    });
                } else if moved {
                    platform::set_window_collapsed(&app_handle, &source_label, false);
                    let _ = app_handle.emit_to("main", EVENT_CANCEL, ());
                }
            }
            break;
        }
    });

    Ok(())
}

/// Collapse (make transparent) or restore the dragged subwindow while it hovers
/// over the main window's PDF tab bar, without breaking the native OS drag loop.
#[tauri::command]
pub async fn set_dock_drag_collapsed(
    app: AppHandle,
    state: State<'_, WindowDockState>,
    label: String,
    collapsed: bool,
) -> Result<(), String> {
    if label == "main" {
        return Ok(());
    }
    if collapsed && !state.is_source_active(&label) {
        return Ok(());
    }
    platform::set_window_collapsed(&app, &label, collapsed);
    Ok(())
}

/// Notify `"main"` to clear any dock preview if the dragged window closes mid-drag.
pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    if app.state::<WindowDockState>().cancel_for_window(label) {
        let _ = app.emit_to("main", EVENT_CANCEL, ());
    }
}

#[cfg(test)]
mod tests {
    use super::{
        client_point_from_logical, client_point_from_physical, drag_exceeded_threshold,
        next_window_origin, point_changed, WindowDockState,
    };

    #[test]
    fn preserves_grab_offset_when_moving_window() {
        assert_eq!(next_window_origin((520.0, 410.0), (120.0, 20.0)), (400.0, 390.0));
    }

    #[test]
    fn converts_logical_cursor_relative_to_target_origin() {
        assert_eq!(
            client_point_from_logical((420.0, 185.0), (100.0, 100.0)),
            (320.0, 85.0)
        );
    }

    #[test]
    fn converts_physical_cursor_using_target_scale_factor() {
        assert_eq!(
            client_point_from_physical((600.0, 350.0), (200.0, 150.0), 2.0),
            (200.0, 100.0)
        );
        // Invalid scale falls back to 1.0 instead of dividing by zero.
        assert_eq!(
            client_point_from_physical((600.0, 350.0), (200.0, 150.0), 0.0),
            (400.0, 200.0)
        );
    }

    #[test]
    fn distinguishes_a_click_from_a_drag() {
        assert!(!drag_exceeded_threshold((100.0, 100.0), (103.0, 104.0)));
        assert!(drag_exceeded_threshold((100.0, 100.0), (106.0, 100.0)));
        assert!(drag_exceeded_threshold((100.0, 100.0), (104.5, 104.5)));
    }

    #[test]
    fn filters_subpixel_jitter() {
        assert!(!point_changed((10.0, 20.0), (10.2, 20.3)));
        assert!(point_changed((10.0, 20.0), (10.6, 20.0)));
    }

    #[test]
    fn tracks_and_cancels_active_drag_sessions() {
        let state = WindowDockState::default();
        let first = state.begin("viewer-doc-1".into());
        assert!(state.is_active(first));

        // A new drag supersedes the old session.
        let second = state.begin("viewer-doc-2".into());
        assert!(!state.is_active(first));
        assert!(state.is_active(second));

        // Destroying another window leaves the active drag untouched.
        assert!(!state.cancel_for_window("viewer-doc-1"));
        assert!(state.is_active(second));

        // Destroying the dragged window cancels it.
        assert!(state.cancel_for_window("viewer-doc-2"));
        assert!(!state.is_active(second));
        assert!(!state.finish(second));
    }
}
