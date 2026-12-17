//! Native macOS HTML-to-PDF export using an offscreen `WKWebView` and `NSPrintOperation`.
//!
//! Renders the already-built self-contained notes HTML through macOS WebKit
//! (zero external executables, zero extra bundle weight) and saves a paginated
//! A4 vector PDF to a temporary file before opening it in the default viewer.

#[cfg(target_os = "macos")]
mod macos {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use std::ffi::{c_void, CStr};
    use std::path::PathBuf;
    use std::ptr::null_mut;
    use std::sync::OnceLock;
    use tokio::sync::oneshot;

    #[link(name = "WebKit", kind = "framework")]
    extern "C" {}

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSPrintJobDisposition: *const AnyObject;
        static NSPrintSaveJob: *const AnyObject;
        static NSPrintJobSavingURL: *const AnyObject;
        static NSPrintHeaderAndFooter: *const AnyObject;
    }

    struct PdfExportContext {
        tx: Option<oneshot::Sender<Result<(), String>>>,
        pdf_path: PathBuf,
        html_path: PathBuf,
        window: *mut AnyObject,
        webview: *mut AnyObject,
        finished: bool,
    }

    static DELEGATE_CLASS: OnceLock<&'static AnyClass> = OnceLock::new();

    unsafe fn get_ctx(this: &AnyObject) -> *mut c_void {
        let ivar = this
            .class()
            .instance_variable(c"_ctx")
            .expect("_ctx ivar missing");
        *ivar.load::<*mut c_void>(this)
    }

    unsafe fn set_ctx(this: &AnyObject, value: *mut c_void) {
        let ivar = this
            .class()
            .instance_variable(c"_ctx")
            .expect("_ctx ivar missing");
        ivar.load_ptr::<*mut c_void>(this).write(value);
    }

    fn get_delegate_class() -> &'static AnyClass {
        DELEGATE_CLASS.get_or_init(|| unsafe {
            let superclass = AnyClass::get(c"NSObject").expect("NSObject class not found");
            let mut builder = ClassBuilder::new(c"PfvPdfExportDelegate", superclass)
                .expect("Failed to declare PfvPdfExportDelegate");

            builder.add_ivar::<*mut c_void>(c"_ctx");

            unsafe extern "C" fn did_finish_navigation(
                this: *mut AnyObject,
                _cmd: Sel,
                webview: *mut AnyObject,
                _navigation: *mut AnyObject,
            ) {
                let ctx_ptr = get_ctx(&*this);
                if ctx_ptr.is_null() {
                    return;
                }
                let ctx = &mut *(ctx_ptr as *mut PdfExportContext);
                if ctx.finished {
                    return;
                }

                let shared_info: *mut AnyObject =
                    msg_send![class!(NSPrintInfo), sharedPrintInfo];
                let print_info: *mut AnyObject = msg_send![shared_info, copy];
                let dict: *mut AnyObject = msg_send![print_info, dictionary];

                let pdf_path_str = ctx.pdf_path.to_string_lossy();
                let ns_pdf_path = NSString::from_str(&pdf_path_str);
                let pdf_url: *mut AnyObject =
                    msg_send![class!(NSURL), fileURLWithPath: &*ns_pdf_path];

                let _: () = msg_send![
                    dict,
                    setObject: NSPrintSaveJob,
                    forKey: NSPrintJobDisposition
                ];
                let _: () = msg_send![
                    dict,
                    setObject: pdf_url,
                    forKey: NSPrintJobSavingURL
                ];

                // Suppress default browser-style URL/date header and footer.
                let ns_no: *mut AnyObject =
                    msg_send![class!(NSNumber), numberWithBool: Bool::NO];
                let _: () = msg_send![
                    dict,
                    setObject: ns_no,
                    forKey: NSPrintHeaderAndFooter
                ];

                // A4 paper (595.28 x 841.89 pt) with 36 pt (~12.7 mm) margins.
                let a4_size = NSSize::new(595.28, 841.89);
                let _: () = msg_send![print_info, setPaperSize: a4_size];
                let _: () = msg_send![print_info, setLeftMargin: 36.0f64];
                let _: () = msg_send![print_info, setRightMargin: 36.0f64];
                let _: () = msg_send![print_info, setTopMargin: 36.0f64];
                let _: () = msg_send![print_info, setBottomMargin: 36.0f64];
                // 1 = NSPrintingPaginationModeFit, 0 = NSPrintingPaginationModeAutomatic.
                let _: () = msg_send![print_info, setHorizontalPagination: 1usize];
                let _: () = msg_send![print_info, setVerticalPagination: 0usize];
                let _: () = msg_send![print_info, setHorizontallyCentered: Bool::NO];
                let _: () = msg_send![print_info, setVerticallyCentered: Bool::NO];

                let print_op: *mut AnyObject =
                    msg_send![webview, printOperationWithPrintInfo: print_info];
                let _: () = msg_send![print_info, release];

                if print_op.is_null() {
                    finish_export(
                        this,
                        Err("WKWebView returned nil print operation".to_string()),
                    );
                    return;
                }

                let _: () = msg_send![print_op, setShowsPrintPanel: Bool::NO];
                let _: () = msg_send![print_op, setShowsProgressPanel: Bool::NO];

                let _: () = msg_send![
                    print_op,
                    runOperationModalForWindow: ctx.window,
                    delegate: this,
                    didRunSelector: sel!(printOperationDidRun:success:contextInfo:),
                    contextInfo: null_mut::<c_void>()
                ];
            }

            unsafe extern "C" fn did_fail_navigation(
                this: *mut AnyObject,
                _cmd: Sel,
                _webview: *mut AnyObject,
                _navigation: *mut AnyObject,
                error: *mut AnyObject,
            ) {
                let msg = ns_error_message(error);
                finish_export(this, Err(format!("Failed to render HTML for PDF: {msg}")));
            }

            unsafe extern "C" fn did_fail_provisional_navigation(
                this: *mut AnyObject,
                _cmd: Sel,
                _webview: *mut AnyObject,
                _navigation: *mut AnyObject,
                error: *mut AnyObject,
            ) {
                let msg = ns_error_message(error);
                finish_export(this, Err(format!("Failed to load HTML for PDF: {msg}")));
            }

            unsafe extern "C" fn print_operation_did_run(
                this: *mut AnyObject,
                _cmd: Sel,
                _print_op: *mut AnyObject,
                success: Bool,
                _context_info: *mut c_void,
            ) {
                // NSConcretePrintOperation may invoke didRunSelector on a background
                // NSThread; WKWebView / NSWindow teardown must happen on the main thread.
                let ns_ok: *mut AnyObject =
                    msg_send![class!(NSNumber), numberWithBool: success];
                let _: () = msg_send![
                    this,
                    performSelectorOnMainThread: sel!(finishPrintOnMainThread:),
                    withObject: ns_ok,
                    waitUntilDone: Bool::NO
                ];
            }

            unsafe extern "C" fn finish_print_on_main_thread(
                this: *mut AnyObject,
                _cmd: Sel,
                ns_ok: *mut AnyObject,
            ) {
                let ok: Bool = msg_send![ns_ok, boolValue];
                let result = if ok.as_bool() {
                    Ok(())
                } else {
                    Err("macOS print-to-PDF operation did not succeed".to_string())
                };
                finish_export(this, result);
            }

            builder.add_method(
                sel!(webView:didFinishNavigation:),
                did_finish_navigation
                    as unsafe extern "C" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
            );
            builder.add_method(
                sel!(webView:didFailNavigation:withError:),
                did_fail_navigation
                    as unsafe extern "C" fn(
                        *mut AnyObject,
                        Sel,
                        *mut AnyObject,
                        *mut AnyObject,
                        *mut AnyObject,
                    ),
            );
            builder.add_method(
                sel!(webView:didFailProvisionalNavigation:withError:),
                did_fail_provisional_navigation
                    as unsafe extern "C" fn(
                        *mut AnyObject,
                        Sel,
                        *mut AnyObject,
                        *mut AnyObject,
                        *mut AnyObject,
                    ),
            );
            builder.add_method(
                sel!(printOperationDidRun:success:contextInfo:),
                print_operation_did_run
                    as unsafe extern "C" fn(*mut AnyObject, Sel, *mut AnyObject, Bool, *mut c_void),
            );
            builder.add_method(
                sel!(finishPrintOnMainThread:),
                finish_print_on_main_thread
                    as unsafe extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
            );

            builder.register()
        })
    }

    unsafe fn ns_error_message(error: *mut AnyObject) -> String {
        if error.is_null() {
            return "Unknown error".to_string();
        }
        let desc: *mut AnyObject = msg_send![error, localizedDescription];
        if desc.is_null() {
            return "Unknown error".to_string();
        }
        let c_str: *const std::ffi::c_char = msg_send![desc, UTF8String];
        if c_str.is_null() {
            return "Unknown error".to_string();
        }
        CStr::from_ptr(c_str).to_string_lossy().into_owned()
    }

    unsafe fn finish_export(delegate: *mut AnyObject, result: Result<(), String>) {
        let obj = &*delegate;
        let ctx_ptr = get_ctx(obj);
        if ctx_ptr.is_null() {
            return;
        }
        set_ctx(obj, null_mut());

        let mut ctx = Box::from_raw(ctx_ptr as *mut PdfExportContext);
        ctx.finished = true;

        if !ctx.webview.is_null() {
            let _: () = msg_send![ctx.webview, setNavigationDelegate: null_mut::<AnyObject>()];
            let _: () = msg_send![ctx.webview, stopLoading];
            let _: () = msg_send![ctx.webview, removeFromSuperview];
            let _: () = msg_send![ctx.webview, release];
        }
        if !ctx.window.is_null() {
            let _: () = msg_send![ctx.window, close];
            let _: () = msg_send![ctx.window, release];
        }

        let _ = std::fs::remove_file(&ctx.html_path);

        if let Some(tx) = ctx.tx.take() {
            let _ = tx.send(result);
        }

        let _: () = msg_send![delegate, release];
    }

    pub async fn render_html_to_pdf(
        app: &tauri::AppHandle,
        html_path: PathBuf,
        pdf_path: PathBuf,
    ) -> Result<(), String> {
        let (tx, rx) = oneshot::channel::<Result<(), String>>();
        let html_path_clone = html_path.clone();
        let pdf_path_clone = pdf_path.clone();

        app.run_on_main_thread(move || unsafe {
            let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(800.0, 1000.0));
            let window_frame =
                NSRect::new(NSPoint::new(-10000.0, -10000.0), NSSize::new(800.0, 1000.0));

            let window_alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            // styleMask 0 = NSWindowStyleMaskBorderless, backing 2 = NSBackingStoreBuffered.
            let window: *mut AnyObject = msg_send![
                window_alloc,
                initWithContentRect: window_frame,
                styleMask: 0usize,
                backing: 2usize,
                defer: Bool::NO
            ];
            let _: () = msg_send![window, setReleasedWhenClosed: Bool::NO];
            let _: () = msg_send![window, setAlphaValue: 0.0f64];
            let _: () = msg_send![window, setIgnoresMouseEvents: Bool::YES];

            let config: *mut AnyObject = msg_send![class!(WKWebViewConfiguration), new];
            let webview_alloc: *mut AnyObject = msg_send![class!(WKWebView), alloc];
            let webview: *mut AnyObject = msg_send![
                webview_alloc,
                initWithFrame: frame,
                configuration: config
            ];
            let _: () = msg_send![config, release];

            let content_view: *mut AnyObject = msg_send![window, contentView];
            let _: () = msg_send![content_view, addSubview: webview];

            let delegate_cls = get_delegate_class();
            let delegate_alloc: *mut AnyObject = msg_send![delegate_cls, alloc];
            let delegate: *mut AnyObject = msg_send![delegate_alloc, init];

            let ctx = Box::new(PdfExportContext {
                tx: Some(tx),
                pdf_path: pdf_path_clone,
                html_path: html_path_clone.clone(),
                window,
                webview,
                finished: false,
            });
            set_ctx(&*delegate, Box::into_raw(ctx) as *mut c_void);

            let _: () = msg_send![webview, setNavigationDelegate: delegate];

            let html_str = html_path_clone.to_string_lossy();
            let ns_html_path = NSString::from_str(&html_str);
            let html_url: *mut AnyObject =
                msg_send![class!(NSURL), fileURLWithPath: &*ns_html_path];

            let ns_root = NSString::from_str("/");
            let read_access_url: *mut AnyObject =
                msg_send![class!(NSURL), fileURLWithPath: &*ns_root];

            let _: *mut AnyObject = msg_send![
                webview,
                loadFileURL: html_url,
                allowingReadAccessToURL: read_access_url
            ];
        })
        .map_err(|error| format!("could not dispatch PDF export to main thread: {error}"))?;

        match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("PDF export channel closed unexpectedly".to_string()),
            Err(_) => Err("Timed out while generating PDF".to_string()),
        }
    }
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => ' ',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "pdf-focus-viewer-notes".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

