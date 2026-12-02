---
name: ci--homebrew-cask-first-release
description: >-
  Publish a macOS app as a Homebrew Cask for the first time, without a paid Apple
  Developer account: ad hoc sign the bundle, package the dmg, create a personal
  tap, create a tap token, and add a tag-driven GitHub Actions workflow that
  publishes the release and rewrites the cask. Use when asked to "make the app
  brew installable", "set up a Homebrew tap", "publish the first release", "ship
  a dmg users can install with brew", or to port this distribution setup to
  another macOS project.
---

# First Homebrew Cask Release

Takes a macOS app that has never been distributed and makes one command work for
users: `brew install --cask <owner>/<tap>/<token>`. No paid Apple Developer
account is needed, and the app is ad hoc signed instead of notarized.

The invariant that everything follows: **Homebrew never asks GitHub for the
latest release.** A cask is a Ruby file in a git repository (the tap) that names
one edition: `version`, `sha256`, and a `url` that interpolates the version.
Whatever that file says is what users get. So "publishing" is two writes, one to
the app repo (the release asset) and one to the tap (the cask).

## Mandatory Trigger

Invoke this skill when the user asks for any of:

- "make the app installable with brew" / "set up Homebrew distribution"
- "create a tap" / "publish the first release" / "ship a dmg with a cask"
- porting this setup to another macOS project (Tauri, Electron, Xcode)
- diagnosing why `brew install --cask` fails on an app that is not notarized

After the first release, later versions are a version bump and a tag. When this project
has `ci--homebrew-cask-next-release`, use that skill for them.

## Step 0: Fill In The Values

Collect these before writing anything. Everything later substitutes into this
table, and repeats rather than appearing as a placeholder.

| Value | Meaning | Example (this repo) |
| --- | --- | --- |
| App repo | source of the app | `machingclee/focusable-pdf-reader` |
| Tap repo | must be named `homebrew-<suffix>` | `machingclee/homebrew-tap` |
| Tap name | `<owner>/<suffix>`, prefix stripped | `machingclee/tap` |
| Cask token | filename without `.rb` | `pdf-focus-viewer` |
| App bundle | name of the `.app` | `PDF Focus Viewer.app` |
| Asset stem | dmg name with dots, not spaces | `PDF.Focus.Viewer` |
| Arch | Apple Silicon only, or universal | `aarch64` |
| Version file | what the workflow checks against the tag | `src-tauri/tauri.conf.json` |

The `homebrew-` prefix is mandatory. Homebrew builds the clone URL as
`https://github.com/#{user}/homebrew-#{suffix}`, so a repo named `homebrew-tap`
is addressed as `owner/tap`.

## Step 1: Make The Bundle Signable

macOS applies two independent checks, and they fail differently:

- The Kernel checks the Signature before it starts a Binary. An arm64 Binary with
  no valid Signature does not start at all.
- Gatekeeper checks the Quarantine Attribute at first launch. A quarantined app
  without a Notarization Ticket is blocked with a dialog.

An ad hoc signature satisfies the first check. Only Notarization satisfies the
second, and that needs the paid account. So signing is a requirement here, not a
formality: a linker-signed bundle fails `codesign --verify` and a downloaded copy
is reported as damaged.

Build without signing, then sign, then package. Never let the build tool sign.

```bash
# Tauri: --no-sign is the flag that actually disables signing
npx tauri build --bundles app --no-sign

# Xcode equivalent
CODE_SIGN_IDENTITY="" CODE_SIGNING_REQUIRED=NO xcodebuild -scheme MyApp -configuration Release
```

Do not pass an empty `APPLE_SIGNING_IDENTITY`. Tauri signs whatever it finds in
that variable, and an empty value is still a set value, so the build tries to
sign with an empty identity and fails.

Sign inside out: nested executables first, then the bundle that contains them.

