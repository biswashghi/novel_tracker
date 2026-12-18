import { brandPreviewSection } from "./brand-preview.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { CHROME_SCREENSHOT_LIMIT, loadReleasePlan, packageVersion } from "./release-plan.mjs";

const root = path.resolve(import.meta.dirname, "..");
const version = packageVersion();
const duo = JSON.parse(
  await readFile(new URL("./duo-order.json", import.meta.url)),
);
const tiles = [
  "small-promo-tile-440x280.png",
  "marquee-promo-tile-1400x560.png",
];
// App Store product page Header and Search Results (iOS/iPadOS 27 and later).
// App Store Connect has no API for these, so they are uploaded by hand; they
// belong to no store's fingerprint and never trigger an automated upload.
const creative = [
  { path: "app-store-header-3840x1646.png", width: 3840, height: 1646 },
  { path: "app-store-search-results-3840x2560.png", width: 3840, height: 2560 },
];
const phones = "library settings history search activity edit dark app";
const browser = "save resume updates appearance dark search edit history";
const wide = "save resume updates search appearance edit dark";
const sets = {
  ios: [1284, 2778, "save resume updates search activity edit dark app"],
  ipad: [2064, 2752, wide + " app"],
  "duo-outer": [1398, 2034, phones],
  "duo-inner": [2853, 2007, phones],
  macos: [2880, 1800, wide + " history"],
  browser: [1280, 800, browser],
};
const files = Object.entries(sets).flatMap(([group, [width, height, shots]]) =>
  shots.split(" ").map((shot, index) => {
    const name = group + "/0" + (index + 1) + "-" + shot + ".jpg";
    const order = group.startsWith("duo-") ? duo.indexOf(name) + 1 : index + 1;
    return { path: name, width, height, order, group, format: "jpeg" };
  }),
);
const chromeShots = files
  .filter(file => file.group === "browser" && file.order <= CHROME_SCREENSHOT_LIMIT)
  .map(file => file.path);
const dashboard = "chrome-" + version + ".zip";
const expected = [
  ...files,
  ...tiles.map((name, i) => ({
    path: name,
    width: i ? 1400 : 440,
    height: i ? 560 : 280,
    format: "png",
    group: "chrome",
  })),
  ...creative.map((asset) => ({ ...asset, format: "png", group: "app-store-creative" })),
  { path: "gallery.html" },
  { path: "Chrome.txt" },
  { path: dashboard },
];
const hash = (data) => createHash("sha256").update(data).digest("hex");

export function fingerprints(entries) {
  const select = (groups, browserLimit = Infinity) =>
    hash(
      JSON.stringify(
        entries
          .filter((e) => groups.includes(e.group) && e.order !== 0 && (e.group !== "browser" || e.order <= browserLimit))
          .map((e) => [e.locale, e.group, e.order, e.sha256]),
      ),
    );
  return {
    mac: select(["macos"]),
    ios: select(["ios", "ipad", "duo-inner", "duo-outer"]),
    firefox: select(["browser"]),
    chrome: select(["browser", "chrome"], CHROME_SCREENSHOT_LIMIT),
  };
}

export async function inspectListing(dir) {
  const entries = [];
  const seen = new Set();
  const paths = await readdir(dir, { recursive: true, withFileTypes: true });
  if (
    paths.some((p) => p.isSymbolicLink()) ||
    paths.filter((p) => p.isFile()).length !== expected.length
  )
    throw Error("Unexpected or missing listing files");
  for (const spec of expected) {
    const data = await readFile(path.join(dir, spec.path));
    const sha256 = hash(data);
    if (!data.length || seen.has(sha256))
      throw Error("Empty or duplicate listing file " + spec.path);
    seen.add(sha256);
    const entry = { ...spec, bytes: data.length, sha256, locale: "en-US" };
    if (spec.format) {
      const image = sharp(data, { failOn: "warning" });
      const { width, height, format, hasAlpha } = await image.metadata();
      if (
        format !== spec.format ||
        hasAlpha ||
        (spec.width && (width !== spec.width || height !== spec.height))
      )
        throw Error("Invalid listing dimensions or format " + spec.path);
      const { channels } = await sharp(
        await image.resize(96).png().toBuffer(),
      ).stats();
      if (channels.every((c) => c.stdev < 2))
        throw Error("Blank listing image " + spec.path);
      Object.assign(entry, { width, height });
    }
    entries.push(entry);
  }
  const archive = path.join(dir, dashboard);
  const contents = [
    "Chrome.txt",
    ...tiles,
    ...chromeShots,
  ];
  const actual = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" })
    .trim()
    .split("\n");
  if (actual.join() !== contents.join())
    throw Error("Unexpected Chrome dashboard archive contents");
  for (const name of contents) {
    if (
      hash(
        execFileSync("unzip", ["-p", archive, name], { maxBuffer: 8000000 }),
      ) !== entries.find((e) => e.path === name).sha256
    )
      throw Error("Chrome archive mismatch " + name);
  }
  return entries;
}

const approved = path.join(root, "store-assets");
const reviewed = [...files.map((f) => f.path), ...tiles, ...creative.map((c) => c.path)];
const lock = path.join(approved, "listing-sha256.json");
function stored(name) {
  return path.join(
    approved,
    (name.includes("/") && !name.startsWith("browser/")) || name.startsWith("app-store-") ? "app-store" : "web",
    name,
  );
}

