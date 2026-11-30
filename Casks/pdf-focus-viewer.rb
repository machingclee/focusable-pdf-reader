# Source of truth for the tap's copy of this cask.
#
# .github/workflows/release.yml copies this file into machingclee/homebrew-tap
# and rewrites the `version` and `sha256` lines for the tag being released. The
# url interpolates #{version}, so the asset name is the only other thing that
# has to stay in step with the workflow's ASSET_STEM.
cask "pdf-focus-viewer" do
  version "0.1.2"
  sha256 "be83010fef6e5b17695cd7a1d0cdb49592b9361d142a6e349a3060737883cd03"

  url "https://github.com/machingclee/focusable-pdf-reader/releases/download/v#{version}/PDF.Focus.Viewer_#{version}_aarch64.dmg"
  name "PDF Focus Viewer"
  desc "PDF reader with a focus-mode reading strip and study notes"
  homepage "https://github.com/machingclee/focusable-pdf-reader"

  # Only the Apple Silicon dmg is built: the backend sidecar is compiled for
  # darwin-arm64 and is embedded in the bundle. Intel Macs have no artifact.
  depends_on arch: :arm64

  app "PDF Focus Viewer.app"

  caveats <<~EOS
    PDF Focus Viewer is ad-hoc signed, not notarized: notarization needs a paid
    Apple Developer account. Homebrew applies macOS's quarantine attribute to
    what it installs, so Gatekeeper refuses the first launch.

    Clear it once, before launching:

      xattr -cr "/Applications/PDF Focus Viewer.app"

    or launch the app, let Gatekeeper block it, and allow it in
    System Settings > Privacy & Security > Open Anyway.

    Homebrew's --no-quarantine used to do this during install; it was removed in
    6.0.14, so the attribute is cleared afterwards instead. The bundle stays
    ad-hoc signed, which is what Apple Silicon requires to exec it at all —
    nothing further has to be disabled.
  EOS
end
