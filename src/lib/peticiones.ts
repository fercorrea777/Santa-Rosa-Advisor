/** Controles comunes de las rutas que escriben (foto de perfil, carga de CADAM). */

/** Un POST/PUT/DELETE que viene de otro sitio no es nuestro. La cookie ya es
 *  SameSite=Lax (no viaja en peticiones cruzadas), esto es el segundo cerrojo. */
export function esDelMismoOrigen(request: Request): boolean {
  const sitio = request.headers.get("sec-fetch-site");
  if (sitio && sitio !== "same-origin" && sitio !== "none") return false;
  const origen = request.headers.get("origin");
  if (!origen) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origen).host === host;
  } catch {
    return false;
  }
}

/** Lee el cuerpo cortando apenas pasa del tope, sin cargar a memoria un
 *  archivo enorme. null = se pasó. */
export async function leerCuerpo(request: Request, max: number): Promise<Uint8Array | null> {
  const declarado = Number(request.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > max) return null;
  const lector = request.body?.getReader();
  if (!lector) return new Uint8Array(0);
  const trozos: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await lector.cancel();
      return null;
    }
    trozos.push(value);
  }
  const todo = new Uint8Array(total);
  let desde = 0;
  for (const t of trozos) {
    todo.set(t, desde);
    desde += t.byteLength;
  }
  return todo;
}
