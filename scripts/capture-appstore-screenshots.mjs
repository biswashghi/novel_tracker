#!/usr/bin/env node
// Captures App Store screenshots: iPhone and iPad from the iOS Simulator, and
// Mac from headless Chromium.
//
// Replaces the old path, which upscaled `marquee-promo-tile` and
// `small-promo-tile` into "screenshots" — App Store review rejected exactly
// that under guideline 2.3.3 ("screenshots should highlight the app's core
// concept... marketing materials that do not reflect the UI are not
// appropriate"). Everything here is a real capture of the real UI.
//
// Opening panels frame iPhone, iPad and Mac captures with type and magnified
// details. The rest are full-screen captures. All outputs use native sizes:
//   iPad Pro 13-inch  -> 2064x2752 (13-inch iPad slot)
//   iPhone 14 Plus    -> 1284x2778 (6.5-inch iPhone slot)
//   Mac 1440x900 @2x  -> 2880x1800 (Mac slot)
//
// Output goes to store-assets/app-store/{ios,ipad,macos}/NN-<shot>.jpg, in
// upload order.
//
// Usage:
//   npm run build            # dist/ must exist and be a production build
//   node scripts/capture-appstore-screenshots.mjs [--device=ipad|iphone|mac] [--keep-devices]
//   node scripts/capture-appstore-screenshots.mjs --serve   # preview the harness pages
//   node scripts/capture-appstore-screenshots.mjs --device=iphone --app-only
//
// The container app is captured from a simulator build (set
// NOVEL_TRACKER_APP_PATH); the library and popup are served over loopback and
// captured in Safari, because seeding extension storage and opening Safari's
// extension control are not scriptable. These use the shipping HTML, CSS, and
// JavaScript — only storage, page metadata, and extension messaging are
// stubbed, and URL parameters stand in for the taps that open history or the
// edit form, to make the captures deterministic.
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { renderOpening } from "./app-store-gallery.mjs";
import { duoProfiles } from "./duo-layouts.mjs";

const run = promisify(execFile);
const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distDir = path.join(rootDir, "dist");
const outDir = process.env.NOVEL_TRACKER_CAPTURE_DIR || path.join(rootDir, "store-assets", "app-store");
const sampleTime = Date.UTC(2026, 10, 18, 16);
const PORT = Number(process.env.NOVEL_TRACKER_CAPTURE_PORT || 8899);
const ORIGIN = `http://localhost:${PORT}`;
const BUNDLE_ID = "app.noveltracker.extension";
const keepDevices = process.argv.includes("--keep-devices");
const serveOnly = process.argv.includes("--serve");
const appOnly = process.argv.includes("--app-only");
const deviceKey = process.argv
  .find((argument) => argument.startsWith("--device="))
  ?.split("=")[1];

const DEVICES = [
  {
    key: "ipad",
    name: "NT-appstore-13in",
    deviceType:
      "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB",
    size: "2064x2752",
    folder: "ipad",
  },
  {
    key: "iphone",
    // Created on demand: the 6.5-inch slot wants 1284x2778, which the newer
    // 17-series simulators do not produce.
    name: "NT-appstore-6.5in",
    deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-14-Plus",
    size: "1284x2778",
    folder: "ios",
  },
  {
    key: "mac",
    browser: true,
    viewport: { width: 1440, height: 900 },
    size: "2880x1800",
    folder: "macos",
  },
];
// Opt in so a standard capture still works on older Xcode installations.
const layoutsOnly = deviceKey === "layouts";
const previewDuo = deviceKey === "duo-preview";
const previewDesktop = deviceKey === "desktop-preview";
function selectDevices(key) {
  if (key === "desktop-preview") return DEVICES.filter((device) => device.key === "mac");
  if (key === "layouts") return [...DEVICES.filter(d => d.browser), ...duoProfiles(true)];
  if (key === "duo-preview") return duoProfiles(true);
  if (key === "duo") return duoProfiles();
  const all = [...DEVICES, ...duoProfiles()];
  if (key) return all.filter((device) => device.key === key);
  return process.argv.includes("--include-duo") ? all : DEVICES;
}
const devicesToCapture = selectDevices(deviceKey);
if (!devicesToCapture.length) {
  throw new Error(
    "Unknown device. Choose iphone, ipad, mac, duo, duo-outer, duo-inner, desktop-preview or duo-preview.",
  );
}

