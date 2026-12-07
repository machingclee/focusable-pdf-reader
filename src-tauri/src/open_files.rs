//! Files handed to the app by the OS (macOS Dock icon drop, Finder "Open With").
//!
//! macOS delivers opened files through `NSApplicationDelegate`'s
//! `application:openURLs:`, which Tauri surfaces as `RunEvent::Opened { urls }`.
//! That event can arrive in two very different moments:
//!
//! - **Cold launch**: the user dragged a PDF onto the Dock icon while the app
//!   was not running. `RunEvent::Opened` fires before the webview finishes
//!   loading JS and registering event listeners, so a plain `emit` would be lost.
//! - **Warm launch**: the app is already running (possibly minimized, or with
//!   multiple full app windows, or with only a single-document viewer left open).
//!
//! Keeping a per-window pending queue solves both without races: Rust appends
//! the paths under the chosen full app window's label and sends a lightweight
//! wake-up event (`OPEN_FILES_EVENT`) to that window. Each full app window
//! drains its own queue through `take_opened_files` once on mount and again on
//! every wake-up event. Because the drain is atomic, a file arriving during
//! startup is neither lost nor opened twice.

use std::collections::HashMap;
use std::sync::Mutex;

#[cfg(target_os = "macos")]
use tauri::{AppHandle, Emitter, Manager};

/// Event emitted to the chosen full app window whenever new OS-opened paths are queued.
#[cfg(target_os = "macos")]
pub const OPEN_FILES_EVENT: &str = "app:opened-files";

/// Full app windows that own tabs and can open arbitrary PDFs.
///
/// Matches the label conventions in `windowBridge.ts` and `companion_labels` in
/// `lib.rs`: `main` is the original window and `app-*` are copies from
/// File → Open in New Window (or the Dock menu). Detached notes windows and
/// single-passage/single-document viewers are excluded.
pub fn is_app_window_label(label: &str) -> bool {
    label == "main" || label.starts_with("app-")
}

