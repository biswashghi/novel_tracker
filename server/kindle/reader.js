import { randomUUID } from "node:crypto";
import { MAX_BOOKMARK_TEXT } from "../../src/lib/library-fields.js";
import { resumePoint } from "../../src/sites/identity.js";
import { siteForUrl } from "../../src/sites/index.js";
import { chapterUrl, chapterWork, hasProse, nextChapter, paginate } from "./chapter.js";
import { loadLibrary, editDraft, saveEdit } from "./library.js";
import { originalLink, page, readerPage } from "./views.js";

const expired = "This chapter has expired. Open it again from your library.";
const unavailable = "Couldn’t load a public chapter. It may require sign-in or be temporarily unavailable. Your bookmark hasn’t changed.";
const conflict = "Your bookmark changed. Reopen the book to continue from the latest saved chapter.";

export function registerReader(app, route, database, render) {
  let rendering = false;

  app.post("/kindle/read", route, async (req, reply) => {
    const session = req.kindle;
    const fail = (code, message, original = "") => reply.code(code).send(page(
      `<p>${message}</p>${original}<a href="/kindle">Back to library</a>`, session));
    if (!session.subject) return fail(401, expired);
    const previous = session.advance;
    const advance = Boolean(req.body.next);
    if (advance && previous?.id !== req.body.next) return fail(409, expired);
    if (rendering) return fail(429, "The reader is busy. Please try again shortly.");

    // The worker has one slot. Reserve it before the bookmark lookup so a
    // duplicate advance cannot race the first request and replay its token.
    rendering = true;
    try {
      const { row, model: { book, filters } } = await loadLibrary(database, session.subject, {
        ...req.query, book: advance ? previous.book : req.body.book
      });
      if (!book) return fail(404, expired);
      const record = book.continueFrom;
      const point = resumePoint(record);
      const saved = chapterUrl(point.url);
      if (advance && (previous.url !== saved || previous.record !== record.id || previous.library !== row.state.deviceId)) return fail(409, conflict);
      const url = advance ? previous.next : saved;
      if (!url) return fail(400, unavailable);
      const site = siteForUrl(url);
      // Only offer the user's own saved page, never a source-supplied next
      // link that hasn't passed destination checks.
      const cannotLoad = () => fail(422, unavailable, originalLink(point.url));
      const data = await render(url).catch(() => null);
      if (session.cancelled || session.expires <= Date.now()) return fail(401, expired);
      if (!hasProse(data?.paragraphs)) return cannotLoad();
      const work = chapterWork(url, data.home);
      if (!work && !site.kindleReader.standalone) return cannotLoad();
      if (advance && previous.work !== work) return cannotLoad();
      const label = String(data.label || (advance ? "" : point.label) || "").trim().slice(0, MAX_BOOKMARK_TEXT);
      const pages = paginate(data.paragraphs);
      if (!label || !pages.length) return cannotLoad();

      // Build the complete document before committing a checkpoint. Only
      // the validated destination and its bookmark context outlive the POST.
      const next = nextChapter(url, work, data.next);
      const navigation = next ? {
        id: randomUUID(), library: row.state.deviceId, book: book.id, record: record.id, url, work, next
      } : null;
      const html = readerPage({
        title: book.title, source: site.name, book: book.id, filters, label, pages,
        next: navigation?.id, large: req.body.size === "large"
      }, session);
      if (advance) {
        const draft = editDraft({ action: "bookmark", url, label });
        const target = { id: record.id, sequence: String(row.sequence), library: row.state.deviceId };
        if (!draft || !await saveEdit(database, session.subject, target, draft)) return fail(409, conflict);
      }
      session.advance = navigation;
      return html;
    } finally {
      rendering = false;
    }
  });
}