```bash
app="src-tauri/target/release/bundle/macos/My App.app"

# Every embedded helper is its own Mach-O executable and the bundle covers it
codesign --force --sign - "$app/Contents/MacOS/my-helper"
codesign --force --deep --sign - "$app"

# The Signature is the deliverable; stop here when it does not verify
codesign --verify --deep --strict --verbose=2 "$app"
```

## Step 2: Package The Dmg From The Signed Bundle

Order matters. `tauri build` copies the bundle into the dmg as part of bundling,
before any later signing step can run, so a plain build ships an unverifiable
bundle. Build the app only (`--bundles app`), sign it, then make the image.

```bash
staging="$(mktemp -d)"
cp -R "$app" "$staging/"
ln -s /Applications "$staging/Applications"
hdiutil create -volname "My App" -srcfolder "$staging" -ov -format UDZO "My.App_1.0.0_aarch64.dmg"

# A failed conversion leaves a ~512 byte stub with the right name
size="$(stat -f%z "My.App_1.0.0_aarch64.dmg")"
[ "$size" -ge 1048576 ] || { echo "truncated stub"; exit 1; }
hdiutil verify "My.App_1.0.0_aarch64.dmg"
shasum -a 256 "My.App_1.0.0_aarch64.dmg"
```

Write the asset name with dots from the start. GitHub rewrites spaces to dots on
upload, and the cask URL must match the uploaded name exactly.

Recent macOS deprecates `hdiutil create`; `diskutil image create from --format
UDZO --volumeName "My App" "$staging" out.dmg` is the fallback.

## Step 3: Write The Cask

`Casks/<token>.rb` in the app repo is the source of truth. The workflow copies it
into the tap and rewrites the two value lines.

```ruby
cask "my-app" do
  version "1.0.0"
  sha256 "<sha256 of the dmg>"

  url "https://github.com/owner/repo/releases/download/v#{version}/My.App_#{version}_aarch64.dmg"
  name "My App"
  desc "What the app does"
  homepage "https://github.com/owner/repo"

  depends_on arch: :arm64

  app "My App.app"

  caveats <<~EOS
    This build is ad hoc signed and not notarized. Clear the quarantine
    attribute before the first launch:

      xattr -cr "/Applications/My App.app"
  EOS
end
```

`depends_on arch: :arm64` stops an Intel machine from installing an arm64-only
build. The `url` interpolates `#{version}`, so only `version` and `sha256` change
between releases.

## Step 4: Create And Seed The Tap

The workflow clones the tap, so the tap must exist with at least one commit
before the first release: cloning an empty repository fails.

```bash
gh repo create owner/homebrew-tap --public --description "Homebrew tap"
base64 < Casks/my-app.rb | tr -d '\n' > /tmp/cask.b64
gh api -X PUT repos/owner/homebrew-tap/contents/Casks/my-app.rb \
  -f message="Add my-app 1.0.0" \
  -F content=@/tmp/cask.b64
```

The contents API creates the default branch on the first write, which is the only
way to seed a repository that has no commits.

## Step 5: Create The Tap Token

`GITHUB_TOKEN` is scoped to the repository that runs the workflow, so it cannot
write into the tap. A personal access token supplies the reach.

| Token type | Scope to grant | Reach |
| --- | --- | --- |
| Fine-grained | `Contents: Read and write` on the tap repo | One repository |
| Classic | `repo` | Every repository of the account |

A fine-grained token is the smaller credential. Store either one as a repository
secret named `HOMEBREW_TAP_TOKEN` in the app repo.

Test the token before storing it. A secret is write-only, so a wrong value is
invisible afterwards.

```bash
read -rsp "token: " TOKEN && echo
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" \
  https://api.github.com/repos/owner/homebrew-tap
gh secret set HOMEBREW_TAP_TOKEN --repo owner/repo
```

`200` is good. `401` means the token is invalid, expired or revoked. `404` means
it was never granted that repository.

## Step 6: Add The Release Workflow

