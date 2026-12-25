import { applyMutationBatch, observeClock, setById } from "./sync-core.js";
import { fitsMutationLimit } from "./sync-policy.js";

export function remapMutation(item, mappings) {
  const novelId = mappings.get(item.novelId) || item.novelId;
  const target = mappings.get(item.payload?.aliasOf);
  const payload = target ? { ...item.payload, aliasOf: target } : item.payload;
  return { ...item, novelId, payload };
}

export function localEdits(state) {
  const edits = (state.rejectedChanges || [])
    .filter(({ reason }) => reason !== "stale-generation")
    .map(({ mutation }) => mutation);
  return edits.concat(state.pendingMutations);
}

export function preflight(state) {
  const key = (mutation) => `${mutation.generation}:${mutation.novelId}`;
  const blocked = new Set((state.rejectedChanges || [])
    .filter(({ mutation }) => mutation.type === "novel.create").map(({ mutation }) => key(mutation)));
  const failures = [];
  const pendingMutations = [];
  for (const mutation of state.pendingMutations) {
    const reason = blocked.has(key(mutation)) ? "missing-novel"
      : fitsMutationLimit(mutation) ? "" : "payload-too-large";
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
  const replay = localEdits(next);
  // A mapped edit may have been applied only to the former local id.
  if (!state && mappings.size) {
    for (const item of replay) delete next.appliedMutations[item.mutationId];
  }
  return applyMutationBatch(next, [...(reply.mutations || []), ...replay], { preserveOrder: true });
}
