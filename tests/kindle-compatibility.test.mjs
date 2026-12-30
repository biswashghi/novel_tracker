import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { renderReport } from "../scripts/kindle-report.mjs";
import { applyProfile, missing, syntax, restrictHtml, classify, overall } from "../scripts/kindle-compatibility.mjs";

test("detects unsupported syntax in real code, including unreachable code and modules", () => {
  assert.deepEqual(syntax("if(false) { a?.b ?? c; d ??= 1; e &&= 3; f ||= 4; }"), ["?.", "??", "??=", "&&=", "||="]);
  assert.deepEqual(syntax("export const url = import.meta.url ?? fallback"), ["??"]);
  assert.deepEqual(syntax("class Book { #id = 1; } /* ?. */ const s = '??'; /[??]/;"), []);
  assert.deepEqual(syntax("const x = a?."), ["unparsed"]);
});

test("only removes affected executable inline scripts", () => {
  const head = '<script type="application/json">{"title":"?."}</script><script src="app.js"></script>';
  const tail = "<p>Reading</p><script>load()</script>";
  assert.equal(restrictHtml(head + '<script type="module">x?.y</script><script>a ?? b</script>' + tail,
    source => syntax(source).length > 0), head + '<script type="module"></script><script></script>' + tail);
});

test("runtime restrictions are local to the test browser", () => {
  const result = runInNewContext(`globalThis.window = globalThis; (${applyProfile})(features);
    [typeof Promise.allSettled, typeof ''.replaceAll, typeof WebAssembly, typeof [].at,
      typeof Promise.resolve, typeof [].flat].join(' ')`, { features: missing });
  assert.equal(result, "undefined undefined undefined undefined function function");
  assert.equal(typeof Promise.allSettled, "function");
});

const live = { chars: 1000 };
const good = { chars: 850, matches: 4 };
const bad = { chars: 0 };
const base = { live, profile: bad, rejected: 1, runtime: [] };
test("a failing replay needs a working control and a compatibility signal", () => {
  assert.equal(classify({ ...base, control: good }), "Likely incompatible");
  assert.equal(classify({ ...base, control: good, rejected: 0 }), "Check on Kindle");
  assert.equal(classify({ ...base, control: good, rejected: 0, runtime: ["replaceAll"] }), "Likely incompatible");
  assert.equal(classify({ ...base, control: bad }), "Unverified");
  assert.equal(classify({ ...base, control: good, profile: { blocked: "Challenge" } }), "Unverified");
  assert.equal(classify({ reason: "HTTP 403" }), "Unverified");
  assert.equal(classify({ ...base, live: { chars: 80 } }), "Unverified");
});

test("broken auxiliary scripts do not hide working readers, and unrelated text cannot pass", () => {
  const pass = { ...base, profile: good };
  assert.equal(classify(pass), "Likely readable");
  assert.equal(classify({ ...base, profile: { chars: 1500, matches: 0 } }), "Unverified");
  assert.equal(classify({ ...base, profile: { chars: 450, matches: 3 } }), "Unverified");
  assert.equal(classify({ ...base, live: { images: 4 }, profile: { images: 1 } }), "Likely readable");
  assert.equal(overall([pass, { ...base, control: good }]), "Mixed");
  assert.equal(overall([pass, { reason: "HTTP 503" }]), "Likely readable");
});

test("report distinguishes partial coverage and escapes site and sample labels", () => {
  const rows = [
    { url: "https://example.org/?a=1&b=2", result: "Likely readable", note: "matched", live, profile: good },
    { url: "https://example.org/2", result: "Unverified", note: "HTTP 403" }
  ];
  const html = renderReport({
    profile: "K1", browser: "test", end: "2026-01-01", results: [{ name: "A < B", rows, result: "Likely readable" }]
  });
  assert.match(html, /A &lt; B/);
  assert.match(html, /a=1&amp;b=2/);
  assert.match(html, /1 of 2 checked/);
  assert.match(html, /HTTP 403/);
});
