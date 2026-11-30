#!/usr/bin/env bash
#
# One-time bootstrap of <owner>/homebrew-tap with the initial cask.
#
# The workflow in .github/workflows/release.yml pushes every later cask update,
# so this only has to run once — and it has to run *before* the first tagged
# release, because the workflow clones the tap and would fail on a missing or
# empty repository.
#
#   scripts/seed-homebrew-tap.sh          # asks before creating and before pushing
#   scripts/seed-homebrew-tap.sh --yes    # no prompts
#
# Needs `gh auth login` done, with a token that can create repositories and
# write contents in the tap.
set -euo pipefail

cd "$(dirname "$0")/.."

CASK_TOKEN="pdf-focus-viewer"
cask_path="Casks/${CASK_TOKEN}.rb"

assume_yes=0
[ "${1:-}" = "--yes" ] && assume_yes=1

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
fail() {
  printf '\033[1;31merror:\033[0m %s\n' "$*" >&2
  exit 1
}

confirm() {
  [ "$assume_yes" -eq 1 ] && return 0
  local reply
  read -r -p "$1 [y/N] " reply
  case "$reply" in
    [yY]*) return 0 ;;
    *) return 1 ;;
  esac
}

# --- preflight -------------------------------------------------------------
[ -f "$cask_path" ] || fail "${cask_path} not found; run this from the project root"
command -v gh >/dev/null 2>&1 || fail "the gh CLI is required (https://cli.github.com)"
gh auth status >/dev/null 2>&1 || fail "gh is not logged in; run 'gh auth login' first"
command -v base64 >/dev/null 2>&1 || fail "base64 is required"

origin="$(git remote get-url origin 2>/dev/null || true)"
owner="$(printf '%s' "$origin" | sed -nE 's#.*github\.com[:/]([^/]+)/[^/]+(\.git)?$#\1#p')"
[ -n "$owner" ] || fail "could not work out the GitHub owner from origin (${origin:-none})"
tap="${owner}/homebrew-tap"

version="$(sed -nE 's/^[[:space:]]*version[[:space:]]+"(.*)"[[:space:]]*$/\1/p' "$cask_path" | head -1)"
[ -n "$version" ] || fail "could not read the version from ${cask_path}"

# The cask ships pointing at a real artifact; seeding it against a URL that
# 404s would make every `brew install` fail with a download error that says
# nothing about the cause.
dmg_url="$(sed -nE 's/^[[:space:]]*url[[:space:]]+"(.*)"[[:space:]]*$/\1/p' "$cask_path" | head -1 |
  sed -e "s/#{version}/${version}/g")"
if [ -n "$dmg_url" ]; then
  code="$(curl -sIL -o /dev/null -w '%{http_code}' "$dmg_url" || echo 000)"
  [ "$code" = "200" ] || fail "the dmg this cask points at does not exist (HTTP ${code}): ${dmg_url}"
  info "release asset reachable: ${dmg_url}"
fi

info "tap: ${tap}   cask: ${cask_path} (version ${version})"

# --- repository ------------------------------------------------------------
if gh repo view "$tap" >/dev/null 2>&1; then
  info "repository ${tap} already exists"
else
  confirm "Create the PUBLIC repository ${tap}?" || fail "aborted; nothing was created"
  gh repo create "$tap" --public \
    --description "Homebrew tap for ${owner}'s macOS apps"
  info "created ${tap}"
fi

# --- cask file -------------------------------------------------------------
# The contents API is used rather than a clone so an empty repository (no
# default branch yet) and a populated one are the same code path: the first PUT
# creates the branch.
existing_sha="$(gh api "repos/${tap}/contents/${cask_path}" --jq '.sha' 2>/dev/null || true)"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
base64 <"$cask_path" | tr -d '\n' >"$tmp"

if [ -n "$existing_sha" ]; then
  action="Update"
  message="Update ${CASK_TOKEN} to ${version}"
else
  action="Add"
  message="Add ${CASK_TOKEN} ${version}"
fi

confirm "${action} ${cask_path} in ${tap} (${message})?" || fail "aborted; the repository was left untouched"

api_args=(--method PUT "repos/${tap}/contents/${cask_path}" -f "message=${message}" -F "content=@${tmp}")
[ -n "$existing_sha" ] && api_args+=(-f "sha=${existing_sha}")

gh api "${api_args[@]}" --jq '.commit.html_url'

info "done. Point HOMEBREW_TAP_TOKEN at a PAT with 'Contents: Read and write' on ${tap},"
info "then push a v* tag to build and publish."
