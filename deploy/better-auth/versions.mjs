import { API_VERSION_HEADER, AUTH_API_CONTRACTS } from "../../src/lib/api-version.js";
import { HANDOFF } from "../../src/lib/sync-protocol.js";

// Signed calls from the API server, which deploys with this service.
export const internalActions = Object.freeze(["identity", "kindle", "revoke-apple", "retire"]);

/**
 * Maps each POST path to its handler and version. Throws, so the service can't
 * start, when a registered route has no handler or a handler is undeclared.
 */
export function versionedRoutes(handlers, internal) {
  const routes = new Map();
  const add = (number, path, action, handle) => {
    if (typeof handle !== "function") throw Error("Missing sign-in handler POST " + path);
    routes.set(path, { number, action, handle });
  };
  for (const [id, { number, endpoints }] of Object.entries(AUTH_API_CONTRACTS)) {
    const posts = Object.entries(endpoints).filter(([, { method }]) => method === "POST");
    for (const [action, { path }] of posts) add(number, path, action, handlers[id]?.[action]);
    for (const action of Object.keys(handlers[id] ?? {})) {
      if (!posts.some(([name]) => name === action)) throw Error("Unregistered sign-in route " + id + " " + action);
    }
  }
  for (const action of internalActions) {
    add(AUTH_API_CONTRACTS.v1.number, HANDOFF.path + HANDOFF.extension + action, action, internal[action]);
  }
  return routes;
}

export const versionMatches = (route, headers) => headers[API_VERSION_HEADER] === route.number;
