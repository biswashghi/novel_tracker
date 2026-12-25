#!/usr/bin/env bash
set -euo pipefail

apple_team_id="3LQK7JJTX2"
macos_minimum="12.0"

root_dir="$(cd "$(dirname "$0")/.." && pwd)"

# A shallow CI checkout makes every release look like build 1. Refuse to
# package it rather than upload an incorrect/duplicate Apple build number.
if [[ "$(git -C "$root_dir" rev-parse --is-shallow-repository)" != false ]]; then
  echo "Safari packaging requires full Git history for Apple's build number. Use actions/checkout with fetch-depth: 0 or git fetch --unshallow." >&2
  exit 1
fi
build_number="$(git -C "$root_dir" rev-list --count HEAD)"

# .github/workflows/pr.yml sets this to keep PR validation builds clearly
# distinct from a real release's version (see AGENTS.md — Versioning).
# Empty/unset in the normal release path, where package.json's own version
# is used as-is.
marketing_version="${NOVEL_TRACKER_VERSION_OVERRIDE:-$(node -p "require('$root_dir/package.json').version")}"

echo "Building Safari extension..."
# Not `build_args=(); ...; "${build_args[@]}"` — expanding an empty array
# under `set -u` throws "unbound variable" on bash < 4.4, which is what
# macOS ships by default (3.2, frozen there for licensing reasons).
if [[ -n "${NOVEL_TRACKER_VERSION_OVERRIDE:-}" ]]; then
  npm --prefix "$root_dir" run build:safari -- "--version-override=$NOVEL_TRACKER_VERSION_OVERRIDE"
else
  npm --prefix "$root_dir" run build:safari
fi

# Safari extension staging can remain temporary.
stage_dir="$(mktemp -d /tmp/novel-tracker-safari-extension.XXXXXX)"
trap 'rm -rf "$stage_dir"' EXIT

# Keep the generated Xcode project in a persistent location.
project_dir="$root_dir/build/safari-xcode"

rm -rf "$project_dir"
mkdir -p "$project_dir"

# ---------------------------------------------------------------------------
# Stage WebExtension
# ---------------------------------------------------------------------------

