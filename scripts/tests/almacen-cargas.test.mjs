// Lo que la app guarda cuando alguien sube CADAM (lib/cargas/almacen.ts). El procesador del servidor lee estos archivos.
//   node --test scripts/tests/almacen-cargas.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";

const A = await import("../../src/lib/cargas/almacen.ts");

const REPO = path.resolve(import.meta.dirname, "..", "..");
const NEV = fs.readFileSync(path.join(REPO, "CADAM-DATA", "SEPTIEMBRE 2026", "import nev.xlsx"));
const ANGEL = { id: 7, nombre: "Angel Miño", email: "amino@santarosa.com.py" };

let dir;
beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "advisor-cargas-")), "cargas");
});

const conCodigo = (codigo) => (e) => e instanceof A.ErrorCargaWeb && e.codigo === codigo;

/** Como lo escribe el procesador. */
function procesado(id, estado) {
  fs.writeFileSync(path.join(dir, "lotes", id, "estado.json"), JSON.stringify(estado));
}

test("una carga nueva queda a nombre de quien la creó, vacía y en borrador", async () => {
  const lote = await A.crearLote(dir, ANGEL);
  assert.match(lote.id, /^\d{8}-\d{6}-[a-z0-9]{6}$/);
  assert.equal(lote.estado, "borrador");
  const enDisco = JSON.parse(fs.readFileSync(path.join(dir, "lotes", lote.id, "lote.json"), "utf8"));
  assert.deepEqual(enDisco.creado_por, ANGEL);
  assert.deepEqual(enDisco.archivos, []);
});

test("un Excel se guarda con nombre propio y su huella; el nombre original queda limpio", async () => {
  const { id } = await A.crearLote(dir, ANGEL);
  const lote = await A.agregarArchivo(dir, id, "../../etc/import nev.xlsx", NEV);
  assert.deepEqual(lote.archivos, [
    { guardado: "01.xlsx", nombre: "import nev.xlsx", bytes: NEV.length, sha256: createHash("sha256").update(NEV).digest("hex") },
  ]);
  assert.deepEqual(fs.readFileSync(path.join(dir, "lotes", id, "archivos", "01.xlsx")), NEV);
});

test("lo que no es un Excel, lo demasiado grande y el archivo número 13 se rechazan", async () => {
  const { id } = await A.crearLote(dir, ANGEL);
  await assert.rejects(A.agregarArchivo(dir, id, "notas.xlsx", Buffer.from("hola")), conCodigo("no_es_excel"));
  await assert.rejects(A.agregarArchivo(dir, id, "datos.csv", NEV), conCodigo("no_es_excel"));
  const grande = Buffer.concat([NEV, Buffer.alloc(A.MAX_BYTES_ARCHIVO)]);
  await assert.rejects(A.agregarArchivo(dir, id, "grande.xlsx", grande), conCodigo("muy_grande"));
  for (let i = 0; i < A.MAX_ARCHIVOS; i++) await A.agregarArchivo(dir, id, `a${i}.xlsx`, NEV);
  await assert.rejects(A.agregarArchivo(dir, id, "uno-mas.xlsx", NEV), conCodigo("demasiados"));
});

test("quitar un archivo lo borra y el siguiente no pisa a ninguno", async () => {
  const { id } = await A.crearLote(dir, ANGEL);
  await A.agregarArchivo(dir, id, "a.xlsx", NEV);
  await A.agregarArchivo(dir, id, "b.xlsx", NEV);
  await A.quitarArchivo(dir, id, "01.xlsx");
  const lote = await A.agregarArchivo(dir, id, "c.xlsx", NEV);
  assert.deepEqual(lote.archivos.map((a) => [a.guardado, a.nombre]), [["02.xlsx", "b.xlsx"], ["03.xlsx", "c.xlsx"]]);
  assert.equal(fs.existsSync(path.join(dir, "lotes", id, "archivos", "01.xlsx")), false);
});

test("los pedidos van numerados, de a uno y solo cuando el estado lo permite", async () => {
  const { id } = await A.crearLote(dir, ANGEL);
  await assert.rejects(A.pedir(dir, id, "revisar", ANGEL), conCodigo("vacia"));
  await A.agregarArchivo(dir, id, "import nev.xlsx", NEV);
  await assert.rejects(A.pedir(dir, id, "publicar", ANGEL), conCodigo("estado"));

  let lote = await A.pedir(dir, id, "revisar", ANGEL);
  assert.equal(lote.estado, "en_cola");
  assert.equal(lote.pedido.n, 1);
  await assert.rejects(A.pedir(dir, id, "revisar", ANGEL), conCodigo("en_curso"));
  await assert.rejects(A.agregarArchivo(dir, id, "otro.xlsx", NEV), conCodigo("en_curso"));

  procesado(id, { estado: "para_revisar", pedido_atendido: 1, revision: { trabajo_sha256: "abc", confirmar: [{ codigo: "mes_cambia", texto: "x" }] } });
  assert.equal((await A.leerLote(dir, id)).estado, "para_revisar");
  await assert.rejects(A.pedir(dir, id, "publicar", ANGEL, { revision: "abc" }), conCodigo("falta_confirmar"));
  // Publicar nombra la revisión que se vio: una pantalla vieja (otra pestaña, otro admin) no publica otra.
  await assert.rejects(A.pedir(dir, id, "publicar", ANGEL, { confirmado: true, revision: "vieja" }), conCodigo("otra_revision"));
  await assert.rejects(A.pedir(dir, id, "publicar", ANGEL, { confirmado: true }), conCodigo("otra_revision"));
  lote = await A.pedir(dir, id, "publicar", ANGEL, { confirmado: true, revision: "abc" });
  assert.equal(lote.pedido.n, 2);
  assert.equal(lote.pedido.accion, "publicar");
  assert.equal(lote.pedido.revision, "abc");

  procesado(id, { estado: "publicada", pedido_atendido: 2, publicacion: { publicado_en: "2026-11-29T12:00:00Z", periodo: "2026-10" } });
  await assert.rejects(A.pedir(dir, id, "descartar", ANGEL), conCodigo("estado"));
  assert.equal((await A.pedir(dir, id, "deshacer", ANGEL)).pedido.n, 3);
});