/// Render an HTML notes export to a temporary PDF file and open it in the
/// system's default PDF viewer.
#[tauri::command]
pub async fn write_and_open_pdf(
    app: tauri::AppHandle,
    html: String,
    title: Option<String>,
) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0);

    let base_name = title
        .as_deref()
        .map(sanitize_filename)
        .unwrap_or_else(|| "pdf-focus-viewer-notes".to_string());

    let temp_dir = std::env::temp_dir();
    let html_path = temp_dir.join(format!("pdf-focus-viewer-notes-src-{stamp}.html"));
    let pdf_path = temp_dir.join(format!("{base_name}-{stamp}.pdf"));

    std::fs::write(&html_path, html.as_bytes())
        .map_err(|error| format!("could not write temporary HTML for PDF export: {error}"))?;

    #[cfg(target_os = "macos")]
    {
        macos::render_html_to_pdf(&app, html_path, pdf_path.clone()).await?;

        let path_string = pdf_path.to_string_lossy().to_string();
        app.opener()
            .open_path(path_string.clone(), None::<String>)
            .map_err(|error| format!("could not open the PDF export: {error}"))?;

        Ok(path_string)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &pdf_path);
        let _ = std::fs::remove_file(&html_path);
        Err("PDF export is currently supported on macOS only".to_string())
    }
}
