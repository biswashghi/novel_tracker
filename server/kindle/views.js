import qrcode from "qrcode-generator";
import { readFileSync } from "node:fs";
import { MAX_BOOKMARK_TEXT, MAX_BOOKMARK_URL, STATUS_LABELS } from "../../src/lib/library-fields.js";
import { readingHistory } from "../../src/lib/library-view.js";
import { resumePoint } from "../../src/sites/identity.js";
import { siteForUrl } from "../../src/sites/index.js";
import { readerUrl } from "./chapter.js";
import { SORTS, STATUSES, webUrl } from "./library.js";

const css = readFileSync(new URL("kindle.css", import.meta.url), "utf8");
const escape = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const href = (params, path = "/kindle") => path + "?" + escape(new URLSearchParams(params));
const field = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const select = (name, label, entries, current) =>
  `<select aria-label="${label}" name="${name}">${Object.entries(entries).map(([key, text]) =>
    `<option value="${key}"${key === current ? " selected" : ""}>${text}</option>`).join("")}</select>`;
const button = (path, text, session, style = "") => `<form method="post" action="/kindle/${path}">
  ${session ? field("csrf", session.csrf) : ""}<button class="${style}">${text}</button></form>`;

export function page(body, session, reader = false, extraCss = "") {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Novel Tracker · ${reader ? "Reader" : "Library"}</title><style>${css}${extraCss}</style></head>
<body>${reader ? "" : `<header><a class="brand" href="/kindle"><svg width="25" height="29" viewBox="0 0 25 29" aria-hidden="true">
<path d="M2 1h21v27L12.5 21 2 28z"/><path stroke="white" stroke-width="2" d="M7 8h11M7 13h7"/></svg>Novel Tracker</a>
${session?.subject ? button("logout", "Sign out", session, "plain") : ""}</header>`}
<main>${body}</main></body></html>`;
}

export function welcome(message = "") {
  return page(`<section class="intro"><h1>Your library on Kindle</h1>
    <p>Pick up at your last saved chapter. Sign in on your phone using the same account you use for Novel Tracker.</p>
    ${message ? `<p class="notice">${escape(message)}</p>` : ""}
    <form method="post" action="/kindle/start">
      <label><input type="checkbox" name="remember" value="1"> Remember this Kindle</label>
      <p class="hint">Stay signed in for 30 days after each visit, up to 90 days. Leave unchecked for 8 hours.</p>
      <button class="solid">Sign in with phone</button>
    </form>
    <p class="hint">Bookmark this page in your Kindle browser for next time.</p></section>`);
}

export function pairing(session, pending = false) {
  const { user_code: code, verification_uri: uri } = session.grant;
  const link = new URL(uri);
  link.searchParams.set("user_code", code);
  const qr = qrcode(0, "M");
  qr.addData(link.href);
  qr.make();
  return page(`<section class="intro"><h1>Connect your Kindle</h1>
    <p>Scan with your phone and approve Novel Tracker for Kindle.</p>
    <img class="qr" src="${qr.createDataURL(5)}" alt="Scan to sign in">
    <strong class="code">${escape(code)}</strong>
    <p>Or open <b>${escape(uri)}</b> on your phone and enter the code.</p>
    ${pending ? '<p class="notice">Waiting for approval. Try again in a few seconds.</p>' : ""}
    ${button("finish", "Open my library", session, "solid")}
    ${button("logout", "Cancel", session, "plain")}</section>`);
}

const visit = "Visit site ↗";

function destination(value, session) {
  const url = webUrl(value);
  const browser = Boolean(url) && siteForUrl(url)?.kindleCompatible !== false;
  const reader = Boolean(session?.readerEnabled && readerUrl(url));
  return { url, browser, reader };
}

function siteLink(url, style, text = visit) {
  return `<a class="${style}" rel="noreferrer" href="${escape(url)}">${escape(text)}</a>`;
}

export function originalLink(value) {
  const { url, browser } = destination(value);
  return browser ? siteLink(url, "original") : "";
}

// History and linked sources have no reader token. Preserve their chapter
// or source labels, even when the original cannot be opened on Kindle.
function historyLink(value, text) {
  const { url, browser } = destination(value);
  if (!url) return "Link unavailable";
  return browser ? siteLink(url, "", text) : escape(text);
}

function readingLink(value, style, session, book, filters) {
  const { url, browser, reader } = destination(value, session);
  if (!url) return "Link unavailable";
  if (reader) {
    return `<form method="post" action="${href(filters, "/kindle/read")}">
      ${field("csrf", session.csrf)}${field("book", book)}<button class="${style}">Read</button>
      ${browser ? siteLink(url, "original") : ""}</form>`;
  }
  return browser ? siteLink(url, style) : '<span class="hint unavailable">Unavailable on Kindle</span>';
}

function fresh(work) {
  if (!work.fresh) return "";
  return `<b class="new">${work.fresh.count == null ? "New" : work.fresh.count + " new"}</b>`;
}

function row(work, filters, firstActive, session) {
  const { label, url } = resumePoint(work.continueFrom);
  const resume = work === firstActive && filters.page === 1 && filters.sort === "updated";
  const status = work.status !== "active" && Object.hasOwn(STATUSES, work.status) ? STATUSES[work.status] : "";
  return `<li><a class="book" href="${href({ ...filters, book: work.id })}">
    <span class="kicker">${resume ? "<b>Continue reading</b> · " : ""}${escape(work.continueFrom.sourceSite)}
    ${status ? " · " + status : ""} ${fresh(work)}</span>
    <strong dir="auto">${escape(work.title)}</strong>
    <span class="chapter" dir="auto">${escape(label || "Saved page")}</span></a>
    ${readingLink(url, resume ? "btn solid" : "btn", session, work.id, filters)}</li>`;
}

export function shelf(model, session) {
  const { filters, items, total, count, pages } = model;
  const { q, status, sort, page: number } = filters;
  const filtered = q || status !== "all";
  const firstActive = items.find((work) => {
    if (work.status !== "active") return false;
    const { browser, reader } = destination(resumePoint(work.continueFrom).url, session);
    return browser || reader;
  });
  const nav = (target, text) => target < 1 || target > pages ? "<span></span>" :
    `<a class="btn" href="${href({ ...filters, page: target })}">${text}</a>`;
  return page(`<div class="line"><h1>Library <small>${filtered ? count + " of " : ""}${total}</small></h1>
    <a href="${href(filters)}">Refresh</a></div>
    <form class="search" action="/kindle" method="get">
    <input type="search" aria-label="Search library" placeholder="Title, site or tag" maxlength="100" name="q" value="${escape(q)}">
    ${select("status", "Filter by status", STATUSES, status)}
    ${select("sort", "Sort books", SORTS, sort)}
    <button class="solid">Search</button></form>
    ${filtered ? '<p><a href="/kindle">Clear filters</a></p>' : ""}
    ${items.length ? `<ul>${items.map((work) => row(work, filters, firstActive, session)).join("")}</ul>` :
      `<p class="empty">${total ? "No matching books. Try another title or change the filters." :
        "No synced books yet. Save a chapter and sync with this account in Novel Tracker, then tap Refresh."}</p>`}
    ${pages > 1 ? `<nav>${nav(number - 1, "← Prev")}<span>${number} / ${pages}</span>${nav(number + 1, "Next →")}</nav>` : ""}
    ${items.length ? '<footer>Tap a title for history and edits.</footer>' : ""}
    <footer><form method="post" action="/kindle/logout">
      ${field("csrf", session.csrf)}${field("all", "1")}
      <button class="plain">Sign out here and on all remembered Kindles</button>
    </form></footer>`, session);
}

export function details(model, session, row, query) {
  const { book, filters } = model;
  const current = book.continueFrom;
  const { url, label } = resumePoint(current);
  const history = readingHistory(book, { includeLinked: true });
  const base = { ...filters, book: book.id };
  const offset = Math.max(0, Math.floor(Number(query.offset) || 0));
  const hidden = field("csrf", session.csrf) + field("sequence", row.sequence) + field("library", row.state.deviceId);
  const edit = href(base, "/kindle/save");
  return page(`<p><a href="${href(filters)}">← Library</a></p>
    ${query.saved === "1" ? '<p class="notice">Saved to your library.</p>' : ""}
    <h1 dir="auto">${escape(book.title)}</h1>
    <p>${escape(current.sourceSite)} · ${escape(label || "Saved page")} ${fresh(book)}</p>
    ${readingLink(url, "btn solid", session, book.id, filters)}
    ${book.linked.length ? `<p>Other sources · ${book.group.filter((item) => item !== current)
      .map((item) => historyLink(resumePoint(item).url, item.sourceSite)).join(" · ")}</p>` : ""}
    ${book.notes ? `<p class="notes">${escape(book.notes)}</p>` : ""}
    <h2>Reading status</h2>
    <form method="post" action="${edit}">${hidden}${field("id", book.id)}${field("action", "status")}
    ${select("status", "Reading status", STATUS_LABELS, book.status)}
    <button>Save status</button></form>
    <h2>Update bookmark</h2>
    <p>Reading on the original site won’t update your place automatically. Save the chapter and its link here.</p>
    <form method="post" action="${edit}">${hidden}${field("id", current.id)}${field("action", "bookmark")}
    <label>Chapter<input name="label" required maxlength="${MAX_BOOKMARK_TEXT}" value="${escape(label)}"></label>
    <label>Chapter URL<input type="url" name="url" required maxlength="${MAX_BOOKMARK_URL}" value="${escape(webUrl(url))}"></label>
    <button class="solid">Save bookmark</button></form>
    <h2>Reading history</h2>
    ${history.length ? `<ul>${history.slice(offset, offset + 10).map((event) =>
      `<li><div><span class="kicker">${escape(event.site)} · ${escape(event.readAt.slice(0, 10))}</span>
      ${historyLink(event.url, event.label || "Open chapter")}</div></li>`).join("")}</ul>` : "<p>No chapters recorded yet.</p>"}
    <nav>${offset ? `<a href="${href({ ...base, offset: offset - 10 })}">Newer</a>` : ""}
    ${offset + 10 < history.length ? `<a href="${href({ ...base, offset: offset + 10 })}">Older</a>` : ""}</nav>`, session);
}

export function readerPage(chapter, session) {
  const { title, label, source, book, filters, pages, next, large } = chapter;
  const detailsLink = href({ ...filters, book });
  const end = next
    ? `<form id="advance" action="${href(filters, "/kindle/read")}" method="post">
      ${field("csrf", session.csrf)}${field("next", next)}<button class="solid">Next chapter &amp; save</button></form>`
    : `<a class="btn" href="${detailsLink}">Book details</a>`;

  // Fragment targets sit above the controls so every turn returns to the
  // top, even after scrolling a long page. Only numeric indexes enter CSS.
  const targets = pages.map((_, i) => `<span class="jump" id="p${i + 1}"></span>`).join("");
  const rules = pages.map((_, i) => `#p${i + 1}:target ~ #sheet${i + 1}{display:block}`).join("\n");
  const sheets = pages.map((paragraphs, i) => {
    const last = i + 1 === pages.length;
    return `<section class="sheet" id="sheet${i + 1}">
      <article>${paragraphs.map((text) => `<p dir="auto">${escape(text)}</p>`).join("")}</article>
      ${last && !next ? '<footer>End of chapter · No next link available</footer>' : ""}
      <nav>${i ? `<a class="btn" href="#p${i}">← Prev</a>` : "<span></span>"}
        <span>${i + 1} / ${pages.length}</span>
        ${last ? end : `<a class="btn solid" href="#p${i + 2}">Next →</a>`}</nav>
    </section>`;
  }).join("");
  return page(`<section class="reader">${targets}
    <input type="checkbox" id="larger" name="size" value="large"${next ? ' form="advance"' : ""}${large ? " checked" : ""}>
    <header><a href="${href(filters)}">← Library</a>
      <label class="resize" for="larger"><span>A+ Larger</span><span>A− Smaller</span></label></header>
    <a class="book" href="${detailsLink}"><span class="kicker" dir="auto">${escape(source)} · ${escape(title)}</span>
    <strong dir="auto">${escape(label)}</strong></a>
    ${sheets}
  </section>`, session, true, rules);
}
