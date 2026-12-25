// A v1 pull whose cursor is older than the truncated log gets the canonical
// state rewritten as ordinary mutations, which every client already applies.
// Clients sort a pulled page by clock, so ordering is carried by clocks alone.

const CURSOR_PREFIX = "snapshot:";
const ORIGIN = { wallMs: 0, logical: 0, actorId: "" };

export function parseSnapshotCursor(cursor) {
  const text = String(cursor || "");
  if (!text.startsWith(CURSOR_PREFIX)) return null;
  const rest = text.slice(CURSOR_PREFIX.length);
  const separator = rest.indexOf(":");
  const sequence = Number.parseInt(rest.slice(0, separator), 10);
  if (separator < 1 || !Number.isInteger(sequence) || sequence < 0) return null;
  return { sequence, afterNovelId: rest.slice(separator + 1) };
}

function snapshotCursor(sequence, afterNovelId) {
  return `${CURSOR_PREFIX}${sequence}:${afterNovelId}`;
}

function novelMutations(novel) {
  const generation = Number(novel.generation || 1);
  const base = { deviceId: "snapshot", novelId: novel.id };
  const mutations = [];

  // A client holding an older generation only reaches this one through each
  // delete and restore in between. Origin clocks sort them before everything.
  for (let previous = 1; previous < generation; previous += 1) {
    for (const [step, type] of [[0, "novel.delete"], [1, "novel.restore"]]) {
      mutations.push({
        ...base,
        mutationId: `snapshot:${novel.id}:${type}:${previous}`,
        generation: previous,
        clock: { ...ORIGIN, logical: (previous - 1) * 2 + step },
        type,
        payload: {}
      });
    }
  }

  // Registers written by one mutation share its clock, so they travel together.
  const patches = new Map();
  for (const [name, register] of Object.entries(novel.fields || {})) {
    const key = JSON.stringify([register.mutationId, register.serverSequence || 0, register.clock]);
    if (!patches.has(key)) {
      patches.set(key, {
        ...base,
        mutationId: `snapshot:${novel.id}:fields:${register.mutationId}`,
        generation,
        clock: register.clock,
        serverSequence: register.serverSequence || 0,
        type: "novel.patch",
        payload: {}
      });
    }
    patches.get(key).payload[name] = register.value;
  }
  mutations.push(...patches.values());

  for (const { readAt, ...event } of Object.values(novel.chapterHistory || {})) {
    mutations.push({
      ...base,
      mutationId: `snapshot:${novel.id}:event:${event.id}`,
      generation,
      clock: readAt,
      type: "checkpoint.record",
      payload: { event }
    });
  }

  if (novel.lifecycle === "deleted") {
    mutations.push({
      ...base,
      mutationId: `snapshot:${novel.id}:novel.delete:${generation}`,
      generation,
      clock: novel.deletedAt || ORIGIN,
      type: "novel.delete",
      payload: {}
    });
  }
  return mutations;
}

/**
 * One page of the state as mutations, whole novels in id order. The last page
 * hands back `sequence`, the point the state was read at, so the client goes on
 * with the log from there; anything that also landed in a later page replays
 * idempotently.
 */
export function snapshotPage(state, { sequence, afterNovelId = "", pageSize }) {
  const novels = Object.values(state?.novels || {})
    .filter((novel) => novel.id > afterNovelId)
    .sort((left, right) => (left.id < right.id ? -1 : 1));
  const mutations = [];
  for (const novel of novels) {
    mutations.push(...novelMutations(novel));
    if (mutations.length >= pageSize && novel !== novels.at(-1)) {
      return { snapshot: true, libraryId: state?.deviceId, mutations, cursor: snapshotCursor(sequence, novel.id), hasMore: true };
    }
  }
  return { snapshot: true, libraryId: state?.deviceId, mutations, cursor: String(sequence), hasMore: false };
}
