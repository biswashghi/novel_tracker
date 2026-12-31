import { publicFeed } from "./helpers.js";

export const slowIndexPolicy = Object.freeze({ minimumMinutes: 360, spacingSeconds: 90 });

// Adapters can slow a source down. The shared scheduler sets the lower
// bounds on spacing and refresh time, and the upper bound on request time.
function policyFor(source, policy) {
  if (!source) {
    if (!policy?.reason) throw new Error("A local-only site needs a reason");
    return Object.freeze({ enabled: false, reason: policy.reason });
  }
  const { minimumMinutes = 60, spacingSeconds = 30, timeoutSeconds = 25, conditional = true } = policy || {};
  if (![minimumMinutes, spacingSeconds, timeoutSeconds].every(Number.isSafeInteger) ||
      minimumMinutes < 60 || minimumMinutes > 1440 || spacingSeconds < 30 ||
      spacingSeconds > 3600 || timeoutSeconds < 1 || timeoutSeconds > 25 || typeof conditional !== "boolean") {
    throw new Error("Invalid chapter source policy");
  }
  return Object.freeze({ enabled: true, minimumMinutes, spacingSeconds, timeoutSeconds, conditional });
}

export function defineSite({ identity, policy, newChapters, ...site }) {
  const backend = policyFor(newChapters, policy);
  const adapter = {
    ...site,
    identity: Object.freeze(identity),
    backend
  };
  // Server-side requests use exact, explicitly approved hosts, even when
  // the installed extension also matches subdomains.
  if (site.kindleReader) {
    const { extraHosts = [], apiHost, ...options } = site.kindleReader;
    const hosts = Object.freeze([...site.hosts, ...extraHosts]);
    adapter.kindleReader = Object.freeze({
      enabled: true, paragraphs: "p", ...options, hosts,
      // An API host may supply assets or data, never a chapter document.
      resourceHosts: apiHost ? Object.freeze([...hosts, apiHost]) : hosts
    });
  }
  if (newChapters) {
    adapter.newChapters = Object.freeze({
      site: site.id,
      host: site.hosts[0],
      identity,
      policy: backend,
      ...publicFeed(identity, newChapters)
    });
  }
  return Object.freeze(adapter);
}
