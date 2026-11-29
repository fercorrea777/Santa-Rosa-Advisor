/**
 * Lo que la app guarda cuando alguien sube los Excel de CADAM, y lo que lee de vuelta.
 *
 * LA APP NO PROCESA NADA. Deja los archivos y el pedido en `cargas/` del volumen
 * de datos, y el procesador del servidor (CADAM/scripts/cadam/cargas.py, en un
 * contenedor Python sin red) ingesta sobre una copia, publica y escribe cómo
 * quedó. Cada archivo lo escribe un solo lado, así no hay dos escritores sobre
 * lo mismo:
 *
 *   lotes/<id>/lote.json      la app: quién la creó y qué archivos tiene
 *   lotes/<id>/archivos/      la app: los Excel, con nombres propios (01.xlsx…)
 *   lotes/<id>/pedido.json    la app: el último pedido, numerado
 *   lotes/<id>/estado.json    el procesador: cómo quedó
 *
 * En producción la app corre como root y el procesador como el usuario del
 * servidor: lo que la app crea se le entrega al dueño del volumen, para que el
 * procesador pueda escribir adentro. Como ese otro lado abre archivos de afuera,
 * la app NUNCA sigue un enlace: lee sin seguirlos, comprueba cada carpeta y crea
 * los archivos solo si no existen.
 *
 * Sin dependencias del resto de la app: se prueba solo, con
 * `node --test scripts/tests/almacen-cargas.test.mjs`.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/** Debajo de los 10 MB que Next deja pasar cuando hay proxy.ts: por encima, el
 *  cuerpo llegaría cortado sin avisar. */
export const MAX_BYTES_ARCHIVO = 9 * 1024 * 1024;
export const MAX_ARCHIVOS = 12;
export const ID_LOTE = /^\d{8}-\d{6}-[a-z0-9]{6}$/;
const NOMBRE_GUARDADO = /^\d{2}\.xlsx$/;
/** Un borrador que nunca se mandó a revisar se borra a la semana. */
const DIAS_BORRADOR = 7;

export type Accion = "revisar" | "publicar" | "deshacer" | "descartar";
export type EstadoLote =
  | "borrador" | "en_cola" | "procesando" | "para_revisar" | "bloqueada"
  | "publicada" | "deshecha" | "descartada" | "error";

export interface Persona {
  id: number;
  nombre: string;
  email: string;
}
export interface ArchivoLote {
  guardado: string;
  nombre: string;
  bytes: number;
  sha256: string;
}
export interface Lote {
  id: string;
  creado_en: string;
  creado_por: Persona;
  /** Sube con cada archivo que se agrega o se saca: una revisión vale solo para
   *  la versión que se revisó. */
  version: number;
  archivos: ArchivoLote[];
}
export interface Pedido {
  n: number;
  accion: Accion;
  por: Persona;
  en: string;
  version: number;
  /** Al publicar: la revisión que la persona vio (trabajo_sha256). */
  revision?: string;
}

/** Un bloqueo o algo a confirmar, como lo escribe el procesador: el código y los
 *  datos sirven para mostrarlo en el idioma de la pantalla. */
export interface Aviso {
  codigo: string;
  texto: string;
  datos?: Record<string, unknown>;
}
export interface FuenteRevisada {
  clave: string;
  anio: string | null;
  antes: { hasta: string | null; anio: number };
  despues: { hasta: string | null; anio: number };
  nuevos: [string, number][];
  cambios: [string, number, number][];
  perdidos: [string, number][];
}
export interface Revision {
  /** Huella de la copia ya ingestada: es lo que se publica. */
  trabajo_sha256?: string | null;
  periodo: string | null;
  periodo_actual: string | null;
  revisado_en: string;
  archivos: { tipo: string; nombre: string; origen: "subido" | "anterior"; hasta: string | null }[];
  fuentes: FuenteRevisada[];
  avisos: { categoria: string; texto: string; n: number }[];
  bloqueos: Aviso[];
  confirmar: Aviso[];
}
export interface Procesado {
  estado?: EstadoLote;
  pedido_atendido?: number;
  actualizado_en?: string;
  accion?: Accion;
  codigo?: string;
  mensaje?: string;
  datos?: Record<string, unknown>;
  revision?: Revision | null;
  publicacion?: { publicado_en: string; periodo: string } | null;
  deshecho?: { deshecho_en: string } | null;
  publicado_por?: { nombre: string } | null;
  deshecho_por?: { nombre: string } | null;
}
export interface VistaLote extends Lote {
  estado: EstadoLote;
  pedido: Pedido | null;
  procesador: Procesado;
}

