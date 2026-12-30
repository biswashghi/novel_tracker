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
  let rendering = 0;

  app.post("/kindle/read", route, async (req, reply) => {
    const session = req.kindle;
    const fail = (code, message) => reply.code(code).send(page(
      `<p>${message}</p><a href="/kindle">Back to library</a>`, session));
    if (!session.subject) return fail(401, expired);
    const previous = session.advance;
    const advance = Boolean(req.body.next);
    if (advance && previous?.id !== req.body.next) return fail(409, expired);
    if (session.loading || rendering >= 2) return fail(429, "The reader is busy. Please try again shortly.");

    // Serialize the whole read, including the bookmark lookup. A duplicate
    // advance must never race a slow lookup and replay an already used token.
    session.loading = true;
    rendering++;
    try {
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
      const data = await render(url).catch(() => null);
      if (!hasProse(data?.paragraphs)) return fail(422, unavailable);
      if (session.cancelled || session.expires <= Date.now()) return fail(401, expired);
      const work = chapterWork(url, data.home);
      if (!work || (advance && previous.work !== work)) return fail(422, unavailable);
      const label = String(data.label || (advance ? "" : point.label) || "").trim().slice(0, MAX_BOOKMARK_TEXT);
      const pages = paginate(data.paragraphs);
      if (!label || !pages.length) return fail(422, unavailable);

      // Build the complete document before committing a checkpoint. Only
      // the validated destination and its bookmark context outlive the POST.
      const next = nextChapter(url, work, data.next);
      const navigation = next ? {
        id: randomUUID(), library: row.state.deviceId, book: book.id, record: record.id, url, work, next
      } : null;
      const html = readerPage({
        title: book.title, source: siteForUrl(url).name, book: book.id, filters, label, pages,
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
      rendering--;
      session.loading = false;
    }
  });
  return (session) => {
    session.cancelled = true;
    session.advance = null;
  };
}
