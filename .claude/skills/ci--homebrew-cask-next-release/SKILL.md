---
name: ci--homebrew-cask-next-release
description: >-
  Cut the next release of PDF Focus Viewer and make it installable with
  `brew upgrade --cask pdf-focus-viewer`: bump the versions, tag, push, then
  confirm the tap cask moved and repair it when the sync failed. Use when asked
  to "release a new version", "ship v1.0.x", "cut a patch release", "publish the
  update", or when a Homebrew user needs a newer build than 1.0.0.
---

# Next Homebrew Cask Release

The repeatable update loop for this repository. The first release needed the tap,
the token and the workflow; every release after that is a version bump and a tag,
and the workflow does the rest.

Send one tag, and the pipeline builds the `pdf-backend` sidecar, builds and signs
the bundle, packages `PDF.Focus.Viewer_<version>_aarch64.dmg`, publishes the
release, and commits the new `version` and `sha256` into
`machingclee/homebrew-tap`.

If the tap repository, the token or `.github/workflows/release.yml` does not exist yet,
this is not a next release: use `ci--homebrew-cask-first-release` instead.

## Mandatory Trigger

Invoke this skill when the user asks to:

- release, publish or ship a new version of PDF Focus Viewer
- bump the version to a specific number (`1.0.1`, `1.1.0`, `2.0.0`)
- fix a Homebrew install that is "stuck on the old version"
- recover a release whose cask did not update

## Preconditions

Check these first. Each one fails in seconds now, instead of after a build.

```bash
# 1. the tap token still works (401 = regenerate, 404 = not granted the repo)
read -rsp "token: " TOKEN && echo
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" \
  https://api.github.com/repos/machingclee/homebrew-tap

# 2. the tap exists and has a commit (an empty repo makes the clone fail)
gh api repos/machingclee/homebrew-tap/commits?per_page=1 --jq '.[0].sha'

# 3. the working tree is clean and main is in sync
git status --short && git fetch -q origin && git status -sb | head -1
```

The secret `HOMEBREW_TAP_TOKEN` must be valid, not merely present. If it needs
regenerating: fine-grained token, `Contents: Read and write`, on
`machingclee/homebrew-tap` only, then
`gh secret set HOMEBREW_TAP_TOKEN --repo machingclee/focusable-pdf-reader`.

## Step 1: Bump The Version In Five Places

`src-tauri/tauri.conf.json` is the version the workflow checks, and the one that
ends up in `Info.plist` and in the dmg name. The other four keep the project
consistent.

Ask which number to use when the request does not name one. Patch releases are
the default. The script below reads the current version from `tauri.conf.json`,
so it works for any starting version and changes exactly one line per file.

```bash
new=1.0.2   # ask which number if not given

python3 - "$new" <<'PY'
import json, pathlib, re, sys

new = sys.argv[1]
tauri = pathlib.Path("src-tauri/tauri.conf.json")
old = json.loads(tauri.read_text())["version"]

# JSON files: match the exact version field, keep the rest of the file untouched
pattern = re.compile(r'("version":\s*)"' + re.escape(old) + r'"')
for name in ("src-tauri/tauri.conf.json", "package.json", "backend/package.json"):
    path = pathlib.Path(name)
    text, count = pattern.subn(r'\g<1>"' + new + '"', path.read_text(), count=1)
    assert count == 1, f"{name}: version field not found"
    path.write_text(text)

# Cargo.toml: the crate's own version line
toml = pathlib.Path("src-tauri/Cargo.toml")
text, count = re.subn(r'^version = "' + re.escape(old) + r'"',
                      f'version = "{new}"', toml.read_text(), count=1, flags=re.M)
assert count == 1, "Cargo.toml: version line not found"
toml.write_text(text)

# Cargo.lock: the entry for this crate only
lock = pathlib.Path("src-tauri/Cargo.lock")
text, count = re.subn(r'(name = "tauri-pdf-focus-viewer"\nversion = )"' + re.escape(old) + r'"',
                      r'\g<1>"' + new + '"', lock.read_text(), count=1)
assert count == 1, "Cargo.lock: crate entry not found"
lock.write_text(text)

print(f"{old} -> {new} in 5 files")
PY
```

Do not rewrite `tauri.conf.json` with `json.dumps`: it reflows arrays and turns a
one-line bump into a whole-file diff.

Prove the lockfile matches before pushing:

```bash
cd src-tauri && cargo metadata --locked --no-deps --offline >/dev/null && echo consistent && cd ..
```

Confirm all five moved:

```bash
python3 -c "import json;print(json.load(open('src-tauri/tauri.conf.json'))['version'])"
python3 -c "import json;print(json.load(open('package.json'))['version'])"
python3 -c "import json;print(json.load(open('backend/package.json'))['version'])"
grep -m1 '^version' src-tauri/Cargo.toml
grep -A1 'name = "tauri-pdf-focus-viewer"' src-tauri/Cargo.lock | tail -1
```