// The three standard Apple galleries share an opening. Browser stores share
// those panels at 1280×800. Duo retains its own order. Each path change advances the Safari tab.
const opening = [
  { name: "save", path: "save.html" },
  { name: "resume", path: "capture.html?before" },
  { name: "updates", path: "capture.html" },
];
const wideGallery = [
  ...opening,
  { name: "search", path: "capture.html?q=cultivation" },
  { name: "appearance", path: "capture.html?appearance" },
  { name: "edit", path: "capture.html?edit=n2" },
  { name: "dark", path: "capture.html?dark", dark: true },
];
// Chrome takes the first five. Firefox also shows search, editing and history.
const browserGallery = [
  ...opening,
  { name: "appearance", path: "capture.html?appearance" },
  { name: "dark", path: "capture.html?dark", dark: true, accent: "jade" },
  { name: "search", path: "capture.html?q=cultivation" },
  { name: "edit", path: "capture.html?edit=n2" },
  { name: "history", path: "capture.html?history=n1" },
];
const SHOTS = [
  { name: "library", path: "capture.html" },
  { name: "settings", path: "capture.html?settings", only: ["iphone"] },
  { name: "popup", path: "chapter.html", only: ["ipad", "mac"] },
  { name: "history", path: "capture.html?history=n1" },
  { name: "search", path: "capture.html?q=cultivation" },
  // The stats and heatmap already show in the wide library shots. A phone
  // lists the novels first and the stats below them, so scroll down to those.
  { name: "activity", path: "capture.html?scroll=stats-bar", only: ["iphone"] },
  { name: "continue", path: "chapter.html?continue", only: ["ipad", "mac"] },
  { name: "edit", path: "capture.html?edit=n2" },
  { name: "dark", path: "capture.html?dark", dark: true },
  { name: "app", app: true, only: ["ipad", "iphone"] },
  { name: "popup-dark", path: "chapter.html?dark", dark: true, only: ["mac"] },
];

const day = 86400000;

// A small seeded PRNG so every run produces the same library, streak, and
// heatmap.
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

// Days ago on which chapters were read, oldest first. `recentDays` guarantees
// the most recent run of days (the streak); the rest are sparser.
function readingDays(seed, { spanDays, density, recentDays = 0, perDay = 2 }) {
  const next = random(seed);
  const days = [];
  for (let d = spanDays; d >= 0; d -= 1) {
    const reading = d < recentDays || next() < density;
    if (!reading) continue;
    const count = 1 + Math.floor(next() * perDay);
    for (let i = 0; i < count; i += 1) days.push(d + (count - i) / (count + 2));
  }
  return days;
}

function demoLibrary() {
  const now = sampleTime;
  const at = (d) => new Date(now - d * day).toISOString();
  const novel = ({
    id,
    title,
    site,
    home,
    chapter,
    label,
    status,
    tags,
    rating,
    notes = "",
    days,
  }) => ({
    id,
    title,
    sourceSite: site,
    novelHomeUrl: home,
    lastReadChapterUrl:
      id === "n1" ? `${home}/chapter/${chapter}` : `${home}/chapter-${chapter}`,
    lastReadChapterLabel: label,
    coverImageUrl: `${ORIGIN}/covers/${id}.svg`,
    status,
    tags,
    notes,
    rating,
    createdAt: at(days[0] + 2),
    updatedAt: at(days.at(-1)),
    chapterHistory: days.map((d, i) => {
      const number = chapter - days.length + i + 1;
      return {
        url:
          id === "n1"
            ? `${home}/chapter/${number}`
            : `${home}/chapter-${number}`,
        label: i === days.length - 1 ? label : `Chapter ${number}`,
        readAt: at(d),
      };
    }),
  });

  const library = [
    novel({
      id: "n1",
      title: "The Lantern Archivist",
      site: "www.royalroad.com",
      home: "https://www.royalroad.com/fiction/44001/the-lantern-archivist",
      chapter: 212,
      label: "Chapter 212: Ash and Ledger",
      status: "active",
      tags: ["progression", "slow burn"],
      rating: 5,
      days: readingDays(11, {
        spanDays: 150,
        density: 0.3,
        recentDays: 12,
        perDay: 3,
      }),
    }),
    novel({
      id: "n2",
      title: "Tidewrought",
      site: "www.scribblehub.com",
      home: "https://www.scribblehub.com/series/88120/tidewrought",
      chapter: 97,
      label: "Chapter 97: The Salt Court",
      status: "active",
      tags: ["xianxia", "cultivation"],
      rating: 4,
      notes:
        "Picked back up after the tournament arc. The sect politics finally pay off.",
      days: readingDays(22, { spanDays: 120, density: 0.22, recentDays: 3 }),
    }),
    novel({
      id: "n3",
      title: "Grave of the Second Sun",
      site: "novelbin.com",
      home: "https://novelbin.com/b/grave-of-the-second-sun",
      chapter: 340,
      label: "Chapter 340: Interlude",
      status: "active",
      tags: ["cultivation", "long"],
      rating: 4,
      days: readingDays(33, { spanDays: 320, density: 0.24 }),
    }),
    novel({
      id: "n4",
      title: "A Quiet Apprenticeship",
      site: "creativenovels.com",
      home: "https://creativenovels.com/novel/a-quiet-apprenticeship",
      chapter: 58,
      label: "Chapter 58: Winter Terms",
      status: "paused",
      tags: ["cozy"],
      rating: 3,
      days: readingDays(44, { spanDays: 200, density: 0.08 }).filter(
        (d) => d > 21,
      ),
    }),
    novel({
      id: "n5",
      title: "Ninefold Cartography",
      site: "www.wuxiaworld.com",
      home: "https://www.wuxiaworld.com/novel/ninefold-cartography",
      chapter: 415,
      label: "Chapter 415: The Last Map",
      status: "completed",
      tags: ["finished"],
      rating: 5,
      days: readingDays(55, { spanDays: 340, density: 0.25, perDay: 3 }).filter(
        (d) => d > 30,
      ),
    }),
    novel({
      id: "n6",
      title: "Hollow Signal",
      site: "chikari.moe",
      home: "https://chikari.moe/series/hollow-signal",
      chapter: 24,
      label: "Chapter 24: Carrier Tone",
      status: "active",
      tags: ["sci-fi"],
      rating: 4,
      days: readingDays(66, { spanDays: 60, density: 0.3 }).filter(
        (d) => d > 7,
      ),
    }),
  ];
  // The book on the popup's chapter page leads the library: read an hour ago.
  const lead = library[0];
  lead.chapterHistory.at(-1).readAt = lead.updatedAt = at(1 / 24);
  return library;
}