export class ErrorCargaWeb extends Error {
  readonly codigo: string;
  readonly estadoHttp: number;
  readonly datos: Record<string, string | number>;
  constructor(codigo: string, estadoHttp: number, datos: Record<string, string | number> = {}) {
    super(codigo);
    this.name = "ErrorCargaWeb";
    this.codigo = codigo;
    this.estadoHttp = estadoHttp;
    this.datos = datos;
  }
}

// --- disco ------------------------------------------------------------------

const MAX_BYTES_JSON = 4 * 1024 * 1024;

async function leerJson<T>(ruta: string): Promise<T | null> {
  let archivo: fs.FileHandle | null = null;
  try {
    archivo = await fs.open(ruta, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await archivo.stat();
    if (!info.isFile() || info.size > MAX_BYTES_JSON) return null;
    return JSON.parse(await archivo.readFile("utf8")) as T;
  } catch {
    return null;
  } finally {
    await archivo?.close();
  }
}

/** Cada carpeta desde el volumen hasta `ruta` es una carpeta de verdad (o
 *  todavía no existe): un enlace ahí haría escribir o borrar afuera. */
async function exigirCarpetas(raiz: string, ruta: string): Promise<void> {
  let actual = raiz;
  for (const parte of path.relative(raiz, ruta).split(path.sep).filter(Boolean)) {
    actual = path.join(actual, parte);
    let info;
    try {
      info = await fs.lstat(actual);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    if (!info.isDirectory()) throw new ErrorCargaWeb("enlace", 500);
  }
}

/** Que lo creado sea del dueño del volumen de datos (el procesador corre como él).
 *  Fuera del servidor (sin ser root) no hace nada. */
async function entregar(ruta: string, referencia: string): Promise<void> {
  try {
    const dueno = await fs.stat(referencia);
    await fs.lchown(ruta, dueno.uid, dueno.gid);
  } catch {
    // Sin permiso para cambiar de dueño: queda como está.
  }
}

async function crearCarpeta(ruta: string, referencia: string): Promise<void> {
  await exigirCarpetas(referencia, ruta);
  await fs.mkdir(ruta, { recursive: true });
  await exigirCarpetas(referencia, ruta);
  await entregar(ruta, referencia);
}

/** Atómico: el procesador puede estar leyendo en este mismo momento. */
async function escribirJson(ruta: string, valor: unknown, referencia: string): Promise<void> {
  await exigirCarpetas(referencia, path.dirname(ruta));
  const temporal = `${ruta}.${randomBytes(8).toString("hex")}.nuevo`;
  await fs.writeFile(temporal, JSON.stringify(valor, null, 1), { encoding: "utf8", flag: "wx" });
  await entregar(temporal, referencia);
  await fs.rename(temporal, ruta);
}

const volumen = (dir: string) => path.dirname(dir);

function rutaLote(dir: string, id: string): string {
  if (!ID_LOTE.test(id)) throw new ErrorCargaWeb("no_existe", 404);
  return path.join(dir, "lotes", id);
}

// Una operación por carga a la vez (dos archivos que suben juntos no se pisan el
// lote.json). En globalThis: cada ruta de Next compila su copia del módulo.
const global_ = globalThis as unknown as { candadosCargas?: Map<string, Promise<unknown>> };
const candados = (global_.candadosCargas ??= new Map());

async function conCandado<T>(clave: string, trabajo: () => Promise<T>): Promise<T> {
  const anterior = candados.get(clave) ?? Promise.resolve();
  const mio = anterior.catch(() => {}).then(trabajo);
  candados.set(clave, mio);
  try {
    return await mio;
  } finally {
    if (candados.get(clave) === mio) candados.delete(clave);
  }
}

// --- leer -------------------------------------------------------------------

function vista(lote: Lote, pedido: Pedido | null, procesado: Procesado): VistaLote {
  const pendiente = !!pedido && pedido.n > (procesado.pedido_atendido ?? 0);
  let estado: EstadoLote = pendiente
    ? procesado.estado === "procesando" ? "procesando" : "en_cola"
    : procesado.estado ?? "borrador";
  // Si los archivos cambiaron desde el último pedido, la revisión ya no vale.
  if (!pendiente && pedido && pedido.version !== lote.version && ["para_revisar", "bloqueada", "error"].includes(estado)) {
    estado = "borrador";
  }
  return { ...lote, estado, pedido, procesador: procesado };
}

export async function leerLote(dir: string, id: string): Promise<VistaLote> {
  const carpeta = rutaLote(dir, id);
  await exigirCarpetas(volumen(dir), carpeta);
  const lote = await leerJson<Lote>(path.join(carpeta, "lote.json"));
  if (!lote) throw new ErrorCargaWeb("no_existe", 404);
  const [pedido, procesado] = await Promise.all([
    leerJson<Pedido>(path.join(carpeta, "pedido.json")),
    leerJson<Procesado>(path.join(carpeta, "estado.json")),
  ]);
  return vista(lote, pedido, procesado ?? {});
}

async function idsDeLotes(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(path.join(dir, "lotes"))).filter((n) => ID_LOTE.test(n)).sort().reverse();
  } catch {
    return [];
  }
}

