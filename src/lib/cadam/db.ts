import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

// La app lee la base que arma CADAM/scripts/ingest.py. Orden de busqueda:
//
//   1. CADAM_DB_PATH          (variable de entorno, manda siempre)
//   2. ./data/cadam.db        (copia empaquetada -- es la que existe en
//                              Vercel; se refresca con `npm run sync-datos`)
//   3. ../CADAM/data/cadam.db (la base viva del pipeline, en la PC local)
//
// En la PC gana la 3 (via el orden: la 2 solo se usa si la 3 no esta,
// p.ej. en un despliegue), asi los dashboards locales siempre muestran la
// ultima ingesta sin pasos intermedios.
export function resolverDbPath(): string {
  if (process.env.CADAM_DB_PATH) return process.env.CADAM_DB_PATH;
  const viva = path.join(process.cwd(), "..", "CADAM", "data", "cadam.db");
  if (fs.existsSync(viva)) return viva;
  return path.join(process.cwd(), "data", "cadam.db");
}

// LA BASE SE REEMPLAZA CON LA APP ANDANDO: la carga desde la web (y
// actualizar-datos-advisor.sh) no escribe adentro del archivo, pone uno nuevo en
// su lugar. Una conexión abierta seguiría leyendo el inodo viejo hasta reiniciar
// el contenedor. Por eso en cada pedido se mira (un `stat`, microsegundos) si el
// archivo es el mismo, y si cambió se abre el nuevo. La conexión anterior no se
// cierra en el momento —quien la tenía en la mano la sigue usando— sino un
// minuto después.
const CIERRE_DE_LA_ANTERIOR_MS = 60_000;

let db: Database.Database | null = null;
let ruta: string | null = null;
let huella = "";

function huellaDe(archivo: string): string {
  const s = fs.statSync(archivo);
  return `${s.dev}:${s.ino}:${s.mtimeMs}:${s.size}`;
}

export function getDb(): Database.Database {
  ruta ??= resolverDbPath();
  let ahora = huella;
  try {
    ahora = huellaDe(ruta);
  } catch (e) {
    // Sin archivo no hay nada nuevo que abrir; con una conexión abierta se sigue.
    if (!db) throw e;
  }
  if (!db || ahora !== huella) {
    const anterior = db;
    db = new Database(ruta, { readonly: true, fileMustExist: true });
    huella = ahora;
    if (anterior) setTimeout(() => anterior.close(), CIERRE_DE_LA_ANTERIOR_MS).unref();
  }
  return db;
}