// Original, abstract covers (no third-party art): a gradient, a motif, and the
// title set in the library's display face.
const COVERS = {
  n1: { from: "#3b2a1e", to: "#b45a2a", motif: "lantern" },
  n2: { from: "#12344a", to: "#3f8aa6", motif: "waves" },
  n3: { from: "#2a1a2e", to: "#c0793a", motif: "sun" },
  n4: { from: "#43533f", to: "#a8b58a", motif: "leaf" },
  n5: { from: "#2b2f45", to: "#8a7bb8", motif: "grid" },
  n6: { from: "#0f1d24", to: "#3e6f6a", motif: "rings" },
};

function coverSvg(id, title) {
  const { from, to, motif } = COVERS[id];
  const motifs = {
    lantern: `<rect x="150" y="120" width="60" height="90" rx="14" fill="none" stroke="#ffd9a8" stroke-width="6"/><circle cx="180" cy="165" r="18" fill="#ffd9a8" opacity=".85"/><line x1="180" y1="90" x2="180" y2="120" stroke="#ffd9a8" stroke-width="6"/>`,
    waves: [0, 1, 2, 3]
      .map(
        (i) =>
          `<path d="M0 ${140 + i * 34} q45 -26 90 0 t90 0 t90 0 t90 0" fill="none" stroke="#d6f1f7" stroke-opacity="${0.8 - i * 0.16}" stroke-width="6"/>`,
      )
      .join(""),
    sun: `<circle cx="180" cy="170" r="62" fill="#f6c27a" opacity=".9"/><circle cx="218" cy="150" r="54" fill="${from}"/>`,
    leaf: `<path d="M180 90 C250 140 240 230 180 260 C120 230 110 140 180 90 Z" fill="#eef3d9" opacity=".85"/><line x1="180" y1="100" x2="180" y2="258" stroke="${from}" stroke-width="5"/>`,
    grid: [0, 1, 2]
      .map((r) =>
        [0, 1, 2]
          .map(
            (c) =>
              `<rect x="${108 + c * 50}" y="${100 + r * 50}" width="40" height="40" rx="6" fill="#e7e1ff" opacity="${(r + c) % 2 ? 0.35 : 0.8}"/>`,
          )
          .join(""),
      )
      .join(""),
    rings: [0, 1, 2, 3]
      .map(
        (i) =>
          `<circle cx="180" cy="175" r="${22 + i * 24}" fill="none" stroke="#bfeee6" stroke-opacity="${0.9 - i * 0.2}" stroke-width="5"/>`,
      )
      .join(""),
  };
  const words = title.split(" ");
  const lines = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (last && `${last} ${word}`.length <= 12)
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  const text = lines
    .map(
      (line, i) =>
        `<text x="180" y="${330 + i * 44}" text-anchor="middle">${line}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="500" viewBox="0 0 360 500">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
  <rect width="360" height="500" fill="url(#g)"/>
  ${motifs[motif]}
  <g fill="#fffaf2" font-family="'Iowan Old Style', Georgia, serif" font-size="38" font-weight="700">${text}</g>
  <rect x="24" y="24" width="312" height="452" fill="none" stroke="#fffaf2" stroke-opacity=".35" stroke-width="2"/>
</svg>`;
}

// The library reads the seed page's localStorage and asks the stubbed
// background worker for the signed-out account state.
function captureHarness(optionsHtml) {
  const stub = `    <meta name="apple-mobile-web-app-capable" content="yes">
    <script>
      window.browser = {
        storage: { local: {
          async get(keys) {
            const requested = [].concat(keys);
            return Object.fromEntries(requested
              .filter(key => location.search !== "?before" || key !== "novel-tracker:new-chapters")
              .map(key => [key, JSON.parse(localStorage.getItem(key) || "null") ?? undefined]));
          },
          async set(items) {
            for (const [key, value] of Object.entries(items)) localStorage.setItem(key, JSON.stringify(value));
          },
          async remove(keys) { for (const key of [].concat(keys)) localStorage.removeItem(key); }
        } },
        runtime: {
          sendMessage: async (message) =>
            message?.type === "novel-tracker:account-status"
              ? { account: { signedIn: false }, sync: {} }
              : { ok: true },
          // What Safari reports, so iOS shows "Sign in with the app" and the
          // Mac shows the provider buttons.
          getPlatformInfo: async () => ({
            os: /iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 0 ? "ios" : "mac"
          })
        }
      };
      addEventListener("load", async () => {
        const params = new URLSearchParams(location.search);
        for (let tries = 0; tries < 50 && !document.querySelector("#library .card"); tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await document.fonts.ready;
        await Promise.race([
          Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))),
          new Promise(resolve => setTimeout(resolve, 1500))
        ]);
        const card = (id) => document.querySelector(\`#library .card[data-id="\${id}"]\`);
        // The top bar and filter bar stick, so land the target just below both.
        const reveal = (element) => {
          const filterBar = document.querySelector(".filter-bar");
          const below = filterBar.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING;
          const stuck = document.querySelector(".topbar").offsetHeight + (below ? filterBar.offsetHeight : 0);
          const top = element.getBoundingClientRect().top + scrollY;
          scrollTo({ top: Math.max(0, top - stuck - 20), behavior: "instant" });
        };
        if (params.has("settings")) location.hash = "settings";
        const q = params.get("q");
        if (q) {
          const search = document.querySelector("#search");
          search.value = q;
          search.dispatchEvent(new Event("input", { bubbles: true }));
          // On a phone the results start below the fold; bring them up.
          if (innerWidth < 700) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            reveal(document.querySelector("#library"));
          }
        }
        const history = params.get("history");
        if (history) {
          const details = card(history)?.querySelector("details.history");
          if (details) {
            card(history).querySelector('.card-toggle[aria-expanded="false"]')?.click();
            details.open = true;
            reveal(card(history));
          }
        }
        const edit = params.get("edit");
        if (edit && card(edit)) {
          // The edit action builds the form lazily. Dismiss the keyboard
          // before positioning the card for the screenshot.
          card(edit).querySelector('.card-toggle[aria-expanded="false"]')?.click();
          card(edit).querySelector('[data-action="edit"]').click();
          document.activeElement?.blur();
          reveal(card(edit));
        }
        if (params.has("appearance")) {
          document.getElementById("appearance-open").click();
          document.querySelector('[data-accent-choice="indigo"]').click();
        }
        const scroll = params.get("scroll");
        if (scroll) {
          const target = document.getElementById(scroll);
          if (target) reveal(target);
        }
        document.documentElement.dataset.captureReady = "true";
      });
    </script>
`;
  return optionsHtml.replace("</head>", stub + FOLLOW + "</head>");
}

// The simulator opens one Safari tab and each page follows the script from
// there: openurl would open a new tab per shot, and Safari's tab bar and
// lazily-loaded background tabs would then leak into the captures.
const FOLLOW = `    <script>
      setInterval(async () => {
        try {
          const ready = (document.documentElement.dataset.captureReady && document.querySelector("#library .card")) ||
            document.querySelector("iframe")?.contentDocument?.querySelector("#save-button:not([disabled])");
          const current = location.pathname.slice(1) + location.search;
          const query = ready && !document.hidden ? "?ready=" + encodeURIComponent(current) : "";
          const next = await (await fetch("/__shot" + query, { cache: "no-store" })).text();
          if (next && next !== location.pathname.slice(1) + location.search) location.replace("/" + next);
        } catch {}
      }, 400);
    </script>
`;

function seedPage(novels) {
  return `<!doctype html><meta charset="utf-8"><title>Seeding</title><script>
localStorage.setItem("novel-tracker:novels", ${JSON.stringify(JSON.stringify(novels))});
localStorage.removeItem("novel-tracker:sync-state");
localStorage.removeItem("novel-tracker:library");
const home = "https://www.royalroad.com/fiction/44001/the-lantern-archivist";
localStorage.setItem("novel-tracker:new-chapters", JSON.stringify({
  novels: {n1: {latest: {url: home+"/chapter/215", label: "Chapter 215: Dawn"}, keys: ["212","213","214","215"]}}
}));
const today = new Date();
const key = [today.getFullYear(), String(today.getMonth()+1).padStart(2,"0"), String(today.getDate()).padStart(2,"0")].join("-");
localStorage.setItem("novel-tracker:reading-time", JSON.stringify({
  days: {[key]: 8040},
  novels: {n1: {seconds: 8040, chapters: [210,211,212].map(n => ({url: home+"/chapter/"+n, seconds: 480}))}}
}));
location.replace("capture.html");
</script>`;
}

function popupHarness(popupHtml, novels, firstSave = false) {
  const metadata = {
    title: "The Lantern Archivist",
    sourceSite: "www.royalroad.com",
    novelHomeUrl:
      "https://www.royalroad.com/fiction/44001/the-lantern-archivist",
    lastReadChapterUrl:
      "https://www.royalroad.com/fiction/44001/the-lantern-archivist/chapter-213",
    lastReadChapterLabel: "Chapter 213: A Door of Embers",
    coverImageUrl: `${ORIGIN}/covers/n1.svg`,
    status: "active",
  };
  if (firstSave) {
    metadata.lastReadChapterUrl = metadata.novelHomeUrl + "/chapter/212";
    metadata.lastReadChapterLabel = "Chapter 212: Ash and Ledger";
  }
  // The popup migrates the seed to an index and individual book records,
  // then reads them back. Keep first-save and returning-reader shots isolated.
  const stub = `    <script>
      const books = new Map([["novel-tracker:novels", ${JSON.stringify(novels)}]]);
      window.browser = {
        tabs: { query: async () => [{ id: 1, url: ${JSON.stringify(metadata.lastReadChapterUrl)} }] },
        scripting: {
          executeScript: async (request) => request.func
            ? [{ result: ${JSON.stringify(metadata)} }]
            : []
        },
        storage: {
          local: {
            async get(keys) {
              return Object.fromEntries([].concat(keys).map(key => [key, structuredClone(books.get(key))]));
            },
            async set(items) {
              for (const [key, value] of Object.entries(items)) books.set(key, structuredClone(value));
            },
            async remove(keys) { for (const key of [].concat(keys)) books.delete(key); }
          }
        },
        runtime: {
          sendMessage: async () => ({ ok: true }),
          openOptionsPage: async () => undefined
        }
      };
      if (new URLSearchParams(location.search).has("continue")) {
        addEventListener("load", () => setTimeout(() => {
          const recent = document.querySelector("#continue-reading");
          if (recent) recent.open = true;
        }, 600));
      }
    </script>
`;
  return popupHtml.replace("</head>", stub + "</head>");
}

function chapterPage(firstSave = false) {
  const chapter = firstSave ? "Chapter 212" : "Chapter 213";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>The Lantern Archivist — ${chapter}</title>
${FOLLOW}
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; }
    body {
      background: #f7f2ea;
      color: #2b2926;
      font-family: "Iowan Old Style", Georgia, "Times New Roman", serif;
    }
    article {
      width: min(760px, calc(100% - 52px));
      margin: 0 auto;
      padding: 64px 0 180px;
    }
    .eyebrow {
      color: #a55731;
      font: 800 12px/1.4 -apple-system, BlinkMacSystemFont, sans-serif;
      letter-spacing: .16em;
      text-transform: uppercase;
    }
    h1 { margin: 12px 0 6px; font-size: clamp(34px, 5vw, 58px); line-height: 1; }
    h2 { margin: 0 0 38px; color: #7a6c61; font-size: 20px; font-weight: 400; }
    p { font-size: 19px; line-height: 1.85; }
    .scrim {
      position: fixed;
      inset: 0;
      background: rgba(32, 27, 23, .28);
      backdrop-filter: blur(1px);
    }
    /* iPad and Mac: a popover hanging from the toolbar button, top right. */
    .extension-popup {
      position: fixed;
      z-index: 2;
      top: 22px;
      right: 26px;
      width: 394px;
      overflow: hidden;
      border-radius: 18px;
      background: #f6f3ee;
      box-shadow: 0 26px 80px rgba(29, 21, 15, .35);
    }
    .extension-popup iframe { display: block; width: 100%; height: 600px; border: 0; }
    .grabber { display: none; }
    @media (prefers-color-scheme: dark) {
      body { background: #1b1916; color: #e6ded3; }
      h2 { color: #a39686; }
      .eyebrow { color: #e0925f; }
      .scrim { background: rgba(0, 0, 0, .4); }
      .extension-popup { background: #121417; box-shadow: 0 26px 80px rgba(0, 0, 0, .6); }
      .grabber { background: rgba(255, 255, 255, .28); }
    }
    /* iPhone: Safari presents the popup as a sheet rising from the bottom
       toolbar. The padding keeps its content clear of the floating toolbar. */
    @media (max-width: 600px) {
      article { width: calc(100% - 36px); padding-top: 42px; }
      .extension-popup {
        top: auto;
        right: 0;
        bottom: 0;
        left: 0;
        width: auto;
        padding-bottom: 92px;
        border-radius: 26px 26px 0 0;
        box-shadow: 0 -12px 50px rgba(29, 21, 15, .28);
      }
      .grabber {
        display: block;
        width: 38px;
        height: 5px;
        margin: 7px auto 3px;
        border-radius: 3px;
        background: rgba(0, 0, 0, .2);
      }
    }
  </style>
</head>
<body>
  <article>
    <div class="eyebrow">The Lantern Archivist</div>
    <h1>${chapter}</h1>
    <h2>${firstSave ? "Ash and Ledger" : "A Door of Embers"}</h2>
    <p>The archive door had never opened for fire. Mira rested her palm against the warm brass seal and listened as the shelves whispered her name.</p>
    <p>Beyond the threshold, a single lantern burned without oil, throwing long copper shadows across a ledger that had been waiting for her.</p>
    <p>She counted the entries twice. Every page she had ever read was there, in her own hand, down to the one she had abandoned on the night the tide came in.</p>
  </article>
  <div class="scrim" aria-hidden="true"></div>
  <div class="extension-popup">
    <div class="grabber" aria-hidden="true"></div>
    <iframe title="Novel Tracker extension popup"></iframe>
  </div>
  <script>
    // Safari sizes an extension popover or sheet to its content; do the same here.
    const frame = document.querySelector(".extension-popup iframe");
    frame.src = "${firstSave ? "save-frame" : "popup-frame"}.html" + location.search;
    frame.addEventListener("load", () => {
      const fit = () => {
        const height = frame.contentDocument.body.scrollHeight;
        frame.style.height = Math.min(height, innerHeight - 140) + "px";
      };
      new ResizeObserver(fit).observe(frame.contentDocument.body);
      fit();
    });
  </script>
</body>
</html>`;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

async function startServer(extra, state) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, ORIGIN);
    const name = url.pathname.replace(/^\//, "") || "index.html";
    if (name === "__shot") {
      if (url.searchParams.get("ready") === state.current) state.ready = true;
      response.writeHead(200, {
        "content-type": "text/plain",
        "cache-control": "no-store",
      });
      return response.end(state.current);
    }
    if (extra[name]) {
      if (name.endsWith(".html") && !layoutsOnly) console.log("Serving " + name);
      response.setHeader("content-type", MIME[path.extname(name)] || MIME[".html"]);
      if (name.endsWith(".html")) {
        response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:");
        const clock = `<script>const RealDate = Date; window.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [${sampleTime}])); }
          static now() { return ${sampleTime}; }
        };</script>`;
        return response.end(extra[name].replace(/<!doctype html>/i, match => match + clock));
      }
      return response.end(extra[name]);
    }
    const file = path.join(distDir, name);
    if (!file.startsWith(distDir) || !existsSync(file)) {
      response.writeHead(404);
      return response.end("not found");
    }
    response.writeHead(200, {
      "content-type": MIME[path.extname(file)] || "application/octet-stream",
    });
    response.end(await readFile(file));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, "127.0.0.1", resolve);
  });
  return server;
}

// Safari may wait for our HTTP server before openurl returns. Keep Node's
// event loop free to serve that request while simulator commands are running.
async function simctl(args) {
  const { stdout } = await run("xcrun", ["simctl", ...args], {
    encoding: "utf8",
    timeout: args[0] === "bootstatus" ? 480_000 : 180_000,
  });
  return stdout;
}

// Always start from a freshly created device: a leftover one keeps Safari tabs,
// seeded storage from an older library, and possibly an unfinished
// ASWebAuthenticationSession whose prompt would sit above Safari in every shot.
async function ensureDevice(device) {
  // Use this run's UUID for every command, including cleanup. Never delete
  // a developer's existing simulator with the same display name.
  const name = device.name + "-" + process.pid;
  device.name = (await simctl(["create", name, device.deviceType])).trim();
  console.log(
    `Booting ${name} (${device.name}) and waiting for it to be ready...`,
  );
  await simctl(["boot", device.name]);
  await simctl(["bootstatus", device.name, "-b"]);
  if (device.side) await waitForDisplay(device);
  // A fresh iPhone's Safari shows a "View Bookmarks, Share Menu, and Open
  // Tabs" tip over the toolbar until it is tapped away. TipKit honours this
  // default, the same switch as its -com.apple.TipKit.HideAllTips argument.
  await simctl([
    "spawn",
    device.name,
    "defaults",
    "write",
    "-g",
    "com.apple.TipKit.HideAllTips",
    "-bool",
    "YES",
  ]);
  // Apple's own screenshots show 9:41 with full signal and battery.
  await simctl([
    "status_bar",
    device.name,
    "override",
    "--time",
    // simctl requires fractional seconds to recognize an ISO date.
    new Date(2026, 10, 18, 9, 41).toISOString(),
    "--dataNetwork",
    "wifi",
    "--wifiMode",
    "active",
    "--wifiBars",
    "3",
    "--cellularMode",
    "active",
    "--cellularBars",
    "4",
    "--batteryState",
    "charged",
    "--batteryLevel",
    "100",
  ]);
  await simctl(["ui", device.name, "appearance", "light"]);
}

function shotFile(device, index, shot) {
  return path.join(
    previewDuo || previewDesktop ? path.join(rootDir, "build", deviceKey) : outDir,
    previewDesktop ? "browser" : device.folder,
    `${String(index).padStart(2, "0")}-${shot.name}.jpg`,
  );
}

async function deleteDevice(device) {
  if ((await simctl(["list", "devices", "booted"])).includes(device.name)) {
    await simctl(["shutdown", device.name]);
  }
  await simctl(["delete", device.name]);
}

async function assertSize(device, file) {
  const meta = await sharp(file).metadata();
  if (
    device.side &&
    (await sharp(file).stats()).channels
      .slice(0, 3)
      .every((channel) => channel.stdev < 2)
  ) {
    throw Error(
      device.key +
        " returned a blank image. Check the active display in DeviceHub.",
    );
  }
  if (`${meta.width}x${meta.height}` !== device.size) {
    throw new Error(
      `${device.key} produced ${meta.width}x${meta.height}, expected ${device.size}. App Store slots require exact dimensions.`,
    );
  }
}

// simctl can select a display, but an inactive screen may return a black PNG.
// Wait for an actual frame, never stretch or crop a different screen to fit.
async function waitForDisplay(device) {
  const helper = process.env.NOVEL_TRACKER_DUO_HINGE;
  if (helper) {
    await run(helper, ["-d", device.name, device.pose], { timeout: 30000 });
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  const probe = path.join(rootDir, "build", device.name + "-display.png");
  await mkdir(path.dirname(probe), { recursive: true });
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        await simctl([
          "io",
          device.name,
          "screenshot",
          "--display=" + device.screen,
          probe,
        ]);
        await assertSize(device, probe);
        return;
      } catch (error) {
        if (attempt === 59) throw error;
        if (attempt === 0)
          console.log(
            `In DeviceHub set ${device.name} to ${device.pose} (${device.size}). Waiting for the active display...`,
          );
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  } finally {
    await rm(probe, { force: true });
  }
}

async function captureSimulator(device, shots, appPath, state) {
  await ensureDevice(device);
  let index = 0;
  let tabOpen = false;
  const frames = [];
  const targets = [];

  for (const shot of shots) {
    index += 1;
    if (appOnly && !shot.app) continue;
    const target = shotFile(device, index, shot);
    const raw = path.join(rootDir, "build", device.name + "-shot.png");
    console.log(`Capturing ${device.key}: ${shot.name}...`);
    await simctl([
      "ui",
      device.name,
      "appearance",
      shot.dark ? "dark" : "light",
    ]);
    if (shot.app) {
      await simctl(["install", device.name, appPath]);
      // Launched over Safari, the status bar would show a "◀ Safari" back link.
      await simctl(["terminate", device.name, "com.apple.mobilesafari"]).catch(
        () => {},
      );
      await simctl(["launch", device.name, BUNDLE_ID]);
    } else {
      state.ready = false;
      state.current = shot.path;
      if (!tabOpen) {
        // The seed page stores the library, then hands off to the shot.
        try {
          await simctl(["openurl", device.name, `${ORIGIN}/seed.html`]);
        } catch (error) {
          if (!/timed out/i.test(error.message)) throw error;
          await simctl(["openurl", device.name, `${ORIGIN}/seed.html`]);
        }
        tabOpen = true;
      }
    }
    // A fresh Safari profile may still be showing Start Page after openurl
    // returns. Wait for the foreground page to report the requested UI.
    if (!shot.app) {
      for (let tick = 0; !state.ready && tick < 240; tick++) {
        if (tick === 90 && index === 1) {
          console.log("Still waiting for Safari. Reopening the seed page.");
          await simctl(["openurl", device.name, `${ORIGIN}/seed.html`]);
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!state.ready) {
        const diagnostic = path.join(rootDir, "build", "failed-" + device.folder + ".png");
        await simctl(["io", device.name, "screenshot",
          ...(device.side ? ["--display=" + device.screen] : []), diagnostic])
          .catch(error => console.warn("Cannot save simulator frame:", error.message));
        throw Error("Safari did not render " + shot.path);
      }
    }
    // On a fresh boot, allow first-run system banners to disappear even
    // when skipping the Safari captures and launching directly into the app.
    const firstDelay = !device.side ? 55000 : 20000;
    const delay = shot.app ? 6000 : index === 1 ? firstDelay : 3000;
    await new Promise((resolve) => setTimeout(resolve, appOnly ? 22000 : delay));

    await simctl([
      "io",
      device.name,
      "screenshot",
      ...(device.side ? ["--display=" + device.screen] : []),
      raw,
    ]);
    await assertSize(device, raw);
    if (opening.includes(shot)) {
      frames.push(await readFile(raw));
      targets.push(target);
      if (frames.length === opening.length) {
        await renderOpening(device.key, frames, targets);
        for (const file of targets) await assertSize(device, file);
      }
    } else {
      await sharp(raw)
        .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
        .toFile(target);
    }
    await rm(raw, { force: true });
    console.log(
      `${path.relative(rootDir, target)}  ${device.size}  (${shot.name})`,
    );
  }
}

// The Mac app is a Safari extension, so its screenshots are the same pages at
// a desktop window size. Headless Chromium renders them from the shipping
// files with the same system fonts Safari uses.
async function captureBrowser(device, shots, state) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const frames = [];
    const targets = [];
    let index = 0;
    for (const shot of shots) {
      index += 1;
      const target = shotFile(device, index, shot);
      console.log(`${layoutsOnly ? "Checking" : "Capturing"} ${device.folder}: ${shot.name}...`);
      const context = await browser.newContext({
        reducedMotion: "reduce",
        locale: "en-US",
        timezoneId: "UTC",
        viewport: device.viewport,
        deviceScaleFactor: layoutsOnly ? 1 : device.side ? 3 : 2,
        isMobile: Boolean(device.side),
        hasTouch: Boolean(device.side),
        colorScheme: shot.dark ? "dark" : "light",
      });
      const page = await context.newPage();
      if (shot.accent) {
        await page.addInitScript(accent => {
          localStorage.setItem("novel-tracker:appearance", JSON.stringify({ accent }));
        }, shot.accent);
      }
      // Every context starts with empty storage, so seed it first.
      state.current = shot.path;
      await page.goto(`${ORIGIN}/seed.html`);
      await page.waitForURL(`${ORIGIN}/${shot.path}`);
      if (shot.path.startsWith("chapter.html") || shot.path === "save.html") {
        const popup = page.frameLocator("iframe");
        await popup.locator("#save-button:not([disabled])").waitFor();
        const existing = await popup.locator("body.existing-novel").isVisible();
        const firstSave = shot.path === "save.html";
        if (existing === firstSave) {
          throw Error(`Unexpected saved-book state in ${shot.path}`);
        }
      } else {
        await page.waitForSelector("html[data-capture-ready]");
        if (shot.name === "edit") await page.locator('#library .editing input[name="title"]').waitFor();
      }
      // The follow script polls, so the network never idles; wait for covers
      // (lazy ones in a closed list never load, so they are skipped).
      for (const frame of page.frames()) {
        await frame.evaluate(() => document.fonts.ready.then(() => true));
        await frame.waitForFunction(() =>
          [...document.images].every(
            (image) => image.complete || image.loading === "lazy",
          ),
        );
      }
      if (!layoutsOnly) await page.waitForTimeout(800);
      if (device.side) {
        const content = page.locator(shot.name === "settings" ? "#settings-page" : "#library .card").first();
        await content.waitFor();
        if (shot.name === "library" || shot.name === "settings") {
          if ((await content.boundingBox()).y >= device.viewport.height) {
            throw Error(`${device.folder} ${shot.name} shows nothing on first load`);
          }
          // Safari can reserve a rail on either display. Exercise the
          // reduced viewport as well as the full-size browser preview.
          for (const width of [
            device.viewport.width - 84,
            device.viewport.width,
          ]) {
            await page.setViewportSize({ ...device.viewport, width });
            const overlap = await page.evaluate(() => {
              const logo = document
                .querySelector(".brand-mark")
                .getBoundingClientRect();
              const signIn = document
                .querySelector("#sign-in-app")
                .getBoundingClientRect();
              return (
                signIn.left < logo.right ||
                document.documentElement.scrollWidth > innerWidth + 1
              );
            });
            if (overlap)
              throw Error(
                device.folder + " header overlaps at " + width + "px",
              );
          }
          if (!layoutsOnly) await page.waitForTimeout(400);
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        );
        if (overflow > 1)
          throw new Error(
            `${device.folder} ${shot.name} overflows by ${overflow}px`,
          );
      }
      if (layoutsOnly) {
        if (!device.side && await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
          throw Error("Desktop overflow on " + shot.name);
        await context.close();
        continue;
      }
      const png = await page.screenshot({ type: "png", animations: "disabled", caret: "hide" });
      await context.close();
      const image = sharp(png);
      const meta = await image.metadata();
      if (`${meta.width}x${meta.height}` !== device.size) {
        throw new Error(
          `${device.key} produced ${meta.width}x${meta.height}, expected ${device.size}.`,
        );
      }
      if (opening.includes(shot)) {
        frames.push(png);
        targets.push(target);
        if (frames.length === opening.length) {
          await renderOpening(device.key, frames, targets, previewDesktop ? 1280 : undefined);
          for (const file of targets) await assertSize(previewDesktop ? { ...device, size: "1280x800" } : device, file);
        }
        continue;
      }
      if (previewDesktop) image.resize(1280, 800);
      await image.jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toFile(target);
      console.log(
        `${path.relative(rootDir, target)}  ${previewDesktop ? "1280x800" : device.size}  (${shot.name})`,
      );
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  if (!existsSync(path.join(distDir, "options.html"))) {
    throw new Error(
      "dist/ is missing. Run `npm run build` first (a production build, not --env=local).",
    );
  }

  await mkdir(path.join(rootDir, "build"), { recursive: true });
  const appPath = process.env.NOVEL_TRACKER_APP_PATH;
  if (appPath && !existsSync(appPath))
    throw new Error(`NOVEL_TRACKER_APP_PATH does not exist: ${appPath}`);

  if (
    !serveOnly && devicesToCapture.some((device) => !device.browser) &&
    !appPath
  ) {
    throw Error(
      "Set NOVEL_TRACKER_APP_PATH to the simulator app for native captures.",
    );
  }
  const novels = demoLibrary();
  const optionsHtml = await readFile(
    path.join(distDir, "options.html"),
    "utf8",
  );
  const popupHtml = await readFile(path.join(distDir, "popup.html"), "utf8");
  const covers = Object.fromEntries(
    novels.map((novel) => [
      `covers/${novel.id}.svg`,
      coverSvg(novel.id, novel.title),
    ]),
  );
  const state = { current: "capture.html" };
  const server = await startServer(
    {
      "capture.html": captureHarness(optionsHtml),
      "seed.html": seedPage(novels),
      "chapter.html": chapterPage(),
      "save.html": chapterPage(true),
      "save-frame.html": popupHarness(popupHtml, [], true),
      "popup-frame.html": popupHarness(popupHtml, novels),
      ...covers,
    },
    state,
  );

  if (serveOnly) {
    console.log(
      `Serving the capture harness at ${ORIGIN}/seed.html (Ctrl-C to stop)`,
    );
    return;
  }

  try {
    for (const device of devicesToCapture) {
      if (appOnly && device.browser) continue;
      if (!layoutsOnly) await mkdir(path.dirname(shotFile(device, 1, SHOTS[0])), {
        recursive: true,
      });
      let shots = SHOTS.filter(
        (shot) =>
          (!layoutsOnly || ["library", "settings", "popup", "edit"].includes(shot.name)) &&
          !(device.browser && shot.app) &&
          (!shot.only ||
            shot.only.includes(device.side ? "iphone" : device.key)),
      );
      if (device.key === "iphone") shots.splice(0, opening.length, ...opening);
      if (device.key === "ipad") shots = [...wideGallery, { name: "app", app: true }];
      if (device.key === "mac" && layoutsOnly) shots.unshift(opening[0]);
      if (device.key === "mac" && !layoutsOnly && !previewDesktop)
        shots = [...wideGallery, { name: "history", path: "capture.html?history=n1" }];
      if (previewDesktop) shots = browserGallery;
      if (device.browser) await captureBrowser(device, shots, state);
      else {
        const originalName = device.name;
        try {
          await captureSimulator(device, shots, appPath, state);
        } finally {
          if (!keepDevices && device.name !== originalName)
            await deleteDevice(device);
        }
      }
    }
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
