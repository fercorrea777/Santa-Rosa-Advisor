// Las barras de ECharts según el aspecto: píldora en «Tarjetas», como cada gráfico las pidió en «Clásico».
//   node --test scripts/tests/barras-aspecto.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { conBarrasSegunAspecto } = await import("../../src/lib/barras-aspecto.ts");

const opcion = () => ({
  series: [
    { type: "bar", name: "a", itemStyle: { color: "#123", borderRadius: [4, 4, 0, 0] } },
    { type: "bar", name: "b" },
    { type: "bar", name: "pila", stack: "s", itemStyle: { color: "#456" } },
    { type: "line", name: "linea" },
  ],
});

test("en Tarjetas, las barras no apiladas van en píldora y conservan el resto", () => {
  const r = conBarrasSegunAspecto(opcion(), true).series;
  assert.deepEqual(r[0].itemStyle, { color: "#123", borderRadius: 999 });
  assert.deepEqual(r[1].itemStyle, { borderRadius: 999 });
});

test("las apiladas y las líneas no se tocan", () => {
  const original = opcion();
  const r = conBarrasSegunAspecto(original, true).series;
  assert.deepEqual(r[2], original.series[2]);
  assert.deepEqual(r[3], original.series[3]);
});

test("en Clásico cada barra vuelve a su radio, y la que no pidió ninguno lo dice (0)", () => {
  // Explícito: echarts-for-react mezcla opciones, y sin el 0 quedaría la píldora puesta al cambiar de aspecto.
  const r = conBarrasSegunAspecto(opcion(), false).series;
  assert.deepEqual(r[0].itemStyle.borderRadius, [4, 4, 0, 0]);
  assert.equal(r[1].itemStyle.borderRadius, 0);
});

test("una sola serie sin arreglo también sirve, y sin series no cambia nada", () => {
  assert.equal(conBarrasSegunAspecto({ series: { type: "bar" } }, true).series.itemStyle.borderRadius, 999);
  const sin = { xAxis: {} };
  assert.equal(conBarrasSegunAspecto(sin, true), sin);
});

test("no modifica la opción que recibe", () => {
  const original = opcion();
  const copia = structuredClone(original);
  conBarrasSegunAspecto(original, true);
  assert.deepEqual(original, copia);
});
