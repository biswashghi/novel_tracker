import { parse } from "acorn";
import { parse as html } from "parse5";

// Measured on a 12th-generation Paperwhite. Only model features missing on this
// particular Paperwhite. New profiles need their own set of restrictions.
export const PROFILE = "K1-FFFC-8400-3FEF-F7";
export const missing = {
  Promise: ["allSettled", "any", "withResolvers", "try"],
  "String.prototype": ["replaceAll", "isWellFormed"],
  "Array.prototype": ["at", "findLast", "toSorted", "with"],
  Object: ["hasOwn", "groupBy"],
  "Set.prototype": ["union"],
  RegExp: ["escape"],
  "Iterator.prototype": ["take"],
  window: ["WebAssembly"]
};

// Runs only in a fresh offline browser context, never in the user's browser.
export function applyProfile(features) {
  for (const [path, names] of Object.entries(features)) {
    const target = path.split(".").reduce((object, key) => object?.[key], window);
    if (target) for (const name of names) delete target[name];
  }
}

export function syntax(source) {
  const hits = new Set();
  if (!/\?\.|\?\?|\|\|=|&&=/.test(source)) return [];
  try {
    // Let a parser distinguish operators from strings, comments and regexes.
    parse(source, {
      ecmaVersion: "latest", sourceType: "script", allowImportExportEverywhere: true,
      allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true,
      onToken({ type, value }) {
        if (type.label === "?." || type.label === "??" ||
            (type.label === "_=" && ["??=", "&&=", "||="].includes(value))) hits.add(value);
      }
    });
  } catch {
    return ["unparsed"];
  }
  return [...hits];
}

// Keep the document bytes outside each affected inline script unchanged.
// A syntax error prevents the entire script from running, even in dead code.
export function restrictHtml(source, inspect) {
  const stack = [html(source, { sourceCodeLocationInfo: true })];
  const cuts = [];
  while (stack.length) {
    const node = stack.pop();
    for (const child of node.childNodes || []) stack.push(child);
    if (node.tagName !== "script" || node.attrs.some(({ name }) => name === "src")) continue;
    const type = node.attrs.find(({ name }) => name === "type")?.value.trim() || "";
    if (type && !/^(?:module|(?:application|text)\/(?:java|ecma)script(?:;.*)?)$/i.test(type)) continue;
    const { startTag, endTag } = node.sourceCodeLocation || {};
    if (!startTag || !endTag) continue;
    if (inspect(source.slice(startTag.endOffset, endTag.startOffset))) {
      cuts.push([startTag.endOffset, endTag.startOffset]);
    }
  }
  for (const [from, to] of cuts.sort((a, b) => b[0] - a[0])) source = source.slice(0, from) + source.slice(to);
  return source;
}

export function readable(sample) {
  return Boolean(sample && !sample.blocked && (sample.chars >= 350 || sample.images > 0));
}

export function comparable(sample, reference) {
  if (!readable(sample)) return false;
  if (reference.chars >= 350) {
    return sample.chars >= reference.chars * 0.8 && sample.matches >= 3;
  }
  return sample.images > 0;
}

export function classify(row) {
  if (row.reason || !readable(row.live)) return "Unverified";
  if (comparable(row.profile, row.live)) return "Likely readable";
  if (!comparable(row.control, row.live) || row.profile?.blocked) return "Unverified";
  return row.rejected > 0 || row.runtime.length ? "Likely incompatible" : "Check on Kindle";
}

export function overall(rows) {
  const results = new Set(rows.map(classify));
  if (results.has("Likely readable")) {
    return results.has("Likely incompatible") || results.has("Check on Kindle") ? "Mixed" : "Likely readable";
  }
  if (results.has("Likely incompatible")) return "Likely incompatible";
  return results.has("Check on Kindle") ? "Check on Kindle" : "Unverified";
}

export function readerResult(rows) {
  const verdicts = new Set(rows.map(row => row.reader));
  if (verdicts.size === 1) return rows[0].reader;
  return verdicts.has("Readable") ? "Mixed" : "Unverified";
}

export function reason(row) {
  if (row.reason) return row.reason;
  if (!readable(row.live)) return row.live?.blocked || "No verified chapter in normal browser";
  if (row.profile?.blocked) return row.profile.blocked;
  if (classify(row) === "Unverified") return "Unmodified replay also failed";
  if (classify(row) === "Check on Kindle") return "Chapter changed without an identified blocker";
  const signals = [...row.operators, ...row.runtime];
  if (classify(row) === "Likely incompatible") return "Reader lost in replay · " + signals.join(", ");
  const content = row.live.chars < 350 ? "Reader image loaded" : "Chapter text matched";
  return content + (signals.length ? " despite " + signals.join(", ") : "");
}