# JavaScript template expressions below belong to Node, not this shell.
# shellcheck disable=SC2016
node --input-type=module -e '
  import { cp, readFile, writeFile } from "node:fs/promises";

  const [source, destination] = process.argv.slice(1);

  await cp(source, destination, { recursive: true });

  const manifestPath = `${destination}/manifest.json`;
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`
  );
' "$root_dir/dist-safari" "$stage_dir"

# ---------------------------------------------------------------------------
# Generate Xcode project
# ---------------------------------------------------------------------------

echo "Generating Safari Xcode project..."

xcrun safari-web-extension-converter "$stage_dir" \
  --app-name "Novel Tracker" \
  --bundle-identifier "app.noveltracker.extension" \
  --project-location "$project_dir" \
  --copy-resources \
  --no-open \
  --force \
  --no-prompt

generated_app_dir="$project_dir/Novel Tracker"
node "$root_dir/scripts/brand-safari.mjs" "$generated_app_dir"
xcode_project="$generated_app_dir/Novel Tracker.xcodeproj/project.pbxproj"
xcode_project_bundle="$generated_app_dir/Novel Tracker.xcodeproj"

# Xcode 27 can emit project.xcproj. The scheme generator and signing
# patches below consume the classic format, so use Xcode's own conversion.
if [[ ! -f "$xcode_project" && -f "$xcode_project_bundle/project.xcproj" ]]; then
  xcodebuild -project "$xcode_project_bundle" -convert-project pbxproj
fi

# ---------------------------------------------------------------------------
# Share the auto-generated schemes
# ---------------------------------------------------------------------------
#
# `xcrun safari-web-extension-converter` doesn't persist any .xcscheme files
# at all — Xcode synthesizes an implicit scheme per target on the fly, which
# `xcodebuild -list` and interactive Xcode can see, but non-interactive
# `xcodebuild archive`/`fastlane build_app` (safari-app/fastlane/Fastfile)
# requires a real, *shared* .xcscheme file on disk to find and build against
# — confirmed by hand: fastlane failed with "Couldn't find specified scheme
# ... make sure the scheme is shared" until these were generated. Uses the
# `xcodeproj` gem (locked with the release toolchain in Gemfile.lock) to write
# one for each app target, matching what Xcode's own "New Scheme" produces.

echo "Sharing Xcode schemes for non-interactive builds..."

command -v bundle >/dev/null || { echo "Bundler is required for Safari packaging." >&2; exit 1; }
bundle check >/dev/null || { echo "Run bundle install before Safari packaging." >&2; exit 1; }

bundle exec ruby -e '
  require "xcodeproj"

  project_path = ARGV[0]
  # Xcode 27 writes a named destination which xcodeproj drops when Fastlane
  # updates signing. Preserve PlugIns so the archive contains a single app.
  pbx = File.join(project_path, "project.pbxproj")
  source = File.read(pbx)
  plugins = Xcodeproj::Constants::COPY_FILES_BUILD_PHASE_DESTINATIONS.fetch(:plug_ins)
  if source.gsub!(/dstSubfolder = "?PlugIns"?;/, "dstSubfolderSpec = #{plugins};")
    File.write(pbx, source)
  end
  project = Xcodeproj::Project.open(project_path)

  ["Novel Tracker (macOS)", "Novel Tracker (iOS)"].each do |target_name|
    target = project.targets.find { |t| t.name == target_name }
    raise "Target not found: #{target_name}" unless target
    embedded = target.copy_files_build_phases.any? do |phase|
      phase.symbol_dst_subfolder_spec == :plug_ins &&
        phase.files_references.any? { |file| file.path.end_with?(".appex") }
    end
    raise "#{target_name} must embed its Safari extension under PlugIns" unless embedded

    scheme = Xcodeproj::XCScheme.new
    scheme.add_build_target(target)
    scheme.set_launch_target(target)
    # Xcodeproj defaults this to true, which pops Xcode/Organizer open after
    # every archive — surprising and unwanted for a script meant to run
    # non-interactively (CI, or a developer just running the packaging step).
    scheme.archive_action.reveal_archive_in_organizer = false
    scheme.save_as(project_path, target_name, true)
  end
' "$xcode_project_bundle"

# ---------------------------------------------------------------------------
# Install custom native Swift bridge
# ---------------------------------------------------------------------------

handler_path="$generated_app_dir/Shared (Extension)/SafariWebExtensionHandler.swift"

cp \
  "$root_dir/safari-native/SafariWebExtensionHandler.swift" \
  "$handler_path"
cp "$root_dir/safari-native/iOS/SceneDelegate.swift" "$generated_app_dir/iOS (App)/SceneDelegate.swift"
cp "$root_dir/safari-native/macOS/AppDelegate.swift" "$generated_app_dir/macOS (App)/AppDelegate.swift"

app_controller_path="$generated_app_dir/Shared (App)/ViewController.swift"

node "$root_dir/scripts/safari-controller.mjs" > "$app_controller_path"

# The converter recreates this catalog on every build. Keep the guide
# captures out of the extensions and restrict them to iOS devices.
for source in "$root_dir"/safari-native/Guide/*.png; do
  name="$(basename "$source" .png)"
  imageset="$generated_app_dir/Shared (App)/Assets.xcassets/$name.imageset"
  mkdir -p "$imageset"
  cp "$source" "$imageset/$name.png"
  cat > "$imageset/Contents.json" <<EOF
{
  "images": [{ "idiom": "universal", "platform": "ios", "filename": "$name.png" }],
  "info": { "author": "xcode", "version": 1 }
}
EOF
done

# The app's library icon is the extension's own, so the two always match.
library_icon="$generated_app_dir/Shared (App)/Assets.xcassets/LibraryIcon.imageset"
mkdir -p "$library_icon"
node "$root_dir/scripts/library-icon.mjs" > "$library_icon/LibraryIcon.svg"
cat > "$library_icon/Contents.json" <<EOF
{
  "images": [{ "idiom": "universal", "filename": "LibraryIcon.svg" }],
  "info": { "author": "xcode", "version": 1 },
  "properties": { "preserves-vector-representation": true, "template-rendering-intent": "template" }
}
EOF

echo "Installed Safari native authentication and session bridge"

# Verify the correct handler was copied.
if ! grep -q 'novel-tracker.auth.get' "$handler_path"; then
  echo "ERROR: Generated Safari handler does not contain authentication bridge"
  exit 1
fi
if ! grep -q 'novel-tracker.status.store' "$handler_path"; then
  echo "ERROR: Generated Safari handler does not accept the app's tracking status"
  exit 1
fi

# ---------------------------------------------------------------------------
# Shared Keychain
# ---------------------------------------------------------------------------

# This is an Xcode build-setting token and must remain literal.
# shellcheck disable=SC2016
shared_keychain_group='$(AppIdentifierPrefix)app.noveltracker.shared'

for target in \
  "iOS (App)" \
  "iOS (Extension)" \
  "macOS (App)" \
  "macOS (Extension)"
do
  entitlements_path="$generated_app_dir/$target/NovelTracker.entitlements"

  if /usr/libexec/PlistBuddy \
      -c 'Print :keychain-access-groups' \
      "$entitlements_path" >/dev/null 2>&1
  then
    /usr/libexec/PlistBuddy \
      -c 'Delete :keychain-access-groups' \
      "$entitlements_path"
  fi

  /usr/libexec/PlistBuddy \
    -c 'Add :keychain-access-groups array' \
    "$entitlements_path"

  /usr/libexec/PlistBuddy \
    -c "Add :keychain-access-groups:0 string $shared_keychain_group" \
    "$entitlements_path"

  info_path="$generated_app_dir/$target/Info.plist"

  if /usr/libexec/PlistBuddy \
      -c 'Print :NovelTrackerKeychainAccessGroup' \
      "$info_path" >/dev/null 2>&1
  then
    /usr/libexec/PlistBuddy \
      -c "Set :NovelTrackerKeychainAccessGroup $shared_keychain_group" \
      "$info_path"
  else
    /usr/libexec/PlistBuddy \
      -c "Add :NovelTrackerKeychainAccessGroup string $shared_keychain_group" \
      "$info_path"
  fi
done

echo "Configured shared Keychain access"

# ---------------------------------------------------------------------------
# noveltracker:// links: the iOS OAuth callback, and widget taps
# ---------------------------------------------------------------------------

ios_app_info="$generated_app_dir/iOS (App)/Info.plist"
macos_app_info="$generated_app_dir/macOS (App)/Info.plist"

for app_info in "$ios_app_info" "$macos_app_info"; do
  /usr/libexec/PlistBuddy -c 'Delete :CFBundleURLTypes' "$app_info" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy \
    -c 'Add :CFBundleURLTypes array' \
    -c 'Add :CFBundleURLTypes:0 dict' \
    -c 'Add :CFBundleURLTypes:0:CFBundleURLName string app.noveltracker.oauth' \
    -c 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array' \
    -c 'Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string noveltracker' \
    "$app_info"
done

echo "Configured noveltracker:// links"

# ---------------------------------------------------------------------------
# macOS App Store metadata
# ---------------------------------------------------------------------------

if /usr/libexec/PlistBuddy \
    -c 'Print :LSApplicationCategoryType' \
    "$macos_app_info" >/dev/null 2>&1
then
  /usr/libexec/PlistBuddy \
    -c 'Set :LSApplicationCategoryType public.app-category.productivity' \
    "$macos_app_info"
else
  /usr/libexec/PlistBuddy \
    -c 'Add :LSApplicationCategoryType string public.app-category.productivity' \
    "$macos_app_info"
fi

echo "Configured macOS App Store category"

# ---------------------------------------------------------------------------
# Export compliance
# ---------------------------------------------------------------------------
#
# Every App Store Connect build needs an encryption-usage declaration
# before testers/reviewers can access it — confirmed the hard way: an
# uploaded build sat on "Missing Compliance" until this was answered
# manually in the web UI, which isn't viable for an automated pipeline. The
# app only uses standard HTTPS (`fetch`) for its own network calls, no
# proprietary/non-standard cryptography, so it qualifies for the standard
# U.S. export exemption. Declaring that directly in each app's Info.plist
# (Apple's own documented way to skip the manual question) answers it for
# every future upload instead of just this one.

for app_info in "$ios_app_info" "$macos_app_info"; do
  if /usr/libexec/PlistBuddy \
      -c 'Print :ITSAppUsesNonExemptEncryption' \
      "$app_info" >/dev/null 2>&1
  then
    /usr/libexec/PlistBuddy \
      -c 'Set :ITSAppUsesNonExemptEncryption false' \
      "$app_info"
  else
    /usr/libexec/PlistBuddy \
      -c 'Add :ITSAppUsesNonExemptEncryption bool false' \
      "$app_info"
  fi
done

echo "Declared standard-encryption-only export compliance"

# ---------------------------------------------------------------------------
# Patch generated Xcode project
#
# - attach entitlement files
# - enable outbound networking on macOS extension
# - set the minimum deployment target for the macOS app and extension
# - force automatic signing
# - force Apple Developer team
# ---------------------------------------------------------------------------

# JavaScript template expressions below belong to Node, not this shell.
# shellcheck disable=SC2016
node --input-type=module -e '
  import { readFile, writeFile } from "node:fs/promises";

  const projectPath = process.argv[1];
  const teamID = process.argv[2];
  const marketingVersion = process.argv[3];
  const buildNumber = process.argv[4];
  const macosMinimum = process.argv[5];
  const macosTarget = `MACOSX_DEPLOYMENT_TARGET = ${macosMinimum};`;

  let project = await readFile(projectPath, "utf8");

  // -----------------------------------------------------------------------
  // Entitlements
  // -----------------------------------------------------------------------

  const entitlementByInfo = new Map([
    [
      "iOS (App)/Info.plist",
      "iOS (App)/NovelTracker.entitlements"
    ],
    [
      "iOS (Extension)/Info.plist",
      "iOS (Extension)/NovelTracker.entitlements"
    ],
    [
      "macOS (App)/Info.plist",
      "macOS (App)/NovelTracker.entitlements"
    ],
    [
      "macOS (Extension)/Info.plist",
      "macOS (Extension)/NovelTracker.entitlements"
    ]
  ]);

  for (const [info, entitlement] of entitlementByInfo) {
    const escaped = info.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    );

    const marker = new RegExp(
      `(GENERATE_INFOPLIST_FILE = YES;\\n)(\\s+)(INFOPLIST_FILE = "${escaped}";)`,
      "g"
    );

    let matches = 0;

    project = project.replace(
      marker,
      (_match, generated, indent, plist) => {
        matches += 1;

        return (
          `CODE_SIGN_ENTITLEMENTS = "${entitlement}";\n` +
          `${indent}${generated}` +
          `${indent}${plist}`
        );
      }
    );

    if (matches !== 2) {
      throw new Error(
        `Expected two configurations for ${info}, found ${matches}`
      );
    }
  }

  // -----------------------------------------------------------------------
  // macOS extension outbound networking
  // -----------------------------------------------------------------------

  const networkingMarker =
    /ENABLE_HARDENED_RUNTIME = YES;\n(\s+)ENABLE_USER_SELECTED_FILES = readonly;\n(\s+)CODE_SIGN_ENTITLEMENTS = "macOS \(Extension\)\/NovelTracker\.entitlements";\n(\s+)GENERATE_INFOPLIST_FILE = YES;\n(\s+)INFOPLIST_FILE = "macOS \(Extension\)\/Info\.plist";/g;

  let networkingReplacements = 0;

  project = project.replace(
    networkingMarker,
    (_match, indent1, indent2, indent3, indent4) => {
      networkingReplacements += 1;

      return (
        `ENABLE_HARDENED_RUNTIME = YES;\n` +
        `${indent1}ENABLE_OUTGOING_NETWORK_CONNECTIONS = YES;\n` +
        `${indent1}ENABLE_USER_SELECTED_FILES = readonly;\n` +
        `${indent2}CODE_SIGN_ENTITLEMENTS = "macOS (Extension)/NovelTracker.entitlements";\n` +
        `${indent3}GENERATE_INFOPLIST_FILE = YES;\n` +
        `${indent4}INFOPLIST_FILE = "macOS (Extension)/Info.plist";`
      );
    }
  );

  if (networkingReplacements !== 2) {
    throw new Error(
      `Expected two macOS extension configurations, found ${networkingReplacements}`
    );
  }

  // -----------------------------------------------------------------------
  // macOS deployment target
  // -----------------------------------------------------------------------

  let deploymentTargetReplacements = 0;

  project = project.replace(
    /MACOSX_DEPLOYMENT_TARGET = [^;]+;/g,
    () => {
      deploymentTargetReplacements += 1;
      return macosTarget;
    }
  );

  if (deploymentTargetReplacements === 0) {
    throw new Error(
      "Could not find any macOS deployment targets to update"
    );
  }

  // -----------------------------------------------------------------------
  // App version (from package.json — mirrors build.mjs writing
  // manifest.version = pkg.version for the Chrome/Firefox builds)
  // -----------------------------------------------------------------------
  //
  // `xcrun safari-web-extension-converter` hardcodes MARKETING_VERSION to
  // "1.0"; without this every upload would ship as 1.0 and App Store Connect
  // would reject it as already used.

  let marketingVersionReplacements = 0;

  project = project.replace(
    /MARKETING_VERSION = [^;]+;/g,
    () => {
      marketingVersionReplacements += 1;
      return `MARKETING_VERSION = ${marketingVersion};`;
    }
  );

  if (marketingVersionReplacements === 0) {
    throw new Error(
      "Could not find any MARKETING_VERSION entries to update"
    );
  }

  // -----------------------------------------------------------------------
  // Build number (docs/release.md — Versioning)
  // -----------------------------------------------------------------------
  //
  // MARKETING_VERSION alone is not enough: App Store Connect requires
  // uniqueness on the *pair* (MARKETING_VERSION, CURRENT_PROJECT_VERSION),
  // and TestFlight specifically expects you to upload several builds under
  // one still-unreleased marketing version while iterating on beta
  // feedback — reusing the marketing version across those uploads is the
  // intended workflow, not a bug to work around. `git rev-list --count
  // HEAD` gives a deterministic, always-increasing build number
  // independent of the marketing version, so repeat uploads keep working
  // without a package.json bump each time.

  let buildNumberReplacements = 0;

  project = project.replace(
    /CURRENT_PROJECT_VERSION = [^;]+;/g,
    () => {
      buildNumberReplacements += 1;
      return `CURRENT_PROJECT_VERSION = ${buildNumber};`;
    }
  );

  if (buildNumberReplacements === 0) {
    throw new Error(
      "Could not find any CURRENT_PROJECT_VERSION entries to update"
    );
  }

  console.log(
    `Set ${deploymentTargetReplacements} macOS deployment target entries to macOS ${macosMinimum}`
  );

  // -----------------------------------------------------------------------
  // Automatic signing
  // -----------------------------------------------------------------------

  project = project.replace(
    /^\s*DEVELOPMENT_TEAM = [^;]*;\n/gm,
    ""
  );

  let signingStyleReplacements = 0;

  project = project.replace(
    /^(\s*)CODE_SIGN_STYLE = (?:Automatic|Manual);$/gm,
    (_match, indent) => {
      signingStyleReplacements += 1;

      return (
        `${indent}CODE_SIGN_STYLE = Automatic;\n` +
        `${indent}DEVELOPMENT_TEAM = ${teamID};`
      );
    }
  );

  if (signingStyleReplacements === 0) {
    throw new Error(
      "Could not find CODE_SIGN_STYLE settings in generated Xcode project"
    );
  }

  console.log(
    `Configured automatic signing for Apple team ${teamID} ` +
    `in ${signingStyleReplacements} build configurations`
  );

  // -----------------------------------------------------------------------
  // Final safety checks
  // -----------------------------------------------------------------------

  if (!project.includes(`DEVELOPMENT_TEAM = ${teamID};`)) {
    throw new Error(
      `Apple Developer team ${teamID} was not written to the Xcode project`
    );
  }

  if (!project.includes(macosTarget)) {
    throw new Error(
      `Missing ${macosTarget} in the Xcode project`
    );
  }

  if (!project.includes("CODE_SIGN_STYLE = Automatic;")) {
    throw new Error(
      "Automatic code signing was not written to the Xcode project"
    );
  }

  if (!project.includes(`MARKETING_VERSION = ${marketingVersion};`)) {
    throw new Error(
      `App version ${marketingVersion} was not written to the Xcode project`
    );
  }

  if (!project.includes(`CURRENT_PROJECT_VERSION = ${buildNumber};`)) {
    throw new Error(
      `Build number ${buildNumber} was not written to the Xcode project`
    );
  }

  await writeFile(projectPath, project);
