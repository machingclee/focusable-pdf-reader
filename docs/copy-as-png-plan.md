# Copy as PNG — plan and where it stands

A note card's context menu gets **"Copy as PNG"**, directly under "Copy as reference": the
card is painted (page band + rendered markdown + page/saved line + nested notes + pins) and
put on the system clipboard as a PNG, so it can be pasted into a document, a slide, a chat.

This file is the handoff: what exists, why it is built this way, what is verified, and what
is left.

---

## 1. Where it stands

Implemented in the working tree (uncommitted, together with unrelated in-progress work —
do not "tidy" those):

| File | Change |
| --- | --- |
| `src/components/StripContextMenu.tsx` | `onCopyImage` prop; **"Copy as PNG"** item immediately below "Copy as reference" (same group, above the first separator) |
| `src/components/StripList.tsx` | `copyImage()` — closes the menu, in-flight guard, "Painting…" then result status |
| `src/notesHtml.ts` | `NOTE_CARD_WIDTH`, `NoteCardInput`/`NoteCard`, **`buildNoteCard()`** (reuses the export's `stripCard`), `NOTE_CARD_CSS`, `notePalette(root)` refactor |
| `src/noteCardPng.ts` | **new** — the whole paint pipeline: bands (this note's and its references'), markup, staging, `toSvg`, raster, PNG, clipboard |
| `src/noteCardKatex.ts` | **new** — KaTeX's sheet with woff2 faces inlined as data URLs |
| `src/noteCardDensity.ts` | **new** — `pictureDensity()`: 2× until the canvas ceiling, then down to 1× |
| `src-tauri/src/lib.rs` | **new command** `write_clipboard_image(request)` — the PNG arrives as the request's raw body, `decode_note_picture()` turns it into RGBA, `arboard` writes the clipboard; two unit tests |
| `src-tauri/permissions/clipboard-image.toml` | **new** — `allow-clipboard-image`, without which the ACL rejects the command |
| `src-tauri/capabilities/default.json` | that permission id |
| `src-tauri/Cargo.toml` | `image = { version = "0.25", default-features = false, features = ["png"] }` |
| `package.json`, `package-lock.json` | `html-to-image@^1.11.13` |
| `tests/noteCard.test.ts` | **new** — card markup: caption, page, band, markdown rendering, nested notes, pins, escaping |
| `tests/noteCardDensity.test.ts` | **new** — the density rule: 2×, the ceiling, the long card, the 1× floor |
| `tests/components.test.tsx` | menu order: the two copies adjacent, above everything that changes the note |
| `README.md` | the Shortcuts table's "Copy a note as a picture" row |

## 2. How a copy is made

```
note card (right-click) ──▶ StripList.copyImage(strip)
        │
        ├─ paintBand()          renderStripBand (pdf.js) + highlights + pins  → PNG data URL
        ├─ buildNoteCard()      the export's card (stripCard) + caption line
        ├─ inlineNoteImages()   images/<file> in the remark → data URLs
        ├─ stageCard()          shadow root, off-screen, KaTeX sheet appended when the note has math
        ├─ toSvg()              html-to-image: computed styles, pseudo-elements, inlined images
        ├─ rasterize()          SVG → canvas at pictureDensity(), painted until two passes agree
        └─ invoke("write_clipboard_image", pngBytes)   raw body → Rust decodes, arboard writes
```

## 3. Decisions, and why

**The card is the export's card.** `buildNoteCard` reuses `stripCard` and `EXPORT_CSS` rather
than inventing a second design: a copy that read differently from the file the Export button
writes would be two designs for one thing, found only by pasting both. The only addition is a
caption line ("`document name · Page 8`") — a pasted note has no notes column above it saying
which PDF it came from.

**`html-to-image` for element → SVG, our own raster on top.** Turning an element into a
picture by hand means restating what CSS already knows (computed style per node, `@font-face`
files inlined, `::before` bullets, the pictures in the note, the card's mask), and one
mistake is a picture that reads wrong. `toSvg` does that part. The raster stays ours for one
reason the library cannot know: an SVG used as an image loads nothing from outside itself, so
the pictures *inside* it are decoded **after** the SVG is parsed — the first paint is
reliably a card without its page band in WebKit. Painting until two passes agree fixes it
(`SETTLE_PASSES`), and it also settles a font that arrived late.

**A shadow root, with the palette rooted at `.shot`.** The export's sheet is written for a
document of its own (`:root`, `body`, `.strip`, `.markdown-body`); the app has its own names
close enough to collide. A shadow root keeps the two apart — but `:root` matches nothing
inside one, which is why `notePalette(root)` is one template used twice (`:root` for the
export, `.shot` for the card). Without it the picture comes out in the browser's greys.

**KaTeX travels with the card.** For the same isolation reason the staged card cannot see the
app's `katex.min.css`; and for the SVG-as-image reason no `url(fonts/…)` in a picture
resolves. `noteCardKatex.ts` rewrites every `@font-face` to carry its woff2 as a data URL
(once per session, only for a note with math). `toSvg` is called with `skipFonts: true`
because the card carries the only faces it needs.

**The clipboard is written by the shell.** `navigator.clipboard.write` needs a permission the
desktop webview does not always grant, and it fails *silently* — the reader would be told
"copied" and paste nothing. `write_clipboard_image` decodes the PNG and calls
`arboard::set_image`, the same crate the clipboard is already read with
(`read_clipboard_image`), and answers success or failure. Bytes cross the bridge rather than
raw RGBA (a card is megabytes of pixels).

## 4. What is verified

- `bun test tests/noteCard.test.ts tests/noteCardDensity.test.ts tests/components.test.tsx tests/notesHtml.test.ts`
  — 86 pass.
- `npx tsc --noEmit` — clean.
- `cd src-tauri && cargo test` — 10 pass, including the PNG decode and its rejection of
  non-PNG bytes; `cargo check` — clean.
- `npx vite build --outDir /tmp/…` — succeeds (`?inline` CSS and `html-to-image` both bundle).
- In Safari (same WebKit as the macOS webview) a throwaway lab page using the real
  `buildNoteCard`/`noteCardKatex` produced a correct card: band picture, styled markdown,
  KaTeX glyphs, tables, code, blockquote, nested note, annotation card.
- In the running Tauri dev app the menu shows "Copy as PNG" right under "Copy as reference",
  and clicking it shows the "Painting…" status.
- **End to end on macOS (dev app):** the clipboard ends up holding a picture — `osascript -e
  'clipboard info'` reports `«class PNGf»` 233 599 bytes (plus TIFF/JPEG/GIF/BMP flavours), and
  the PNG saved from it is 1432×1706 at 2×, showing the caption line, the page band with its
  yellow strokes *and* the pins' blue writings over it, the note's markdown, nested note cards
  (CJK included), the annotation cards with real KaTeX glyphs, and the page/saved line.
  Timings from the paint's own trace: band 260 ms, stage 200 ms, `toSvg` 150 ms, raster 1.0–1.4 s
  (three passes), invoke+decode ~100 ms — about 2 s for a card, and ~3 s for one whose note points
  at two more (each nested band is a page render of its own).
- **Nested notes carry their own band.** A note that points at other notes is drawn as cards inside
  the card, and each of those is a page with its note under it. The first version painted only the
  outer strip, so the notes inside came out as text in a box — caught by looking at a real copy.
  `paintBands()` now walks `[note:<id>]` from the copied note through the document's strips (each
  painted with its highlights and pins, up to `MAX_BANDS` of them), and `buildNoteCard` takes the
  pictures as a map rather than one. Verified on the same card: both nested bands, with their
  yellow strokes, now sit above their nested notes.

### The two runtime defects the run found

**A 72 MB SVG, and "Loading error".** `html-to-image` copies the computed style of every property
onto every node, and it takes the property list from the document root — which in this app carries
Monaco's theme: ~1600 `--vscode-*` custom properties, several holding whole SVG data URLs. That is
1995 declarations per node, ~100 kB each; the card's 525 nodes came to a 72 MB SVG, which the
engine refused to load at all. Fixed by passing `includeStyleProperties` without the custom
properties (`styleProperties()` in `noteCardPng.ts`): the card's own sheet travels inside the
picture, so the variables it uses are defined there and every `var()` has already been resolved in
the standard properties' computed values. The SVG is now 5.6–9.2 MB depending on the note.

**The ACL, which would have made all of it moot

The command needs a permission entry or a build rejects the call with *"Command
write_clipboard_image not allowed by ACL"* — a copy that quietly does nothing. It was
missing, and nothing in `bun test`/`cargo check` would ever say so: `src-tauri/permissions/`
and `src-tauri/capabilities/default.json` are the only place the ACL is decided (see the note
at the top of `permissions/note-images.toml`). Added as `permissions/clipboard-image.toml` +
`allow-clipboard-image` in the default capability. **Runtime confirmation of the ACL itself
still needs step 4** — the resolved manifests are generated at build time.

## 5. What is not verified

1. ~~The clipboard write has not been seen to land~~ — **verified** (see §4). Three earlier
   mysteries were real defects, all fixed: a `loading="lazy"` band image staged off-screen
   (`decode()` waited for a load the engine never started), the missing ACL entry, and the
   Monaco-inflated SVG. The in-flight guard's stuck state was a symptom of the first.
2. **Not run on Windows / WebView2** — expected to behave (Chromium), unproven; the checklist
   to run is §9.
3. ~~Repeat copies re-embedding KaTeX fonts~~ — **not a problem**: with `skipFonts: true`
   the library embeds no fonts at all, and `katexCssForPicture()` already answers from a
   per-session cache. No code change.
4. **A very long note**: `pictureDensity()` now takes the density down towards 1× past
   12 000 device pixels rather than cutting the card, and it is unit-tested — but no picture
   that long has been *painted* in the app.
5. **The packaged build**: `katexCssForPicture` fetches `@font-face` URLs at runtime. In dev
   those are source paths; a packaged app rewrites them to `/assets/KaTeX_*.woff2` under the
   app origin (`tauri://localhost` on macOS, `http://tauri.localhost` on Windows). Only the dev
   server has been exercised, so a packaged copy of a *math* note is unproven — §9.7.

## 6. Remaining work

- [x] Rust decoding split out and tested; the PNG now crosses as a raw request body.
- [x] The ACL permission for `write_clipboard_image`.
- [x] `pictureDensity()` extracted and unit-tested; the out-of-date header comment and the
      `needsKatex` test corrected.
- [x] Tests: a card with a band *and* a pin, the density rule, `needsKatex`.
- [x] `README.md` row; this document.
- [x] **Prove the clipboard path in the app** — done on macOS: the PNG is on the clipboard and
      looks right (§4). One note with math and one with a picture were both in the card copied;
      a third (pasted-image-only) note was not tried.
- [x] **Nested notes draw their own bands** (`paintBands`), verified on a card with two
      `[note:<id>]` references (§4).
- [x] `bun.lock` picked up `html-to-image` (it now matches `package.json`).
- [ ] **Windows** — the full checklist is §9 of this document; nothing else is pending there.
- [ ] **Packaged build** — also §9: it is the same run, because the packaged app is what a
      Windows user installs, and on macOS it is the only way to prove the `/assets/KaTeX_*.woff2`
      fetch under the app origin.

## 7. Decisions

- **Caption line: keep.** It is the only thing telling a pasted card which PDF it came from.
- **`image` crate: keep.** Already in `Cargo.lock` (through `arboard`), so it adds no compile
  unit; `png` alone would mean hand-rolling the RGBA expansion.
- **`toSvg` + the settle loop: keep.** Measured on the real card: pass 1 and pass 2 differ and
  pass 3 settles, so `toPng` alone would lose the page band. Revisit only with a measurement
  that says otherwise.
- **`html-to-image` itself: keep**, with `includeStyleProperties` pruning the custom properties
  and `skipFonts` (the card carries KaTeX's faces). It earns its keep for `::before`/`::after`
  cloning (KaTeX's `.katex-stretchy` rules) and for resolving computed values; a hand-rolled
  `XMLSerializer` pass would be ~2 MB instead of ~6 MB, and that is the fallback if 6 MB ever
  becomes a problem.
- **In-flight guard and the 20 s deadline: keep.** They cost little and stop a promise that
  never settles from leaving "Painting…" on screen forever. The deadline abandons the *wait*,
  not the work: a timed-out pdf.js paint still finishes and still holds its slot, which is
  written down in the module rather than worked around.
- **`fontEmbedCSS` reuse: not needed** (see §5.3).
- **Raw-body invoke over a serialised array**: a card's PNG is hundreds of kilobytes; as a
  JSON array of numbers it is several times that.

## 8. Environment notes

- `~/.npm` is not writable by this user (`sudo chown` needed); npm installs work with
  `--cache /tmp/npm-cache`.
- **Starting the dev app from a sandboxed shell fails**: WebKit cannot create
  `~/Library/Caches/tauri-pdf-focus-viewer`, and the process exits at once. `bun dev` from a
  normal terminal is fine.
- The harness's `node`/`npx` shims (`…/dsh-desktop/harness/.desktop-bin/node` execs the DSH
  helper) break `npx tauri dev` with `unrecognized subcommand '/Applications/DSH Desktop.app/…'`.
  Run with a PATH whose `node` is a real one (e.g. nvm's) if that comes up again.
- `tests/api.test.ts` (4) and `backend/tests/cqrs.test.ts` (2) fail on a clean tree too: those
  files are byte-identical to `HEAD`, so this is pre-existing drift, not the in-progress work
  and not this feature. `git diff --stat HEAD -- backend tests/api.test.ts` is empty.

## 9. Windows: the run to do when a Windows machine is available

Nothing below is done yet. The design was checked against WebView2 (Chromium) by reading the
code, so **no code change is expected** — this is a verification pass, plus the packaged-build
check that macOS has also not had.

| Step | Why it is expected to work |
| --- | --- |
| Painting the band (pdf.js) and `html-to-image` | Same code as macOS; the library is developed against Chromium |
| The repaint-until-stable loop | Harmless: Chromium settles on the first or second paint |
| KaTeX's `fetch` of `@font-face` files | `csp` is `null` in `tauri.conf.json`, so the app origin may fetch them |
| Text fonts | The export's stack already names `Segoe UI` and `Consolas`; CJK falls back to the installed Windows faces, which an SVG image can use |
| `getImageData` after drawing a data-URL SVG | Allowed in Chromium (`html-to-image`'s own `toPng` relies on it) |
| The 12 000 px cap | Well inside WebView2's canvas limits |
| Raw-body `invoke` | Tauri 2's normal IPC on Windows |
| `arboard::set_image` | Writes **both** the `PNG` format and `CF_DIBV5` (PNG first), so Word, PowerPoint, OneNote, Teams and browsers read PNG while Paint and older apps read the bitmap; Windows derives `CF_BITMAP`/`CF_DIB` from it |
| Transparency | The canvas is opaque white (`alpha: false` + a white fill), so apps that ignore alpha do not show a black box |
| The `image` crate | Pure Rust, PNG only, no system libraries |

### 9.1 Prerequisites

Windows 10/11 with the WebView2 runtime (bundled with current Windows, or install it), plus
Bun, Node, the Rust toolchain (MSVC) and the Visual Studio C++ build tools — the same set
`bundle.ps1` needs.

```powershell
npm install                       # frontend
cd backend; bun install; cd ..    # backend
```

### 9.2 The dev run

```powershell
bun dev:win
```

`dev-win.ps1` starts the backend and `tauri dev` together (the bash `dev.sh` needs `lsof` and
POSIX process groups, which Windows does not have). The Rust side rebuilds, so the new command
and its ACL permission come with it.

### 9.3 The four copies

In the app: open a PDF that has notes, open the notes column (`⌘B` on macOS — on Windows the
same toggle in the toolbar), and right-click a note card → **Copy as PNG**. Expect the status
line to go "Painting the page N note as a picture…" → "Copied the page N note as a picture —
paste it into any application."

Do it for four cards:

1. a note that is **plain text**;
2. a note with **math** (`$…$` or `$$…$$`) — this is the KaTeX faces path;
3. a note with a **pasted picture** (`images/…` in the remark) — the `fs` + asset path;
4. a note that **points at another note** (`[note:<id>]`) or at a pin (`[annotation:<id>]`).

### 9.4 Check the clipboard formats

```powershell
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Clipboard]::GetDataObject().GetFormats()
```

Expect `PNG` and `DeviceIndependentBitmap` in the list (`Bitmap`, `DIB` may also appear).

### 9.5 Paste into three kinds of application

| Paste into | Reads | What to check |
| --- | --- | --- |
| Word or PowerPoint | the PNG format | band present, page/markdown/math legible, caption line on top |
| Paint | the bitmap | background **white**, not black; nothing clipped |
| Teams / Slack / a browser text box | PNG | arrives as an image, not a file |

For the math card: the glyphs are real maths glyphs (not fallback serif). For the CJK note:
the Chinese text is set in a CJK face, not boxes.

### 9.6 The Rust half on Windows

```powershell
cd src-tauri; cargo test
```

Expect 10 passing, including `decodes_a_png_into_rgba` and `rejects_bytes_that_are_not_a_png`.

### 9.7 The packaged build (the half macOS has not done either)

```powershell
bun bundle:win
```

Install the NSIS setup, then repeat 9.3 with the **math** card and the **pasted-picture** card.
This is the run that proves two things the dev server hides:

- `noteCardKatex.ts` fetches `@font-face` URLs at runtime. In a packaged build those are
  root-absolute `/assets/KaTeX_*.woff2` under `http(s)://tauri.localhost` rather than dev
  source paths — if they cannot be fetched, the math renders in a fallback face (readable, but
  wrong).
- a pasted picture is read from the app-data images directory rather than `backend/images`.

### 9.8 If something is wrong, what the symptom means

| Symptom (status line / console) | Likely cause |
| --- | --- |
| "the note picture did not arrive as bytes" | the raw-body invoke regressed (`tauri::ipc::Request` + `InvokeBody::Raw`) |
| "Command write_clipboard_image not allowed by ACL" | `permissions/clipboard-image.toml` or the capability entry is missing from the build |
| "could not open the clipboard" / "could not put the picture on the clipboard" | another app holds the clipboard open — retry |
| "the picture painter could not be loaded — reload the window" | the lazy chunk did not load (a dev server that went away) |
| copy finishes but the band is missing | pdf.js render failed; `console.warn("note card: the page picture could not be painted", cause)` has the reason |
| the outer band is there but a nested note has none | that note is not in this document's list (a reference into another PDF never gets one), or the card was copied before `paintBands()`; past `MAX_BANDS` references the rest are text-only |
| math in a fallback face | the KaTeX font fetch is blocked or the URLs are wrong for the packaged origin |
| black background in Paint | the canvas lost `alpha: false` / the white fill |
| "it took longer than 20s" | the paint stalled; the band render and any surviving fetches keep running (see §7) |

### 9.9 Record the result

Add a short "Verified on Windows" block under §4 with: the WebView2 version, which of the four
cards were copied, the formats from 9.4, the apps pasted into, and anything that looked wrong.
If it cannot be run, leave §5.2 as it is — "not run on Windows" is the honest state.