test("si se tocan los archivos después de revisar, hay que revisar de nuevo", async () => {
  const { id } = await A.crearLote(dir, ANGEL);
  await A.agregarArchivo(dir, id, "import nev.xlsx", NEV);
  await A.pedir(dir, id, "revisar", ANGEL);
  procesado(id, { estado: "para_revisar", pedido_atendido: 1, revision: { confirmar: [] } });

  const lote = await A.agregarArchivo(dir, id, "otro.xlsx", NEV);

  assert.equal(lote.estado, "borrador");
  await assert.rejects(A.pedir(dir, id, "publicar", ANGEL), conCodigo("estado"));
  assert.equal((await A.pedir(dir, id, "revisar", ANGEL)).pedido.n, 2);
});

test("una carga cerrada no admite archivos ni pedidos de revisión", async () => {
  const { id } = await A.crearLote(dir, ANGEL);
  await A.agregarArchivo(dir, id, "import nev.xlsx", NEV);
  await A.pedir(dir, id, "descartar", ANGEL);
  procesado(id, { estado: "descartada", pedido_atendido: 1 });
  await assert.rejects(A.agregarArchivo(dir, id, "otro.xlsx", NEV), conCodigo("cerrada"));
  await assert.rejects(A.pedir(dir, id, "revisar", ANGEL), conCodigo("estado"));
});

test("solo se puede deshacer la última publicación", async () => {
  const primero = await publicada("2026-11-01T10:00:00Z");
  const segundo = await publicada("2026-11-02T10:00:00Z");
  await assert.rejects(A.pedir(dir, primero, "deshacer", ANGEL), conCodigo("no_es_la_ultima"));
  assert.equal((await A.pedir(dir, segundo, "deshacer", ANGEL)).pedido.accion, "deshacer");
});

async function publicada(cuando) {
  const { id } = await A.crearLote(dir, ANGEL);
  await A.agregarArchivo(dir, id, "import nev.xlsx", NEV);
  procesado(id, { estado: "publicada", pedido_atendido: 0, publicacion: { publicado_en: cuando, periodo: "2026-10" } });
  return id;
}

test("un id raro no sale de la carpeta de cargas", async () => {
  await assert.rejects(A.leerLote(dir, "../../etc"), conCodigo("no_existe"));
  await assert.rejects(A.leerLote(dir, "20261129-100000-zzzzzz"), conCodigo("no_existe"));
});

test("la lista va de la más nueva a la más vieja, y el latido del procesador se lee", async () => {
  const a = await A.crearLote(dir, ANGEL);
  const b = await A.crearLote(dir, ANGEL);
  const ids = (await A.listarLotes(dir)).map((l) => l.id);
  assert.deepEqual(ids, [a.id, b.id].sort().reverse());
  assert.equal(await A.latidoProcesador(dir), null);
  fs.writeFileSync(path.join(dir, "procesador.json"), '{"latido":"2026-11-29T12:00:00Z"}');
  assert.equal(await A.latidoProcesador(dir), "2026-11-29T12:00:00Z");
});

// --- enlaces plantados ------------------------------------------------------
// La app corre como root sobre un volumen que también escribe el procesador: nada puede seguir un enlace.

function afuera() {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-afuera-"));
  const victima = path.join(carpeta, "victima.txt");
  fs.writeFileSync(victima, "intacta");
  return { carpeta, victima };
}

test("un enlace con el nombre del próximo archivo no se sigue", async () => {
  const { victima } = afuera();
  const { id } = await A.crearLote(dir, ANGEL);
  fs.symlinkSync(victima, path.join(dir, "lotes", id, "archivos", "01.xlsx"));

  const lote = await A.agregarArchivo(dir, id, "import nev.xlsx", NEV);

  assert.equal(fs.readFileSync(victima, "utf8"), "intacta");
  assert.equal(lote.archivos.length, 1);
  assert.ok(fs.lstatSync(path.join(dir, "lotes", id, "archivos", lote.archivos[0].guardado)).isFile());
});

test("una carpeta cambiada por un enlace no se usa", async () => {
  const { carpeta } = afuera();
  const { id } = await A.crearLote(dir, ANGEL);
  const archivos = path.join(dir, "lotes", id, "archivos");
  fs.rmSync(archivos, { recursive: true });
  fs.symlinkSync(carpeta, archivos);

  await assert.rejects(A.agregarArchivo(dir, id, "import nev.xlsx", NEV), conCodigo("enlace"));

  assert.deepEqual(fs.readdirSync(carpeta), ["victima.txt"]);
});

test("un estado.json que es un enlace no se lee", async () => {
  const { carpeta } = afuera();
  const secreto = path.join(carpeta, "secreto.json");
  fs.writeFileSync(secreto, JSON.stringify({ estado: "para_revisar", pedido_atendido: 0, mensaje: "SECRETO" }));
  const { id } = await A.crearLote(dir, ANGEL);
  fs.symlinkSync(secreto, path.join(dir, "lotes", id, "estado.json"));

  const lote = await A.leerLote(dir, id);

  assert.equal(lote.estado, "borrador");
  assert.equal(lote.procesador.mensaje, undefined);
});
