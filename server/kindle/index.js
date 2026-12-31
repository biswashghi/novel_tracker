import { registerReader } from "./reader.js";
import { kindlePairing, validPhonePost } from "./pairing.js";
import { kindleSessions } from "./session.js";
import { addChapterCounts, loadLibrary, editDraft, saveEdit } from "./library.js";
import { details, page, pairing, shelf, welcome } from "./views.js";

export async function registerKindle(app, { database, sites, renderChapter, ...auth }) {
  const device = auth.identity && kindlePairing(auth.identity, database);
  const sessions = kindleSessions({ database, ...auth, device });
  const route = { config: { kindlePage: true }, logLevel: "silent", bodyLimit: 16384 };
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body))));
  app.decorateRequest("kindle", null);

  app.addHook("onRequest", async (req, reply) => {
    reply.type("text/html; charset=utf-8").headers({
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
    });
    if (req.routeOptions.config.kindlePhone) {
      // Browsers can serialize form origins as "null" under no-referrer.
      // Keep origins on these same-origin forms without sending them to providers.
      if (req.method === "GET" && req.routeOptions.url !== "/kindle/callback") reply.header("referrer-policy", "same-origin");
      if (req.routeOptions.url === "/kindle/connect") {
        const policy = reply.getHeader("content-security-policy");
        reply.header("content-security-policy", policy.replace("form-action 'self'",
          "form-action 'self' https://accounts.google.com https://appleid.apple.com"));
      }
      return;
    }
    if (renderChapter) reply.header("X-Kindle-Reader", "whole-chapter").header("X-Kindle-Engine", "lightpanda");
    req.kindle = await sessions.current(req);
    if (req.kindle) {
      req.kindle.readerEnabled = Boolean(renderChapter);
      const now = Date.now();
      if (!req.kindle.window || now - req.kindle.window >= 60000) {
        req.kindle.window = now;
        req.kindle.requests = 0;
      }
      if (++req.kindle.requests > 120) {
        return reply.code(429).send(page("<p>Please wait a minute and reload.</p>", req.kindle));
      }
    }
    if (req.kindle?.subject && device && req.routeOptions.url !== "/kindle/logout" &&
        !await device.active(req.kindle.subject)) {
      await sessions.end(reply, req.kindle);
      return reply.code(401).send(welcome("Your account is unavailable."));
    }
  });

  app.setErrorHandler((error, req, reply) => {
    app.log.warn({ route: req.routeOptions.url, kind: error.name }, "Kindle page failed");
    return reply.code(503).send(page('<h1>Temporarily unavailable</h1><p><a href="/kindle">Try again</a></p>', req.kindle));
  });

  app.addHook("preHandler", async (req, reply) => {
    if (req.method !== "POST") return;
    if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") {
      return reply.code(415).send(page('<a href="/kindle">Reload library</a>'));
    }
    if (req.headers["sec-fetch-site"] === "cross-site") return reply.code(403).send(welcome());
    if (req.routeOptions.config.kindlePhone) {
      if (!validPhonePost(req)) return reply.code(403).send(page("<p>Restart pairing from your Kindle.</p>"));
      return;
    }
    if (req.routeOptions.url === "/kindle/start") return;
    if (!req.kindle) return reply.code(401).send(welcome("Your session expired. Sign in again."));
    if (req.body?.csrf !== req.kindle.csrf) return reply.code(403).send(page('<a href="/kindle">Reload library</a>'));
  });

  app.addHook("preHandler", async (req, reply) => {
    if (!req.kindle?.remembered || req.headers["sec-fetch-site"] === "cross-site") return;
    if (!["/kindle", "/kindle/read", "/kindle/save"].includes(req.routeOptions.url)) return;
    if (!await sessions.renew(reply, req.kindle)) {
      return reply.code(401).send(welcome("Your session expired. Sign in again."));
    }
  });

  app.post("/kindle/start", route, async (req, reply) => {
    if (!req.kindle && !await sessions.start(reply, req.body?.remember === "1")) {
      return reply.code(429).send(welcome("Sign-in is busy. Please try again in a minute."));
    }
    return reply.redirect("/kindle", 303);
  });

  app.post("/kindle/finish", route, async (req, reply) => {
    if (req.kindle.grant) {
      const result = await sessions.finish(reply, req.kindle);
      if (result === "pending") return pairing(req.kindle, true);
      if (result === "denied") {
        await sessions.end(reply, req.kindle);
        return welcome("Sign-in was declined or the code expired. Start again for a new code.");
      }
    }
    return reply.redirect("/kindle", 303);
  });

  device?.register(app, route);
  if (renderChapter) registerReader(app, route, database, renderChapter);
  app.post("/kindle/logout", route, async (req, reply) => {
    await sessions.end(reply, req.kindle, req.body.all === "1");
    return reply.redirect("/kindle", 303);
  });

  app.get("/kindle/", route, async (_req, reply) => reply.redirect("/kindle"));
  app.get("/kindle", route, async (req, reply) => {
    const session = req.kindle;
    if (!session) return welcome();
    if (session.grant) return pairing(session);
    const { row, model } = await loadLibrary(database, session.subject, req.query);
    if (req.query.book && !model.book) {
      return reply.code(404).send(page('<h1>Book unavailable</h1><a href="/kindle">Back to library</a>', session));
    }
    await addChapterCounts(database, sites, model.book ? [model.book] : model.items);
    return model.book ? details(model, session, row, req.query) : shelf(model, session);
  });

  app.post("/kindle/save", route, async (req, reply) => {
    if (!req.kindle.subject) return reply.code(401).send(pairing(req.kindle));
    const draft = editDraft(req.body);
    if (!draft) return reply.code(400).send(page("<p>Enter a chapter name and a valid http or https address. Go back and try again.</p>", req.kindle));
    if (!await saveEdit(database, req.kindle.subject, req.body, draft)) {
      return reply.code(409).send(page('<p>Could not save this edit. <a href="/kindle">Reload your library</a> and check the latest bookmark.</p>', req.kindle));
    }
    return reply.redirect("/kindle?" + new URLSearchParams({ ...req.query, saved: "1" }), 303);
  });
}
