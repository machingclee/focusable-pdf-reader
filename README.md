
<div align="center">
    <img width="142" alt="pdf focus reader logo" src="https://github.com/user-attachments/assets/3f0d63ac-6825-456a-aaaf-ee1df35bed48">
    <h1>PDF Focus Viewer</h1>
</div>

<br><br>

https://github.com/user-attachments/assets/1a3b9f97-35ef-4eca-9f08-70de75a2414d

A Mac-friendly Tauri PDF reader built around a focus-mode reading strip: a sharp horizontal window over the page, everything else under a dark, blurred veil, and markdown notes saved on the passages you frame.

## Features

Read the article for what the app does — the focus-mode reading strip, highlights, the docked notes column, cross-note references and HTML export:

[PDF Reader: Focus Mode Reading and Study Notes Taking](https://www.machingclee.com/portfolio/PDF-Reader:-Focus-Mode-Reading-and-Study-Notes-Taking)

## Install

macOS on Apple Silicon, with [Homebrew](https://brew.sh):

```bash
brew install --cask machingclee/tap/pdf-focus-viewer
```

The cask lives in [machingclee/homebrew-tap](https://github.com/machingclee/homebrew-tap) and points at the `.dmg` on this repository's [releases](https://github.com/machingclee/focusable-pdf-reader/releases). Nothing in the tap is hand-edited: [release.yml](.github/workflows/release.yml) builds the `.app` on every `v*` tag, ad-hoc signs it, packages the `.dmg`, publishes the release, and pushes the new `version` and `sha256` to the tap, using [Casks/pdf-focus-viewer.rb](Casks/pdf-focus-viewer.rb) here as the source of truth.

The full `owner/tap/token` name is not just shorthand for `brew tap` followed by `brew install`: Homebrew 6 and later only auto-trusts a cask that was named in full, and a bare token from a third-party tap has to be trusted first.

Only the `aarch64` dmg exists. Its backend sidecar is cross-compiled with `bun build --compile --target=bun-darwin-arm64` and embedded in the bundle (`bundle.externalBin` in [tauri.conf.json](src-tauri/tauri.conf.json)), so there is no Intel artifact to install. Upgrade with `brew upgrade --cask pdf-focus-viewer`.

### Gatekeeper

Two separate checks stand between the download and a running app, and the app has no paid Apple Developer account behind it for either.

**The signature is ad-hoc, deliberately.** A completely unsigned arm64 binary is killed by the kernel before it can draw a dialog, so `codesign --force --deep --sign -` gives the bundle — and the `pdf-backend` sidecar inside it — a valid ad-hoc signature. That is what the kernel checks.

**Gatekeeper still refuses the first launch.** Homebrew applies macOS's quarantine attribute to what it downloads, and an app carrying it without a notarization ticket is reported as damaged, or as not verifiable. Clear the attribute once:

```bash
xattr -cr "/Applications/PDF Focus Viewer.app"
```

or launch the app, let Gatekeeper block it, and allow it under System Settings → Privacy & Security → Open Anyway. Clearing quarantine does not touch the signature, so there is nothing else to disable.

`brew install --cask --no-quarantine` used to fold this into the install. Homebrew hid that flag in 4.6.19 and removed it in 6.0.14, so on current Homebrew it is an invalid option — the attribute is cleared after installing instead.

## Window chrome

There is no native title bar on either platform; the same 34px strip at the top of the window ([TitleBar.tsx](src/components/TitleBar.tsx)) is the app's only bar, and dragging it moves the window.

- **macOS** keeps its traffic lights and nothing else: `titleBarStyle: "Overlay"` plus `hiddenTitle: true` in [tauri.conf.json](src-tauri/tauri.conf.json) leaves them floating over the strip, so the strip reserves a gutter for them.
- **Windows** has no such setting, so the window is created *undecorated* there — `decorations: false` + `shadow: true` in [tauri.windows.conf.json](src-tauri/tauri.windows.conf.json) for the main window, and the same pair in [windowBridge.ts](src/windowBridge.ts) for the windows opened at runtime. An undecorated Tauri window keeps `WS_THICKFRAME`, so resizing, snapping, the drop shadow and the rounded corners stay native, while the client area starts at the window's top edge: the strip is the first row of the window, not the second one. [win32.rs](src-tauri/src/win32.rs) then clears `WS_CAPTION` — which is what shrinks the residual frame from 8 px to 2 px — paints that frame in `--bg-elev`, and tints DWM's border to match. The three buttons are drawn by the app instead ([WindowControls.tsx](src/components/WindowControls.tsx)), at the corner Windows puts them in.

The app menu is macOS-only ([appMenu.ts](src/appMenu.ts)). On macOS `Menu.setAsAppMenu` lands in the system menu bar; on Windows the same call puts a native, light menu bar *inside* the window, above the webview. That bar is not the caption and survives `WS_CAPTION` removal, so it is skipped there — the app's own toolbar and key handlers cover the same commands.

The platform is read once in [platform.ts](src/platform.ts) and published as `data-os` on `<html>`, which is what the stylesheet's two paddings key off.

How the window is framed on each platform — and why the app now occupies the whole window on Windows, including the corner the close button sits in — is in [docs/windows-window-frame.md](docs/windows-window-frame.md). The investigation that came before it, the native menu bar and the two removal strategies as proposals, is in [docs/windows-app-bar.md](docs/windows-app-bar.md).

## Run

```bash
npm install                          # frontend
cd backend && bun install && cd ..   # backend (Bun + Express + Prisma)
bun dev                              # macOS/Linux: both, one lifetime (Ctrl-C stops both)
bun dev:win                          # Windows: the same two steps, from PowerShell
```

`bun dev` (macOS/Linux) runs the backend and the Tauri app with one lifetime, so Ctrl-C stops both. On Windows the bash script does not apply — it needs `lsof` and POSIX process groups, which do not exist there — so [dev-win.ps1](dev-win.ps1) runs the same two steps from PowerShell and keeps the contract with a job object instead: `bun dev:win`, from any shell.

To run the halves yourself, use `npm run dev:backend` and `npm run dev:tauri`.

If a dev window comes up blank with `504 (Outdated Optimize Dep)` in its console, the webview is holding a pre-bundled dependency from an earlier `vite` run: esbuild's `chunk-*.js` names are not stable between optimize runs, while the `?v=` cache key is. The dev server therefore serves `node_modules/.vite/deps/` as `no-cache` (see [vite.config.ts](vite.config.ts)), so a reload revalidates and heals a stale entry instead of keeping it for a year. A window poisoned before that change needs its webview store cleared once:

```bash
rm -rf ~/Library/WebKit/com.machingclee.pdf-focus-viewer \
       ~/Library/Caches/com.machingclee.pdf-focus-viewer
```

## Bundle

```bash
yarn bundle                  # backend sidecar, then frontend + Rust + .app/.dmg
yarn bundle --bundles app    # same, without the (slow) dmg step
yarn bundle:frontend         # rebuild the frontend only, reusing the sidecar on disk
```

[bundle.sh](bundle.sh) compiles the backend with `bun build --compile` into `src-tauri/binaries/pdf-backend-<triple>`, then runs `tauri build`. Extra arguments are forwarded to `tauri build`, e.g. `yarn bundle --target universal-apple-darwin`. Outputs land in `src-tauri/target/release/bundle/macos/`.

On Windows, use [bundle.ps1](bundle.ps1) instead — it runs the same two steps from PowerShell and builds the NSIS setup and MSI:

```bash
yarn bundle:win                  # NSIS setup + MSI
yarn bundle:win --bundles nsis   # skip the MSI (no WiX, faster)
```

Outputs land in `src-tauri/target/release/bundle/nsis/` and `.../msi/`.

A local build is only *linker*-signed: the signature rustc leaves behind, with `Info.plist` unbound, which runs on this machine but fails `codesign --verify` ("code has no resources but signature indicates they must be present"). [release.yml](.github/workflows/release.yml) re-signs the bundle ad-hoc with `codesign --force --deep --sign -` before packaging, so the shipped `.dmg` carries a signature that verifies. Notarization is the piece still missing, and it needs a paid Apple Developer account — see [Install](#install) for what that costs the person running the app.

## Shortcuts

| Action | Keys |
| --- | --- |
| Open a PDF | `⌘O` / `Ctrl+O` |
| Open in a new window | `⌘N` / `Ctrl+N` |
| Find | `⌘F` |
| Focus mode on | double-click a paragraph, or `⌘` + drag; `Esc` closes it |
| Toggle the highlight pen | `H`, or right-click → Toggle highlight |
| Thinner / thicker highlight brush | `[` / `]` while the pen is down |
| Annotation tool (pin text anywhere) | `A`, or right-click → Add annotation (in the strip) / Add annotation here (on the page) |
| Edit an annotation | double-click the pin (in place), or right-click → Edit with preview |
| Annotation text size | right-click the pin → the Text size slider (per pin, 5–13 pt, 9 pt at the middle) |
| Copy a note as a picture | right-click the note card → Copy as PNG (pastes into any app) |
| Step back one layer (strip → event log → menu → find → notes column) | `Esc` |
| Zoom in / out, fit width | `⌘+` / `⌘-`, `⌘0` |
| Strip taller / shorter | `]` / `[` |
| Move strip | `↑` / `↓` |
| Undo / redo | `⌘Z` / `⌘Y`, or `⌘⇧Z` |
| Back / forward through reading places (page, strip, notes column) | `⌥←` / `⌥→` |
| PDF tab / Dashboard tab | `⌘1` / `⌘2` |
| Pages rail / notes column | `⌘B` / `⌘⌥B` |
| Notes in a window of their own | `⌘⌥⇧B` |