' \
  "$xcode_project" \
  "$apple_team_id" \
  "$marketing_version" \
  "$build_number" \
  "$macos_minimum"

# After the patches above: the widget takes its version, build number and
# signing from the finished extension targets.
mkdir -p "$generated_app_dir/Native"
node "$root_dir/scripts/share-page.mjs" > "$generated_app_dir/Native/share-page.js"
node "$root_dir/scripts/share-page.mjs" --sites > "$generated_app_dir/Native/share-sites.json"
bundle exec ruby "$root_dir/scripts/apple-app-targets.rb" "$generated_app_dir" "$root_dir/safari-native"

echo "Configured Xcode project:"
echo "  Apple team:        $apple_team_id"
echo "  Signing:           Automatic"
echo "  macOS minimum:     $macos_minimum"
echo "  macOS networking:  Enabled"
echo "  App version:       $marketing_version"
echo "  Build number:      $build_number"

# ---------------------------------------------------------------------------
# Show resulting configuration
# ---------------------------------------------------------------------------

echo
echo "Signing/build configuration:"

grep -E \
  'DEVELOPMENT_TEAM|CODE_SIGN_STYLE|MACOSX_DEPLOYMENT_TARGET' \
  "$xcode_project" \
  | sort -u

echo

# ---------------------------------------------------------------------------
# Create release ZIP
# ---------------------------------------------------------------------------