async function approve() {
  const dir = path.join(root, "build/listing");
  const entries = await inspectListing(dir);
  const hashes = {};
  for (const name of reviewed) {
    const destination = stored(name);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(dir, name), destination);
    hashes[name] = entries.find((e) => e.path === name).sha256;
  }
  await writeFile(lock, JSON.stringify(hashes, null, 2) + "\n");
  console.log(
    "Updated reviewed files in store-assets. Inspect the diff before committing.",
  );
}

async function build(fresh) {
  const dir = path.join(
    process.env.NOVEL_TRACKER_ARTWORK_DIR || path.join(root, "build"),
    "listing",
  );
  const source =
    process.env.NOVEL_TRACKER_CAPTURE_DIR ||
    path.join(root, "store-assets/app-store");
  const brand =
    process.env.NOVEL_TRACKER_ARTWORK_DIR || path.join(root, "build/brand");
  const hashes = fresh ? null : JSON.parse(await readFile(lock, "utf8"));
  if (!fresh) {
    const actual = [];
    for (const folder of ["app-store", "web"]) {
      const base = path.join(approved, folder);
      for (const entry of await readdir(base, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (entry.isDirectory() || entry.name === ".DS_Store") continue;
        const file = path.join(entry.parentPath, entry.name);
        const name = path.relative(base, file);
        if (!entry.isFile() || stored(name) !== file)
          throw Error("Unexpected listing input " + name);
        actual.push(name);
      }
    }
    if (
      JSON.stringify(actual.sort()) !== JSON.stringify([...reviewed].sort()) ||
      JSON.stringify(Object.keys(hashes)) !== JSON.stringify(reviewed)
    )
      throw Error("Missing, extra or reordered reviewed images");
  }
  await rm(dir, { recursive: true, force: true });
  for (const group of Object.keys(sets))
    await mkdir(path.join(dir, group), { recursive: true });
  for (const file of files) {
    const dest = path.join(dir, file.path);
    if (!fresh) await copyFile(stored(file.path), dest);
    else if (file.group === "browser") {
      // Browser stores have their own sizes and ordering.
      const browserDir = path.join(root, "build/desktop-preview/browser");
      await copyFile(path.join(browserDir, path.basename(file.path)), dest);
    } else await copyFile(path.join(source, file.path), dest);
  }
  for (const name of [...tiles, ...creative.map((c) => c.path)])
    await copyFile(
      fresh ? path.join(brand, name) : stored(name),
      path.join(dir, name),
    );
  const plan = loadReleasePlan(version);
  await writeFile(
    path.join(dir, "Chrome.txt"),
    [
      "Novel Tracker " + version,
      "https://chrome.google.com/webstore/devconsole",
      "Check the release summary for screenshot overrides. Upload changed tiles and approved browser images in numeric order.",
      "Record dashboard completion separately after saving.",
      "",
      plan.notes.chrome || "Keep existing listing text.",
    ].join("\n"),
  );
  execFileSync(
    "zip",
    [
      "-Xq",
      dashboard,
      "Chrome.txt",
      ...tiles,
      ...chromeShots,
    ],
    { cwd: dir },
  );
  const groups = {
    "Chrome (1–5) and Firefox (1–8)": ["browser"],
    Mac: ["macos"],
    iPhone: ["ios"],
    iPad: ["ipad"],
    "iPhone Duo": ["duo-outer", "duo-inner"],
  };
  const figure = (name, label) =>
    '<figure><a href="' +
    name +
    '"><img src="' +
    name +
    '"></a><figcaption>' +
    label +
    "</figcaption></figure>";
  await writeFile(
    path.join(dir, "gallery.html"),
    [
      '<!doctype html><meta charset="utf-8"><title>Novel Tracker listing review</title>',
      "<style>body{margin:4vw;background:#fcf7ec;color:#11343c;font:16px system-ui}h1,h2{font-family:Georgia,serif}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:22px}figure{margin:0}img{max-width:100%;max-height:60vh}figcaption{margin:8px 0}</style>",
      "<h1>Novel Tracker " +
        version +
        "</h1>" +
        (await brandPreviewSection()) +
        "<h2>Chrome artwork</h2><section>" +
        tiles.map((n) => figure(n, n)).join("") +
        "</section>",
      "<h2>App Store header and search results</h2><p>Upload by hand: App Store Connect, Product Page Information, Header and Search Results.</p><section>" +
        creative.map((c) => figure(c.path, c.path)).join("") +
        "</section>",
      ...Object.entries(groups).map(
        ([group, folders]) =>
          "<h2>" +
          group +
          "</h2><section>" +
          files
            .filter((f) => folders.includes(f.group) && f.order)
            .sort((a, b) => a.order - b.order)
            .map((f) => figure(f.path, f.order + " · " + f.path))
            .join("") +
          "</section>",
      ),
    ].join("\n"),
  );
  const entries = await inspectListing(dir);
  if (hashes) {
    for (const entry of entries.filter((e) => e.format)) {
      if (hashes[entry.path] !== entry.sha256)
        throw Error(
          "Reviewed file changed: " +
            entry.path +
            ". Review and refresh the listing checksums.",
        );
    }
  }
  console.log("Verified listing files:", entries.length);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--approve")) await approve();
  else await build(process.argv.includes("--fresh"));
}
