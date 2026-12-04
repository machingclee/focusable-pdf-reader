<div align="center">
    <img width="142" alt="pdf focus reader logo" src="https://github.com/user-attachments/assets/3f0d63ac-6825-456a-aaaf-ee1df35bed48">
    <h1>PDF Focus Viewer</h1>
</div>

https://github.com/user-attachments/assets/1a3b9f97-35ef-4eca-9f08-70de75a2414d

A Mac-friendly Tauri PDF reader with a focus-mode reading strip and markdown notes on the passages you frame.

## Install (macOS)

Apple Silicon, with [Homebrew](https://brew.sh):

```bash
brew install --cask machingclee/tap/pdf-focus-viewer
xattr -cr "/Applications/PDF Focus Viewer.app"
```

Upgrade with

```
brew upgrade --cask pdf-focus-viewer
```

## Dev

Commands below use [Bun](https://bun.sh). They are ordinary `package.json` scripts, so npm, pnpm, or yarn run the same ones (`npm run dev`, `pnpm dev`, `yarn bundle`). The backend is a Bun process, so Bun stays installed either way.

```bash
bun install
cd backend && bun install && cd ..
```

```bash
bun dev        # macOS
bun dev:win    # Windows
```

`bun dev` starts the backend and the Tauri app together; Ctrl-C stops both. On Windows, `bun dev:win` does the same from PowerShell.

## Build

```bash
bun bundle        # macOS: .app and .dmg  →  src-tauri/target/release/bundle/macos/ and .../dmg/
bun bundle:win    # Windows: NSIS setup and MSI  →  src-tauri/target/release/bundle/nsis/ and .../msi/
```

## Shortcuts

`⌘` is Ctrl on Windows, `⌥` is Alt, and `⇧` is Shift.

| Action                                                               | Keys                                                     |
| -------------------------------------------------------------------- | -------------------------------------------------------- |
| Open a PDF                                                           | `⌘O` / `Ctrl+O`                                          |
| Open in a new window                                                 | `⌘N` / `Ctrl+N`                                          |
| Find                                                                 | `⌘F` / `Ctrl+F`                                          |
| Find next / previous                                                 | `⌘G` / `⌘⇧G`                                             |
| Focus mode on                                                        | double-click a paragraph, or `⌘` + drag; `Esc` closes it |
| Toggle the highlight pen                                             | `H`, or right-click → Toggle highlight                   |
| Thinner / thicker highlight brush                                    | `[` / `]` while the pen is down                          |
| Annotation tool (pin text anywhere)                                  | `A`, or right-click → Add annotation                     |
| Edit an annotation                                                   | double-click the pin, or right-click → Edit with preview |
| Save a note or annotation                                            | `⌘S` or `⌘↵`                                             |
| Annotation text size                                                 | right-click the pin → Text size (per pin, 5–13 pt)       |
| Copy a note as a picture                                             | right-click the note card → Copy as PNG                  |
| Step back one layer (strip → event log → menu → find → notes column) | `Esc`                                                    |
| Zoom in / out, fit width                                             | `⌘+` / `⌘-`, `⌘0`                                        |
| Strip taller / shorter                                               | `]` / `[`                                                |
| Strip by 1 pt / ×3                                                   | `⌥]` `⌥[` / `⌘]` `⌘[`                                    |
| Move strip                                                           | `↑` / `↓`                                                |
| Move strip 1 px                                                      | `⌥↑` / `⌥↓`                                              |
| Undo / redo                                                          | `⌘Z` / `⌘Y`, or `⌘⇧Z`                                    |
| Back / forward through reading places (page, strip, notes column)    | `⌥←` / `⌥→`                                              |
| PDF tab / Library tab                                                | `⌘1` / `⌘2`                                              |
| Close the PDF on screen (or the window, with none open)              | `⌘W`                                                     |
| Close the window                                                     | `⇧⌘W`                                                    |
| Pages rail                                                           | `⌘B`, or `T`                                             |
| Notes column                                                         | `⌘⌥B`                                                    |
| Notes in a window of their own                                       | `⌘⌥⇧B`                                                   |
| Note editor: preview / hide preview                                  | `⌘B` / `⌘⌥B`                                             |
| Note editor: find, cancel, close                                     | `⌘F`, `Esc`, `⌘W`                                        |
| Note editor: text size                                               | `⌘+` / `⌘-`, `⌘0`                                        |