export async function listarLotes(dir: string, limite = 20): Promise<VistaLote[]> {
  const ids = (await idsDeLotes(dir)).slice(0, limite);
  const lotes = await Promise.all(ids.map((id) => leerLote(dir, id).catch(() => null)));
  return lotes.filter((l): l is VistaLote => !!l);
}

/** Cuándo fue la última vez que el procesador del servidor dio señales. */
export async function latidoProcesador(dir: string): Promise<string | null> {
  return (await leerJson<{ latido?: string }>(path.join(dir, "procesador.json")))?.latido ?? null;
}

// --- escribir ---------------------------------------------------------------

async function borrarBorradoresViejos(dir: string): Promise<void> {
  const limite = Date.now() - DIAS_BORRADOR * 86_400_000;
  await exigirCarpetas(volumen(dir), path.join(dir, "lotes"));
  for (const lote of await listarLotes(dir, 200)) {
    if (!lote.pedido && !lote.procesador.estado && Date.parse(lote.creado_en) < limite) {
      await fs.rm(rutaLote(dir, lote.id), { recursive: true, force: true });
    }
  }
}

export async function crearLote(dir: string, persona: Persona): Promise<VistaLote> {
  await borrarBorradoresViejos(dir);
  const sello = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const letras = "abcdefghijklmnopqrstuvwxyz0123456789";
  const id = `${sello}-${[...randomBytes(6)].map((b) => letras[b % letras.length]).join("")}`;
  const raiz = volumen(dir);
  await crearCarpeta(dir, raiz);
  await crearCarpeta(path.join(dir, "lotes"), raiz);
  const carpeta = rutaLote(dir, id);
  await crearCarpeta(carpeta, raiz);
  await crearCarpeta(path.join(carpeta, "archivos"), raiz);
  const lote: Lote = {
    id,
    creado_en: new Date().toISOString(),
    creado_por: { id: persona.id, nombre: persona.nombre, email: persona.email },
    version: 0,
    archivos: [],
  };
  await escribirJson(path.join(carpeta, "lote.json"), lote, raiz);
  return leerLote(dir, id);
}

/** Los archivos se tocan mientras la carga está abierta y sin pedido en vuelo. */
function exigirAbierta(lote: VistaLote): void {
  if (lote.estado === "en_cola" || lote.estado === "procesando") throw new ErrorCargaWeb("en_curso", 409);
  if (["publicada", "deshecha", "descartada"].includes(lote.estado)) throw new ErrorCargaWeb("cerrada", 409);
}

function nombreLimpio(nombre: string): string {
  const base = nombre.split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/^\.+/, "").slice(0, 120);
}

/** Un .xlsx es un zip con estas dos entradas. La revisión a fondo (bomba zip
 *  incluida) la hace el procesador, que es el que lo abre. */
function pareceXlsx(datos: Uint8Array): boolean {
  const b = Buffer.from(datos.buffer, datos.byteOffset, datos.byteLength);
  return b.length > 4 && b.readUInt32LE(0) === 0x04034b50 &&
    b.includes("[Content_Types].xml") && b.includes("xl/workbook.xml");
}

async function guardarLote(dir: string, lote: VistaLote, archivos: ArchivoLote[]): Promise<void> {
  const nuevo: Lote = {
    id: lote.id, creado_en: lote.creado_en, creado_por: lote.creado_por, version: lote.version + 1, archivos,
  };
  await escribirJson(path.join(rutaLote(dir, lote.id), "lote.json"), nuevo, volumen(dir));
}

