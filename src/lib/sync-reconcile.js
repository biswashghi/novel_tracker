import { applyMutationBatch, observeClock, pickKnownFields, setById } from "./sync-core.js";
import { mutationPayloadProblem } from "./sync-policy.js";

export function remapMutation(item, mappings) {
  const novelId = mappings.get(item.novelId) || item.novelId;
  const target = mappings.get(item.payload?.aliasOf);
  const payload = target ? { ...item.payload, aliasOf: target } : item.payload;
  return { ...item, novelId, payload };
}

// Deleted books keep their local changes for Undo, but there is no card
// the reader could edit. Older servers may also reject a redundant restore.
export function syncReadiness(state) {
  const pending = state.pendingMutations.length > 0;
  const rejected = activeRejections(state);
  return { pending, rejected, ready: !pending && !rejected.length };
}

export function activeRejections(state) {
  return (state.rejectedChanges || []).filter(({ mutation, reason }) =>
    state.novels[mutation.novelId]?.lifecycle === "active" &&
    !(reason === "stale-generation" && ["novel.delete", "novel.restore"].includes(mutation.type)));
}

// Keep data, never instructions or credentials, when a retry queue is
// replaced. The same projection handles older JSON backups on import.
export function recoveryCopies(previous = [], changes = []) {
  const copies = new Map();
  for (const entry of [...previous, ...changes]) {
    const { novelId, type, payload, clock } = entry?.mutation || entry || {};
    if (typeof novelId !== "string" || !payload || !["novel.create", "novel.patch", "checkpoint.record"].includes(type)) continue;
    const fields = pickKnownFields(payload);
    delete fields.readingPosition;
    if (payload.event?.url) {
      const { id, url, label, source, readAt } = payload.event;
      const time = clock?.wallMs ?? readAt?.wallMs ?? readAt;
      const date = new Date(typeof time === "number" || typeof time === "string" ? time : NaN);
      fields.event = { id, url, label, source, readAt: Number.isFinite(date.getTime()) ? date.toISOString() : "" };
    }
    if (!Object.keys(fields).length) continue;
    const copy = { novelId, type, reason: String(entry.reason || "rejected"), payload: fields };
    copies.set(JSON.stringify(copy), copy);
  }
  return [...copies.values()];
}

export function localEdits(state, previous = state) {
  const edits = (state.rejectedChanges || [])
    .filter(({ reason, mutation }) => reason !== "stale-generation" &&
      (Object.hasOwn(previous.novels, mutation.novelId) || Object.hasOwn(state.novels, mutation.novelId)))
    .map(({ mutation }) => {
      const book = state.novels[mutation.novelId];
      if (book?.lifecycle === "active" && ["novel.patch", "checkpoint.record"].includes(mutation.type)) {
        return { ...mutation, generation: book.generation };
      }
      return mutation;
    });
  return edits.concat(state.pendingMutations);
}

export function preflight(state) {
  const key = (mutation) => `${mutation.generation}:${mutation.novelId}`;
  const blocked = new Set((state.rejectedChanges || [])
    .filter(({ mutation, reason }) => mutation.type === "novel.create" && reason !== "stale-generation").map(({ mutation }) => key(mutation)));
  const failures = [];
  const pendingMutations = [];
  for (const mutation of state.pendingMutations) {
    const reason = blocked.has(key(mutation)) ? "missing-novel" : mutationPayloadProblem(mutation);
    if (!reason) pendingMutations.push(mutation);
    else {
      failures.push({ mutation, reason });
      if (mutation.type === "novel.create") blocked.add(key(mutation));
    }
  }
  return {
    state: { ...state, pendingMutations, rejectedChanges: [...(state.rejectedChanges || []), ...failures] },
    rejected: failures.map(({ mutation, reason }) => ({ mutationId: mutation.mutationId, reason }))
  };
}

// The server owns canonical rows. Preserve local session checkpoints,
// pending work, rejected edits and clock on both reply shapes.
export function reconcilePush(local, reply, survivors, failures) {
  const mappings = new Map((reply.novelIdMappings || []).map(({ localNovelId, canonicalNovelId }) =>
    [localNovelId, canonicalNovelId]));
  const pendingMutations = survivors.map((item) => remapMutation(item, mappings));
  const rejectedChanges = [...(local.rejectedChanges || []), ...failures].map(({ mutation, reason }) =>
    ({ mutation: remapMutation(mutation, mappings), reason }));
  const state = reply.state;
  const next = {
    ...local,
    libraryId: state?.deviceId || local.libraryId || "",
    novels: state?.novels || { ...local.novels },
    appliedMutations: state ? {} : { ...local.appliedMutations },
    clock: state ? observeClock(local.clock, state.clock, local.deviceId) : local.clock,
    pendingMutations,
    rejectedChanges
  };
  if (!state) {
    for (const [from, to] of mappings) {
      if (from === to || !Object.hasOwn(next.novels, from)) continue;
      if (!Object.hasOwn(next.novels, to)) {
        setById(next.novels, to, { ...next.novels[from], id: to });
      }
      delete next.novels[from];
    }
    for (const [id, novel] of Object.entries(next.novels)) {
      const link = novel.fields.aliasOf;
      if (!link || !mappings.has(link.value)) continue;
      const aliasOf = { ...link, value: mappings.get(link.value) };
      next.novels[id] = { ...novel, fields: { ...novel.fields, aliasOf } };
    }
  }
  const replay = localEdits(next, local);
  // A mapped edit may have been applied only to the former local id.
  if (!state && mappings.size) {
    for (const item of replay) delete next.appliedMutations[item.mutationId];
  }
  return applyMutationBatch(next, [...(reply.mutations || []), ...replay], { preserveOrder: true });
}