`.github/workflows/release.yml`, triggered by `push: tags: v*`. The steps, in
order, and why each one exists:

1. Assert the runner architecture matches the product. An x64 runner embeds an
   arm64 helper into an x64 shell when the helper is cross-compiled.
2. Resolve the version from the tag and compare it to the version file. A
   mismatch publishes an asset whose name and contents disagree.
3. Check the token by using it against the API, including the `push`
   permission. A secret that exists is not a secret that works.
4. Build the helper, then the bundle, with signing disabled.
5. Ad hoc sign the helper, then the bundle, then verify.
6. Package the dmg, check the size, verify it, compute the checksum.
7. Publish the release with `gh release create`, or `gh release upload --clobber`
   when the release already exists, so a re-run is idempotent.
8. Clone the tap with the token, copy the cask, rewrite `version` and `sha256`,
   run `ruby -c` and two `grep` assertions, commit and push.

The rewrite reads values from the environment. A `$1` inside a double-quoted
`perl` expression is expanded by the shell, so the pattern stays single-quoted
and reads `$ENV{VERSION}`.

```bash
VERSION="$version" perl -pi -e 's/^(\s*version\s+)".*"/$1"$ENV{VERSION}"/' "$cask"
SHA="$sha" perl -pi -e 's/^(\s*sha256\s+)".*"/$1"$ENV{SHA}"/' "$cask"
ruby -c "$cask"
```

If this workflow is embedded in a Markdown document, wrap the listing in four
backticks: the summary step prints a fenced block, so the file contains a bare
`echo '```bash'` line that would close a three-backtick fence early.

## Step 7: Cut The First Release

```bash
git commit -am "chore(release): 1.0.0"
git tag -a v1.0.0 -m "1.0.0"
git push origin main v1.0.0
gh run list --limit 1 && gh run watch "<run-id>"
```

The release publishes before the cask syncs, so a failure at the last step leaves
a live release and a stale cask. Users see nothing new until the cask moves.

## Verification

| Check | Command | Expected |
| --- | --- | --- |
| Release assets | `gh release view v1.0.0 --json assets` | dmg and `.sha256` |
| Signature | `codesign --verify --deep --strict <app>` | satisfies its Designated Requirement |
| Asset integrity | `shasum -a 256 <dmg>` | equals the value in the cask |
| Tap cask | `gh api .../contents/Casks/<token>.rb` | same version and checksum |
| Install | `brew install --cask owner/tap/token` | app appears in `/Applications` |

## Pitfalls That Cost Time

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Bad credentials` after a full build | token checked late, or dead on arrival | validate with the API before building |
| `not acquired by Runner of type hosted` | macOS arm64 capacity | `gh run rerun "<run-id>"` |
| `It seems there is already an App at …` | an app at that path was not installed by brew | `brew install --cask --force` once |
| `code has no resources but signature indicates they must be present` | dmg built before signing, or only the executable signed | sign, then package |
| window opens and paints nothing on an older macOS | a nested helper's `minos` is above that macOS | `vtool -show-build` the helper, pin the toolchain |
| `--no-quarantine` rejected as an invalid option | Homebrew removed it in `6.0.14` | `xattr -cr` after install |

## Notes On Quarantine

Homebrew applies the Quarantine Attribute to each download, so every new version
is blocked once. The user clears it with `xattr -cr "/Applications/My App.app"`,
or launches once and allows it under System Settings, Privacy and Security, Open
Anyway. Do not document `--no-quarantine`: Homebrew hid it in `4.6.19` and removed
it in `6.0.14`.

## Reference Implementation

The working setup this skill was extracted from:

- `.github/workflows/release.yml` in this repo
- `Casks/pdf-focus-viewer.rb`
- `scripts/seed-homebrew-tap.sh`
- full narrative: article `677-publish-and-update-a-macos-app-through-a-homebrew-tap` in the blog repo