export async function agregarArchivo(dir: string, id: string, nombre: string, datos: Uint8Array): Promise<VistaLote> {
  return conCandado(id, async () => {
    const lote = await leerLote(dir, id);
    exigirAbierta(lote);
    const limpio = nombreLimpio(nombre);
    if (!/\.xlsx$/i.test(limpio)) throw new ErrorCargaWeb("no_es_excel", 415, { archivo: limpio || nombre.slice(0, 80) });
    if (datos.byteLength > MAX_BYTES_ARCHIVO) throw new ErrorCargaWeb("muy_grande", 413, { archivo: limpio });
    if (!pareceXlsx(datos)) throw new ErrorCargaWeb("no_es_excel", 415, { archivo: limpio });
    if (lote.archivos.length >= MAX_ARCHIVOS) throw new ErrorCargaWeb("demasiados", 409, { max: MAX_ARCHIVOS });

    const usados = new Set(lote.archivos.map((a) => Number.parseInt(a.guardado, 10)));
    let n = Math.max(0, ...usados) + 1;
    if (n > 99) n = Array.from({ length: 99 }, (_, i) => i + 1).find((i) => !usados.has(i))!;
    const guardado = `${String(n).padStart(2, "0")}.xlsx`;
    const destino = path.join(rutaLote(dir, id), "archivos", guardado);
    await exigirCarpetas(volumen(dir), path.dirname(destino));
    // Si hay algo con ese nombre (un enlace plantado) se borra a él, no a donde
    // apunta, y el archivo se crea de cero.
    await fs.rm(destino, { force: true });
    await fs.writeFile(destino, datos, { flag: "wx" });
    await entregar(destino, volumen(dir));
    const archivo: ArchivoLote = {
      guardado, nombre: limpio, bytes: datos.byteLength,
      sha256: createHash("sha256").update(datos).digest("hex"),
    };
    await guardarLote(dir, lote, [...lote.archivos, archivo]);
    return leerLote(dir, id);
  });
}

export async function quitarArchivo(dir: string, id: string, guardado: string): Promise<VistaLote> {
  return conCandado(id, async () => {
    const lote = await leerLote(dir, id);
    exigirAbierta(lote);
    if (!NOMBRE_GUARDADO.test(guardado) || !lote.archivos.some((a) => a.guardado === guardado)) {
      throw new ErrorCargaWeb("no_existe", 404);
    }
    await exigirCarpetas(volumen(dir), path.join(rutaLote(dir, id), "archivos"));
    await fs.rm(path.join(rutaLote(dir, id), "archivos", guardado), { force: true });
    await guardarLote(dir, lote, lote.archivos.filter((a) => a.guardado !== guardado));
    return leerLote(dir, id);
  });
}

/** La publicación vigente más nueva: solo esa se puede deshacer (el procesador
 *  además comprueba que la base no haya cambiado después). */
async function ultimaPublicada(dir: string): Promise<string | null> {
  const publicadas = (await listarLotes(dir, 200)).filter((l) => l.estado === "publicada" && l.procesador.publicacion);
  publicadas.sort((a, b) => b.procesador.publicacion!.publicado_en.localeCompare(a.procesador.publicacion!.publicado_en));
  return publicadas[0]?.id ?? null;
}

const ABIERTOS: EstadoLote[] = ["borrador", "para_revisar", "bloqueada", "error"];

export async function pedir(
  dir: string, id: string, accion: Accion, persona: Persona, opciones: { confirmado?: boolean; revision?: string } = {}
): Promise<VistaLote> {
  return conCandado(id, async () => {
    const lote = await leerLote(dir, id);
    if (lote.estado === "en_cola" || lote.estado === "procesando") throw new ErrorCargaWeb("en_curso", 409);
    const permitido =
      accion === "revisar" || accion === "descartar" ? ABIERTOS.includes(lote.estado)
        : accion === "publicar" ? lote.estado === "para_revisar"
          : accion === "deshacer" ? lote.estado === "publicada"
            : false;
    if (!permitido) throw new ErrorCargaWeb("estado", 409);
    if (accion === "revisar" && !lote.archivos.length) throw new ErrorCargaWeb("vacia", 409);
    if (accion === "publicar") {
      // Se publica lo que la persona vio: otra pestaña u otro admin pueden haber revisado de nuevo.
      const vista = lote.procesador.revision?.trabajo_sha256;
      if (!vista || opciones.revision !== vista) throw new ErrorCargaWeb("otra_revision", 409);
      if (lote.procesador.revision?.confirmar?.length && !opciones.confirmado) {
        throw new ErrorCargaWeb("falta_confirmar", 409);
      }
    }
    if (accion === "deshacer" && (await ultimaPublicada(dir)) !== id) throw new ErrorCargaWeb("no_es_la_ultima", 409);

    const pedido: Pedido = {
      n: Math.max(lote.pedido?.n ?? 0, lote.procesador.pedido_atendido ?? 0) + 1,
      accion,
      por: { id: persona.id, nombre: persona.nombre, email: persona.email },
      en: new Date().toISOString(),
      version: lote.version,
      ...(accion === "publicar" ? { revision: opciones.revision } : {}),
    };
    await escribirJson(path.join(rutaLote(dir, id), "pedido.json"), pedido, volumen(dir));
    return leerLote(dir, id);
  });
}