version="$(
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { join } from "node:path";

    const root = process.argv[1];

    process.stdout.write(
      JSON.parse(
        readFileSync(
          join(root, "package.json"),
          "utf8"
        )
      ).version
    );
  ' "$root_dir"
)"

release_dir="$root_dir/release"
archive_path="$release_dir/novel-tracker-safari-xcode-$version.zip"

mkdir -p "$release_dir"
rm -f "$archive_path"

ditto \
  -c \
  -k \
  --norsrc \
  --keepParent \
  "$generated_app_dir" \
  "$archive_path"

echo
echo "Safari Xcode project generated successfully."
echo
echo "Xcode project:"
echo "  $xcode_project_bundle"
echo
echo "Release ZIP:"
echo "  $archive_path"
echo
echo "Configuration:"
echo "  Team:                 $apple_team_id"
echo "  Signing style:        Automatic"
echo "  macOS deployment:     $macos_minimum"
echo "  App Store category:   Productivity"

# ---------------------------------------------------------------------------
# Optionally open Xcode
# ---------------------------------------------------------------------------

if [[ "${OPEN_XCODE:-0}" == "1" ]]; then
  echo
  echo "Opening Xcode..."
  open "$xcode_project_bundle"
else
  echo
  echo "Run this to open the generated project:"
  echo "  open \"$xcode_project_bundle\""
fi
