// Las planillas y parametros.json se escriben en el volumen que también escribe el procesador: un temporal con nombre
// fijo dejaba que un enlace plantado desviara la escritura (la app corre como root).
//   node --test scripts/tests/escribir-atomico.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { escribirAtomico } = await import("../../src/lib/escribir-atomico.ts");

test("un enlace con el nombre del temporal de antes no desvía la escritura", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-atomico-"));
  const victima = path.join(dir, "victima.txt");
  fs.writeFileSync(victima, "intacta");
  const destino = path.join(dir, "parametros.json");
  fs.symlinkSync(victima, `${destino}.tmp`);

  escribirAtomico(destino, "{}\n");

  assert.equal(fs.readFileSync(victima, "utf8"), "intacta");
  assert.equal(fs.readFileSync(destino, "utf8"), "{}\n");
});

test("si el destino es un enlace, se reemplaza el enlace y no lo que apunta", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-atomico-"));
  const victima = path.join(dir, "victima.txt");
  fs.writeFileSync(victima, "intacta");
  const destino = path.join(dir, "batalla.json");
  fs.symlinkSync(victima, destino);

  escribirAtomico(destino, "nuevo");

  assert.equal(fs.readFileSync(victima, "utf8"), "intacta");
  assert.ok(fs.lstatSync(destino).isFile());
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp")), []);
});
