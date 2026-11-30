// El 29/11/2026 la limpieza diaria de Coolify borró `advisor-cargas:1` y la carga
// web quedó frenada. Se prueba el script del servidor con un `docker` de mentira.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const RAIZ = path.resolve(import.meta.dirname, "..", "..");
const GUION = path.join(RAIZ, "scripts", "servidor", "procesar-cargas.sh");
const DOCKERFILE = path.join(RAIZ, "CADAM", "Dockerfile.cargas");

const FALSO = `#!/usr/bin/env bash
echo "$*" >> "$FALSO_DIR/llamadas"
case "$1" in
  ps) echo "appfalsa-1" ;;
  inspect) echo "sha256:app" ;;
  cp) mkdir -p "$3" ;;
  image) [ -f "$FALSO_DIR/imagen" ] ;;
  build)
    [ -f "$FALSO_DIR/build-falla" ] && exit 1
    cat > "$FALSO_DIR/receta"; touch "$FALSO_DIR/imagen" ;;
  run) [ -f "$FALSO_DIR/imagen" ] || exit 125 ;;
esac
`;

function preparar({ conImagen, conReceta = true, buildFalla = false }) {
  const dir = mkdtempSync(path.join(tmpdir(), "cargas-imagen-"));
  const base = path.join(dir, "base");
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "datos"));
  mkdirSync(base);
  writeFileSync(path.join(dir, "bin", "docker"), FALSO);
  chmodSync(path.join(dir, "bin", "docker"), 0o755);
  if (conImagen) writeFileSync(path.join(dir, "imagen"), "");
  if (buildFalla) writeFileSync(path.join(dir, "build-falla"), "");
  if (conReceta) writeFileSync(path.join(base, "Dockerfile.cargas"), readFileSync(DOCKERFILE));
  const r = spawnSync("bash", [GUION], {
    encoding: "utf8",
    env: {
      PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
      HOME: dir,
      FALSO_DIR: dir,
      ADVISOR_CARGAS_BASE: base,
      ADVISOR_DATOS: path.join(dir, "datos"),
      ADVISOR_UUID: "appfalsa",
    },
  });
  const llamadas = readFileSync(path.join(dir, "llamadas"), "utf8").trim().split("\n");
  const receta = existsSync(path.join(dir, "receta")) ? readFileSync(path.join(dir, "receta"), "utf8") : null;
  rmSync(dir, { recursive: true, force: true });
  return { codigo: r.status, salida: r.stdout + r.stderr, llamadas, receta };
}

test("si falta la imagen, la arma desde la copia del servidor y sigue", () => {
  const r = preparar({ conImagen: false });
  assert.equal(r.codigo, 0, r.salida);
  assert.equal(r.receta, readFileSync(DOCKERFILE, "utf8"));
  assert.ok(r.llamadas.some((l) => l.startsWith("run ")), "corre la pasada después de armarla");
});

test("con la imagen presente no arma nada", () => {
  const r = preparar({ conImagen: true });
  assert.equal(r.codigo, 0, r.salida);
  assert.ok(!r.llamadas.some((l) => l.startsWith("build ")));
});

test("sin imagen y sin receta corta con un aviso claro", () => {
  const r = preparar({ conImagen: false, conReceta: false });
  assert.notEqual(r.codigo, 0);
  assert.match(r.salida, /falta .*Dockerfile\.cargas/);
  assert.ok(!r.llamadas.some((l) => l.startsWith("run ")));
});

test("si armar la imagen falla, no corre la pasada", () => {
  const r = preparar({ conImagen: false, buildFalla: true });
  assert.notEqual(r.codigo, 0);
  assert.match(r.salida, /no se pudo armar/);
  assert.ok(!r.llamadas.some((l) => l.startsWith("run ")));
});

test("la imagen lleva la marca que la limpieza de Coolify respeta", () => {
  assert.match(readFileSync(DOCKERFILE, "utf8"), /^LABEL coolify\.managed="true"$/m);
});

test("el contenedor que corre no se hace pasar por una app de Coolify", () => {
  const r = preparar({ conImagen: true });
  const run = r.llamadas.find((l) => l.startsWith("run "));
  assert.match(run, /--label coolify\.managed=false/);
});