/// Extract local filesystem paths from `file://` URLs, ignoring other schemes.
pub fn file_paths_from_urls(urls: &[tauri::Url]) -> Vec<String> {
    urls.iter()
        .filter_map(|url| url.to_file_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
        .filter(|path| !path.is_empty())
        .collect()
}

/// Choose which open full app window should receive OS-opened files.
///
/// Prefers the most recently focused full app window (Finder is usually the
/// focused application at the moment of a Dock drop, so `is_focused()` on our
/// windows would be false). Falls back to `main`, then any open `app-*` copy.
/// Returns `None` when no full app window is open so the caller can spawn one.
pub fn pick_target_window(last_focused: Option<&str>, open_labels: &[String]) -> Option<String> {
    if let Some(label) = last_focused {
        if is_app_window_label(label) && open_labels.iter().any(|open| open == label) {
            return Some(label.to_string());
        }
    }
    if open_labels.iter().any(|open| open == "main") {
        return Some("main".to_string());
    }
    open_labels
        .iter()
        .filter(|open| is_app_window_label(open))
        .min()
        .cloned()
}

/// Shared state tracking queued OS-opened files and the last active app window.
#[derive(Default)]
pub struct OpenFilesState {
    pending: Mutex<HashMap<String, Vec<String>>>,
    last_focused: Mutex<Option<String>>,
}

impl OpenFilesState {
    /// Record that `label` took focus, if it is a full app window.
    pub fn note_focused(&self, label: &str) {
        if !is_app_window_label(label) {
            return;
        }
        *self
            .last_focused
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(label.to_string());
    }

    /// Drop any state for a window that closed.
    pub fn note_destroyed(&self, label: &str) {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(label);
        let mut last = self
            .last_focused
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if last.as_deref() == Some(label) {
            *last = None;
        }
    }

    /// Queue `paths` for `target`, preserving arrival order across batches.
    pub fn enqueue(&self, target: &str, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .entry(target.to_string())
            .or_default()
            .extend(paths);
    }

    /// Atomically drain every path queued for `label`.
    pub fn take_for(&self, label: &str) -> Vec<String> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(label)
            .unwrap_or_default()
    }

    #[cfg(target_os = "macos")]
    fn last_focused(&self) -> Option<String> {
        self.last_focused
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

/// Route URLs delivered by macOS `RunEvent::Opened` to a full app window.
#[cfg(target_os = "macos")]
pub fn handle_opened_urls(app: &AppHandle, urls: &[tauri::Url]) {
    let paths = file_paths_from_urls(urls);
    if paths.is_empty() {
        return;
    }

    let open: Vec<String> = app.webview_windows().keys().cloned().collect();
    let state = app.state::<OpenFilesState>();
    let target = match pick_target_window(state.last_focused().as_deref(), &open) {
        Some(label) => {
            state.enqueue(&label, paths);
            if let Some(window) = app.get_webview_window(&label) {
                // `set_focus` on macOS skips minimized or hidden windows, so
                // restore and reveal before bringing it to the front.
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            label
        }
        None => match crate::dock_menu::create_app_window(app) {
            Ok(label) => {
                state.enqueue(&label, paths);
                label
            }
            Err(error) => {
                eprintln!("[open-files] could not open a window for dragged files: {error}");
                return;
            }
        },
    };

    if let Err(error) = app.emit_to(&target, OPEN_FILES_EVENT, ()) {
        eprintln!("[open-files] could not notify {target}: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::{file_paths_from_urls, is_app_window_label, pick_target_window, OpenFilesState};

    #[test]
    fn recognises_only_full_app_windows() {
        assert!(is_app_window_label("main"));
        assert!(is_app_window_label("app-123-0"));
        assert!(!is_app_window_label("notes"));
        assert!(!is_app_window_label("notes-app-123-0"));
        assert!(!is_app_window_label("viewer-note-1"));
        assert!(!is_app_window_label("viewer-doc-42"));
    }

    #[test]
    fn extracts_and_decodes_file_urls_and_ignores_other_schemes() {
        let urls = vec![
            tauri::Url::parse("file:///Users/me/Reading%20List/paper%20one.pdf").unwrap(),
            tauri::Url::parse("https://example.com/book.pdf").unwrap(),
            tauri::Url::parse("file:///Users/me/notes/%E4%B8%AD%E6%96%87.pdf").unwrap(),
        ];
        assert_eq!(
            file_paths_from_urls(&urls),
            vec![
                "/Users/me/Reading List/paper one.pdf".to_string(),
                "/Users/me/notes/中文.pdf".to_string(),
            ]
        );
    }

    #[test]
    fn prefers_the_most_recently_focused_app_window() {
        let open = vec![
            "main".into(),
            "app-b".into(),
            "notes".into(),
            "viewer-doc-1".into(),
        ];
        assert_eq!(
            pick_target_window(Some("app-b"), &open),
            Some("app-b".to_string())
        );
    }

    #[test]
    fn falls_back_to_main_when_last_focused_closed_or_is_not_an_app_window() {
        let open = vec!["main".into(), "app-b".into(), "viewer-doc-1".into()];
        assert_eq!(
            pick_target_window(Some("app-closed"), &open),
            Some("main".to_string())
        );
        assert_eq!(
            pick_target_window(Some("viewer-doc-1"), &open),
            Some("main".to_string())
        );
        assert_eq!(pick_target_window(None, &open), Some("main".to_string()));
    }

    #[test]
    fn falls_back_to_an_open_app_copy_when_main_is_closed() {
        let open = vec!["viewer-doc-1".into(), "app-2".into(), "app-1".into()];
        assert_eq!(pick_target_window(None, &open), Some("app-1".to_string()));
    }

    #[test]
    fn returns_none_when_no_full_app_window_is_open() {
        let open = vec!["viewer-doc-1".into(), "notes".into()];
        assert_eq!(pick_target_window(None, &open), None);
        assert_eq!(pick_target_window(None, &[]), None);
    }

    #[test]
    fn queues_and_drains_atomically_per_window() {
        let state = OpenFilesState::default();
        state.enqueue("main", vec!["/a.pdf".into()]);
        state.enqueue("main", vec!["/b.pdf".into()]);
        state.enqueue("app-1", vec!["/c.pdf".into()]);

        assert_eq!(
            state.take_for("main"),
            vec!["/a.pdf".to_string(), "/b.pdf".to_string()]
        );
        assert!(state.take_for("main").is_empty());
        assert_eq!(state.take_for("app-1"), vec!["/c.pdf".to_string()]);
    }

    #[test]
    fn clears_state_when_a_window_is_destroyed() {
        let state = OpenFilesState::default();
        state.note_focused("app-1");
        state.note_focused("viewer-doc-9");
        state.enqueue("app-1", vec!["/a.pdf".into()]);

        // Focusing a non-app window must not overwrite the last active app window.
        assert_eq!(
            pick_target_window(
                state.last_focused.lock().unwrap().as_deref(),
                &["main".into(), "app-1".into()]
            ),
            Some("app-1".to_string())
        );

        state.note_destroyed("app-1");
        assert!(state.take_for("app-1").is_empty());
        assert_eq!(state.last_focused.lock().unwrap().as_deref(), None);
    }
}
