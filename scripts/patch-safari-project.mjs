import { readFile, writeFile } from "node:fs/promises";

const [projectPath, teamID, marketingVersion, buildNumber, macosMinimum] = process.argv.slice(2);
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
