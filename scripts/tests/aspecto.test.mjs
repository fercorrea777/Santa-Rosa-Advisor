// El aspecto del marco: «Tarjetas» por defecto, «Clásico» si la persona lo eligió; embebido, siempre Clásico.
//   node --test scripts/tests/aspecto.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { leerAspecto, esAspecto, ASPECTOS } = await import("../../src/lib/aspecto.ts");

test("sin cookie, el aspecto es Tarjetas", () => {
  assert.equal(leerAspecto(undefined), "tarjetas");
});

test("la cookie «clasico» se respeta", () => {
  assert.equal(leerAspecto("clasico"), "clasico");
});

test("un valor raro en la cookie no rompe: Tarjetas", () => {
  assert.equal(leerAspecto("vidrio\"><script>"), "tarjetas");
  assert.equal(esAspecto("vidrio"), false);
});

test("embebido (?embed=1) va siempre en Clásico", () => {
  assert.equal(leerAspecto("tarjetas", { embebido: true }), "clasico");
  assert.equal(leerAspecto(undefined, { embebido: true }), "clasico");
});

test("hay dos aspectos, Tarjetas primero", () => {
  assert.deepEqual([...ASPECTOS], ["tarjetas", "clasico"]);
});
