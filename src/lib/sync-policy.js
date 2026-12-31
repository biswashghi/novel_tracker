import { isStorableText } from "./record-text.js";

export const MAX_SYNC_ID_LENGTH = 200;
export const MAX_MUTATIONS_PER_BATCH = 500;
export const MAX_MUTATION_JSON_BYTES = 8 * 1024;

// Check the actual strings, including keys, so literal escape text is legal.
function hasInvalidText(value) {
  if (typeof value === "string") return !isStorableText(value);
  return value && typeof value === "object" &&
    Object.keys(value).some(key => !isStorableText(key) || hasInvalidText(value[key]));
}

export function mutationPayloadProblem(mutation) {
  const json = JSON.stringify(mutation);
  if (new TextEncoder().encode(json).length > MAX_MUTATION_JSON_BYTES) return "payload-too-large";
  // JSON.stringify escapes all of the unsupported characters.
  return json.includes("\\u") && hasInvalidText(mutation) ? "invalid-mutation" : "";
}

export const MAX_FUTURE_CLOCK_MS = 5 * 60 * 1000;

export function clampMutationClock(original, now = Date.now()) {
  const clock = original.clock || {};
  const submittedWallMs = Number(clock.wallMs);
  const submittedLogical = Number(clock.logical);
  return {
    ...original,
    clock: {
      wallMs: Math.min(Number.isFinite(submittedWallMs) ? Math.max(0, submittedWallMs) : 0, now + MAX_FUTURE_CLOCK_MS),
      logical: Number.isFinite(submittedLogical) ? Math.max(0, Math.floor(submittedLogical)) : 0,
      actorId: String(original.deviceId || "")
    }
  };
}
