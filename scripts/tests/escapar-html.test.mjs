// Los tooltips de ECharts se pintan con innerHTML: un dato de la base (que ahora sube un Excel) nunca puede volverse HTML.
//   node --test scripts/tests/escapar-html.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { escaparHtml } = await import("../../src/lib/escapar-html.ts");

test("un <img onerror> queda como texto", () => {
  const r = escaparHtml("<img src=x onerror=window.x=1>");
  assert.equal(r, "&lt;img src=x onerror=window.x=1&gt;");
  assert.ok(!/<|>/.test(r));
});

test("comillas y ampersand también, para que no salga de un atributo ni arme entidades", () => {
  assert.equal(escaparHtml(`LYNK&CO "5" 'a' &#x3c;`), "LYNK&amp;CO &quot;5&quot; &#39;a&#39; &amp;#x3c;");
});

test("números, null y undefined no rompen", () => {
  assert.equal(escaparHtml(42), "42");
  assert.equal(escaparHtml(null), "");
  assert.equal(escaparHtml(undefined), "");
});
