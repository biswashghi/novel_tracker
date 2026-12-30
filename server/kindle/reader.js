import { randomUUID } from "node:crypto";
import { MAX_BOOKMARK_TEXT } from "../../src/lib/library-fields.js";
import { resumePoint } from "../../src/sites/identity.js";
import { siteForUrl } from "../../src/sites/index.js";
import { chapterUrl, chapterWork, hasProse, nextChapter, paginate } from "./chapter.js";
import { browse, editDraft, saveEdit } from "./library.js";
import { page, readerPage } from "./views.js";

const expired = "This chapter has expired. Open it again from your library.";
const unavailable = "Couldn’t load a public chapter. It may require sign-in or be temporarily unavailable. Your bookmark hasn’t changed.";
const conflict = "Your bookmark changed. Reopen the book to continue from the latest saved chapter.";

export function registerReader(app, route, database, render) {
  // One chapter per signed-in device. Page turns never contact the source.
  const cache = new Map();
  let rendering = 0;
  function forget(session) {
    clearTimeout(cache.get(session)?.timer);
    cache.delete(session);
  }

  app.get("/kindle/read", route, async (req, reply) => {
    const chapter = cache.get(req.kindle);
    const number = Number(req.query.p);
    if (!chapter || chapter.id !== req.query.id || !Number.isInteger(number) || number < 1 || number > chapter.pages.length) {
      return reply.code(404).send(page(`<p>${expired}</p><a href="/kindle">Back to library</a>`, req.kindle));
    }
    chapter.number = number;
    chapter.large = req.query.size === "large";
    return readerPage(chapter, req.kindle, number, chapter.large);
  });

  app.post("/kindle/read", route, async (req, reply) => {
    const session = req.kindle;
    const fail = (code, message) => reply.code(code).send(page(
      `<p>${message}</p><a href="/kindle">Back to library</a>`, session));
    if (!session.subject) return fail(401, expired);
    const previous = cache.get(session);
    const advance = Boolean(req.body.next);
    if (advance && (!previous?.next || previous.id !== req.body.next)) return fail(409, expired);
    const { rows: [row] } = await database.query("SELECT state, sequence FROM sync_states WHERE subject = $1", [session.subject]);
    const { book, filters } = browse(row?.state || { novels: {} },
      { ...req.query, book: advance ? previous.book : req.body.book });
    if (!book) return fail(404, expired);
    const record = book.continueFrom;
    const point = resumePoint(record);
    const saved = chapterUrl(point.url);
    if (advance && (previous.url !== saved || previous.record !== record.id || previous.library !== row.state.deviceId)) return fail(409, conflict);
    const url = advance ? previous.next : saved;
    if (!url) return fail(400, unavailable);

    function show(chapter) {
      const params = new URLSearchParams({ id: chapter.id, p: chapter.number, size: chapter.large ? "large" : "normal" });
      return reply.redirect("/kindle/read?" + params, 303);
    }
    if (!advance && previous?.url === url && previous.book === book.id && previous.library === row.state.deviceId) {
      previous.filters = filters;
      return show(previous);
    }
    if (session.loading || rendering >= 2) return fail(429, "The reader is busy. Please try again shortly.");
    session.loading = true;
    rendering++;
    try {
      const data = await render(url).catch(() => null);
      if (!hasProse(data?.paragraphs)) return fail(422, unavailable);
      if (session.cancelled || session.expires <= Date.now()) return fail(401, expired);
      const work = chapterWork(url, data.home);
      if (!work || (advance && previous.work !== work)) return fail(422, unavailable);
      const label = String(data.label || (advance ? "" : point.label) || "").trim().slice(0, MAX_BOOKMARK_TEXT);
      const pages = paginate(data.paragraphs);
      if (!label || !pages.length) return fail(422, unavailable);
      if (advance) {
        const draft = editDraft({ action: "bookmark", url, label });
        const target = { id: record.id, sequence: String(row.sequence), library: row.state.deviceId };
        if (!draft || !await saveEdit(database, session.subject, target, draft)) return fail(409, conflict);
      }
      forget(session);
      if (cache.size >= 64) forget(cache.keys().next().value);
      const chapter = {
        id: randomUUID(), library: row.state.deviceId, book: book.id, record: record.id, title: book.title, source: siteForUrl(url).name,
        filters: advance ? previous.filters : filters, label, pages, url, work, next: nextChapter(url, work, data.next),
        number: 1, large: req.body.size === "large",
        timer: setTimeout(() => forget(session), 30 * 60 * 1000).unref()
      };
      cache.set(session, chapter);
      return show(chapter);
    } finally {
      rendering--;
      session.loading = false;
    }
  });
  return (session) => {
    session.cancelled = true;
    forget(session);
  };
}
