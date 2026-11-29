/**
 * La puerta de las rutas de la carga web de CADAM (/api/cargas).
 *
 * Publicar cambia los datos que ve todo el tablero, así que solo entra un
 * ADMINISTRADOR CON CUENTA PROPIA: la clave de emergencia no dice quién es y cada
 * publicación tiene que tener nombre. proxy.ts ya pide sesión de admin; acá se
 * repite a propósito, se comprueba que la cuenta siga viva, que el pedido venga
 * de esta misma app y se frena el que insiste de más.
 */
import path from "node:path";
import { cookies } from "next/headers";
import { anotarFallo, bloqueadoPor } from "@/lib/auth/freno";
import { leerSesion, NOMBRE_COOKIE } from "@/lib/auth/sesion";
import { getUsuario, type Usuario } from "@/lib/auth/usuarios";
import { vigenciaDe } from "@/lib/auth/vigencia";
import { resolverDbPath } from "@/lib/cadam/db";
import { ErrorCargaWeb, type Persona } from "@/lib/cargas/almacen";
import { esDelMismoOrigen } from "@/lib/peticiones";
import type { T } from "@/lib/i18n/traducir";

/** Al lado de la base publicada (en producción, /datos/cargas). */
export function dirCargas(): string {
  return process.env.ADVISOR_CARGAS_DIR ?? path.join(path.dirname(resolverDbPath()), "cargas");
}

export function json(cuerpo: unknown, status = 200): Response {
  return Response.json(cuerpo, { status, headers: { "Cache-Control": "no-store" } });
}

/** Doce archivos, un par de arrepentimientos y los pedidos: 150 escrituras
 *  cada diez minutos alcanzan de sobra. */
const FRENO = { max: 150, esperaMs: 10 * 60_000, ventanaMs: 10 * 60_000 };

/** La cuenta sigue viva, es admin y la sesión no quedó vieja (clave o rol cambiados). */
function cuentaAlDia(usuario: Usuario | null, version: number): usuario is Usuario {
  return !!usuario && usuario.activo && usuario.rol === "admin" && usuario.sesion_version === version;
}

/** Para las pantallas: lo mismo, sin tirar si la base no responde. */
export async function esAdminAlDia(id: number, version: number): Promise<boolean> {
  try {
    return cuentaAlDia(await getUsuario(id), version);
  } catch (e) {
    console.error("cargas: no se pudo comprobar la cuenta:", (e as Error).message);
    return false;
  }
}

/** La persona que puede cargar datos, o la respuesta de error lista. */
export async function adminDeCargas(request: Request, t: T): Promise<Persona | Response> {
  const escribe = request.method !== "GET" && request.method !== "HEAD";
  const clave = process.env.ADVISOR_CLAVE;
  if (!clave) return json({ error: t("La carga de datos necesita que el tablero tenga sesiones.") }, 403);
  const sesion = leerSesion((await cookies()).get(NOMBRE_COOKIE)?.value, clave);
  if (!sesion) return json({ error: t("Sesión requerida.") }, 401);
  if (sesion.rol !== "admin") return json({ error: t("Necesitás rol de administrador.") }, 403);
  if (sesion.tipo !== "usuario") {
    return json({ error: t("Para cargar datos entrá con tu cuenta: el acceso de emergencia no deja registro de quién publica.") }, 403);
  }
  if ((await vigenciaDe(sesion)) === "cortada") return json({ error: t("Sesión requerida.") }, 401);
  if (escribe) {
    if (!esDelMismoOrigen(request)) return json({ error: t("Ese pedido no viene de esta app.") }, 403);
    const freno = `cargas:${sesion.id}`;
    const espera = bloqueadoPor(freno);
    if (espera) return json({ error: t("Demasiados intentos seguidos. Esperá {segundos} segundos.", { segundos: espera }) }, 429);
    anotarFallo(freno, FRENO);
  }
  try {
    const usuario = await getUsuario(sesion.id);
    if (!cuentaAlDia(usuario, sesion.version)) return json({ error: t("Necesitás rol de administrador.") }, 403);
    // El id sale de la sesión firmada (Postgres devuelve los bigint como texto).
    return { id: sesion.id, nombre: usuario.nombre, email: usuario.usuario };
  } catch (e) {
    console.error("cargas: no se pudo leer la cuenta:", (e as Error).message);
    return json({ error: t("No se pudo comprobar tu cuenta. Probá de nuevo en un momento.") }, 503);
  }
}

/** Los errores del almacén, en el idioma de quien pide. */
export function respuestaDeError(e: unknown, t: T): Response {
  if (!(e instanceof ErrorCargaWeb)) {
    console.error("cargas:", e);
    return json({ error: t("No se pudo guardar. Probá de nuevo.") }, 500);
  }
  const { archivo = "", max = "" } = e.datos;
  const mensajes: Record<string, string> = {
    no_existe: t("Esa carga no existe."),
    en_curso: t("Ya hay un pedido en curso: esperá a que termine."),
    cerrada: t("Esta carga ya está cerrada: empezá una nueva."),
    estado: t("Ese paso no se puede hacer ahora. Actualizá la pantalla."),
    vacia: t("Agregá al menos un archivo."),
    no_es_excel: t("«{archivo}» no es un Excel (.xlsx).", { archivo }),
    muy_grande: t("«{archivo}» pesa demasiado: el máximo es 9 MB.", { archivo }),
    demasiados: t("Como mucho {max} archivos por carga.", { max }),
    falta_confirmar: t("Antes de publicar, marcá que revisaste las diferencias."),
    no_es_la_ultima: t("Solo se puede deshacer la última publicación."),
    otra_revision: t("La revisión cambió después de que la miraste: revisá de nuevo antes de publicar."),
    enlace: t("Hay algo raro en la carpeta de cargas: avisá a quien administra el tablero."),
  };
  return json({ error: mensajes[e.codigo] ?? t("No se pudo guardar. Probá de nuevo."), codigo: e.codigo }, e.estadoHttp);
}
