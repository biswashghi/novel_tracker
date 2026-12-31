import { HANDOFF } from "./sync-protocol.js";
import { applyMutationBatch } from "./sync-core.js";
import { API_ROUTES, apiClientHeaders } from "./api-version.js";

import { MAX_MUTATIONS_PER_BATCH as MAX_PUSH_BATCH } from "./sync-policy.js";
import { localEdits, preflight, reconcilePush } from "./sync-reconcile.js";
export { MAX_PUSH_BATCH };

/**
 * Match the server's rejections back to the mutations that were sent.
 *
 * Positional index is preferred over `mutationId`: a mutation rejected
 * *because* its id is missing or malformed cannot be matched by id, and
 * leaving it pending is exactly the permanent wedge this reporting exists to
 * prevent.
 */
function resolveRejections(sent, rejectedMutations) {
  const indices = new Set();
  const reported = [];
  const failures = [];
  for (const entry of rejectedMutations || []) {
    const index = Number.isInteger(entry?.index) && entry.index >= 0 && entry.index < sent.length
      ? entry.index
      : sent.findIndex((item) => item.mutationId && item.mutationId === entry?.mutationId);
    if (index < 0 || indices.has(index)) continue;
    indices.add(index);
    failures.push({ mutation: sent[index], reason: entry.reason || "rejected" });
    reported.push({ mutationId: sent[index].mutationId || "", reason: entry?.reason || "rejected" });
  }
  return { indices, reported, failures };
}

/**
 * Transport-neutral client for the documented /v1/sync API. Authentication is
 * supplied by the host so local-only users never need to construct this class.
 */
export class SyncClient {
  constructor({ baseUrl, getAccessToken, clientIdentity, fetchImpl = globalThis.fetch?.bind(globalThis) }) {
    this.baseUrl = String(baseUrl || "").replace(/\/$/, "");
    this.getAccessToken = getAccessToken;
    this.clientIdentity = clientIdentity;
    this.fetchImpl = fetchImpl;
  }

  async request(path, options = {}) {
    const send = async (token) => {
      if (!token) throw new Error("Sign in is required to synchronize");
      return this.fetchImpl(`${this.baseUrl}${path}`, {
        ...options,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...apiClientHeaders(this.clientIdentity),
          ...(options.headers || {})
        }
      });
    };
    let response = await send(await this.getAccessToken?.());
    // A token revoked or rotated server-side still looks unexpired here.
    const unavailable = response.status === 503 && response.headers?.get?.(HANDOFF.retry) === HANDOFF.legacyRetry;
    if (response.status === 401 || unavailable) {
      response = await send(await this.getAccessToken?.({ forceRefresh: true }));
    }
    if (response.status === 401) throw new Error("Sign in again to keep syncing (401)");
    if (!response.ok) throw new Error(`Sync request failed (${response.status})`);
    return response.json();
  }

  async push(state) {
    const checked = preflight(state);
    let next = checked.state;
    const rejected = checked.rejected;
    const novelIdMappings = [];
    let current = false;
    // Linking a device to a different account re-enqueues the whole library,
    // which can exceed the server's per-request limit; one oversized batch
    // would be refused forever (413), so send in slices the server accepts.
    while (next.pendingMutations.length) {
      const sent = next.pendingMutations.slice(0, MAX_PUSH_BATCH);
      const rest = next.pendingMutations.slice(MAX_PUSH_BATCH);
      const result = await this.request(API_ROUTES.pushMutations, {
        method: "POST",
        body: JSON.stringify({ mutations: sent })
      });
      // A response that doesn't say leaves everything pending; receipts make the resend safe.
      const acknowledged = new Set(result.acknowledgedMutationIds || []);
      // The server explicitly rejects (never silently skips) structurally
      // invalid mutations; dropping them here is what keeps one poison pill
      // from wedging every future sync. Rejections surface via sync meta.
      const rejections = resolveRejections(sent, result.rejectedMutations);
      const survivors = sent.filter((item, index) => !acknowledged.has(item.mutationId) && !rejections.indices.has(index));
      rejected.push(...rejections.reported);
      novelIdMappings.push(...(result.novelIdMappings || []));
      next = reconcilePush(next, result, [...survivors, ...rest], rejections.failures);
      if (rejections.failures.length) {
        const checkedRest = preflight(next);
        rejected.push(...checkedRest.rejected);
        next = checkedRest.state;
      }
      // The cursor names the server's latest change, which only a response
      // carrying the canonical state includes; otherwise a pull must fetch them.
      current = Boolean(result.state);
      next.cursor = (current && result.cursor) || next.cursor || "";
      // Anything neither acknowledged nor rejected stays pending for the next
      // sync rather than being resent in a loop here.
      if (survivors.length) break;
    }
    return { state: next, cursor: next.cursor || "", rejected, novelIdMappings, current: current && !next.pendingMutations.length };
  }

  async pull(state) {
    let next = state;
    let hasMore = false;
    let rebuilding = false;
    let reset = false;
    do {
      const previous = next.cursor || "";
      const result = await this.request(`${API_ROUTES.pullSync}?cursor=${encodeURIComponent(previous)}`);
      if (rebuilding && !result.snapshot) throw new Error("Cloud library changed during sync. Please retry.");
      const replaced = result.libraryId && next.libraryId && next.libraryId !== result.libraryId;
      if (replaced) {
        if (reset || rebuilding) throw new Error("Cloud library changed during sync. Please retry.");
        // A different server library can already contain new reads. Start
        // from its beginning, keeping this device's books for repopulation.
        next = { ...state, cursor: "", libraryId: result.libraryId };
        reset = true;
        hasMore = true;
        continue;
      }
      if (Number(previous) > 0 && result.cursor === "0" && !result.hasMore && !result.mutations?.length && !result.snapshot) {
        reset = true;
        next = { ...state, libraryId: "" };
      }
      if (result.libraryId) next = { ...next, libraryId: result.libraryId };
      // Only a complete, explicit snapshot can supersede local records.
      if (result.snapshot && !rebuilding) {
        if (!reset) next = { ...next, novels: {}, appliedMutations: {} };
        rebuilding = true;
      }
      next = applyMutationBatch(next, result.mutations || [], { preserveOrder: true });
      next.cursor = result.cursor || next.cursor || "";
      hasMore = Boolean(result.hasMore);
      if (hasMore && next.cursor === previous) throw new Error("Sync pull made no progress");
    } while (hasMore);
    if (rebuilding && !reset) {
      const edits = localEdits(state);
      const creates = new Set(edits.filter((item) => item.type === "novel.create").map((item) => item.novelId));
      // A stale edit for a permanently removed row cannot recreate that row.
      next = applyMutationBatch(next, edits.filter((item) => Object.hasOwn(next.novels, item.novelId) || creates.has(item.novelId)),
        { preserveOrder: true });
    }
    return { state: next, cursor: next.cursor, reset };
  }
}