## Step 2: Commit, Tag, Push

The tag must equal the version in `tauri.conf.json`. The guard compares them and
fails the run before any build when they differ, publishing nothing.

```bash
git commit -am "chore(release): $new"
git tag -a "v$new" -m "$new"
git push origin main "v$new"
```

Push `main` and the tag together so the branch and the tag sit on the same
commit.

## Step 3: Watch The Run

```bash
gh run list --repo machingclee/focusable-pdf-reader --limit 1
gh run watch "<run-id>" --repo machingclee/focusable-pdf-reader
```

macOS arm64 runners queue, sometimes for 10 to 20 minutes. If the run is
cancelled with `The job was not acquired by Runner of type hosted even after
multiple attempts`, that is capacity, not a defect: `gh run rerun "<run-id>"`. The
tag stays valid, so no re-tagging is needed.

Typical durations: 12 seconds to the token preflight, about 7 minutes for the
rest on a warm cache, longer on a cold one.

## Step 4: Confirm The Tap Moved

This is the step that decides whether users can actually upgrade. The release
existing is not enough.

```bash
gh api repos/machingclee/homebrew-tap/contents/Casks/pdf-focus-viewer.rb \
  --jq '.content' | tr -d '\n' | base64 -d | grep -E '^  (version|sha256)'

gh release view "v$new" --repo machingclee/focusable-pdf-reader --json assets \
  --jq '.assets[].name'
```

The tap must read the new version, and its `sha256` must equal the `.sha256`
asset on the release. When those agree, the release is delivered.

## Step 5: Tell Users What To Run

```bash
brew upgrade --cask pdf-focus-viewer
xattr -cr "/Applications/PDF Focus Viewer.app"
```

`brew upgrade` refreshes the tap itself, so users do not need `brew update` first.
The second command runs after every upgrade, because Homebrew re-quarantines each
download. First-time users run
`brew install --cask machingclee/tap/pdf-focus-viewer`.

## Recovery: The Cask Did Not Update

The cask sync is the last workflow step, so a failure there leaves a published
release and a cask on the old version. Users see nothing new.

Re-run first, which is idempotent:

```bash
gh run rerun "<run-id>" --repo machingclee/focusable-pdf-reader
```

When a re-run is not possible, push the cask by hand. Take the checksum from the
release asset, never from the local build:

```bash
new=1.0.1
sha="$(gh release download "v$new" --repo machingclee/focusable-pdf-reader \
  --pattern '*.sha256' --output - | awk '{print $1}')"

tmp="$(mktemp)"
cp Casks/pdf-focus-viewer.rb "$tmp"
VERSION="$new" perl -pi -e 's/^(\s*version\s+)".*"/$1"$ENV{VERSION}"/' "$tmp"
SHA="$sha" perl -pi -e 's/^(\s*sha256\s+)".*"/$1"$ENV{SHA}"/' "$tmp"
ruby -c "$tmp"

existing="$(gh api repos/machingclee/homebrew-tap/contents/Casks/pdf-focus-viewer.rb --jq '.sha')"
base64 < "$tmp" | tr -d '\n' > /tmp/cask.b64
gh api -X PUT repos/machingclee/homebrew-tap/contents/Casks/pdf-focus-viewer.rb \
  -f "message=Update pdf-focus-viewer to $new" \
  -F content=@/tmp/cask.b64 \
  -f "sha=$existing" --jq '.commit.html_url'
```

The contents API needs the current blob `sha`, or it rejects the write. The
command prints the commit URL.

## Failure Quick Reference

| Where it fails | Message | Fix |
| --- | --- | --- |
| `Resolve and check the version` | `tag … implies … the bundle config says …` | bump `tauri.conf.json`, then re-tag |
| `Check the tap token works` | `rejected with HTTP 401` | regenerate the token, re-set the secret, `gh run rerun` |
| `Check the tap token works` | `cannot see … (HTTP 404)` | grant the tap repo to the fine-grained token |
| `Check the tap token works` | `can read … but cannot push` | set `Contents: Read and write` |
| `Build the backend sidecar` | `no executable at src-tauri/binaries/…` | `cd backend && bun install` locally to reproduce |
| `Ad-hoc sign the .app` | `signature does not verify` | confirm `--bundles app` was used and signing followed |
| whole job | `not acquired by Runner` | `gh run rerun "<run-id>"` |
| `Sync the cask into the tap` | `Bad credentials` | token, then re-run or use the manual push above |

## Done Means

- `gh release view "v$new"` lists `PDF.Focus.Viewer_$new_aarch64.dmg` and its `.sha256`.
- The tap cask names `$new` with the checksum of that asset.
- `git tag --list "v$new"` shows the tag on the version-bump commit.
- No uncommitted change left in the five version files.

## Reference

- `.github/workflows/release.yml` in this repo
- `Casks/pdf-focus-viewer.rb`
- full narrative: article `677-publish-and-update-a-macos-app-through-a-homebrew-tap` in the blog repo
