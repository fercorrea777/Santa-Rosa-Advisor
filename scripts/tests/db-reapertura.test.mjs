// La carga web (y el script de subida) REEMPLAZAN data/cadam.db: la app tiene que leer la base nueva sin reiniciarse.
//   node --test scripts/tests/db-reapertura.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-db-"));
const ruta = path.join(dir, "cadam.db");

function armar(archivo, periodo) {
  const db = new Database(archivo);
  db.exec("CREATE TABLE s (periodo TEXT)");
  db.prepare("INSERT INTO s VALUES (?)").run(periodo);
  db.close();
}
const periodo = (db) => db.prepare("SELECT periodo FROM s").get().periodo;

armar(ruta, "2026-09");
process.env.CADAM_DB_PATH = ruta;
const { getDb } = await import("../../src/lib/cadam/db.ts");

test("al reemplazar el archivo de la base, getDb lee la nueva sin reiniciar", () => {
  assert.equal(periodo(getDb()), "2026-09");
  const nueva = path.join(dir, "cadam.db.nueva");
  armar(nueva, "2026-10");
  fs.renameSync(nueva, ruta);
  assert.equal(periodo(getDb()), "2026-10");
});

test("la conexión anterior sigue sirviendo un rato: quien la tenía en la mano no se rompe", () => {
  const vieja = getDb();
  const otra = path.join(dir, "cadam.db.nueva");
  armar(otra, "2026-11");
  fs.renameSync(otra, ruta);
  assert.equal(periodo(getDb()), "2026-11");
  assert.equal(periodo(vieja), "2026-10");
});

test("sin cambios, getDb devuelve la misma conexión", () => {
  assert.equal(getDb(), getDb());
});
