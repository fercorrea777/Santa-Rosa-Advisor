import { registrarEvento } from "@/lib/auth/usuarios";
import { ipDe } from "@/lib/auth/freno";
import { pedir, type Accion } from "@/lib/cargas/almacen";
import { adminDeCargas, dirCargas, json, respuestaDeError } from "@/lib/cargas/puerta";
import { getI18n } from "@/lib/i18n/servidor";
import { leerCuerpo } from "@/lib/peticiones";

/**
 * Lo que se le pide al procesador: revisar, publicar, deshacer o descartar.
 * Publicar nombra la revisión que se vio y, con diferencias grandes, exige
 * `confirmado: true`. Publicar y deshacer quedan en la auditoría de accesos
 * (y el procesador anota el resultado en cargas/historial.jsonl).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACCIONES: Accion[] = ["revisar", "publicar", "deshacer", "descartar"];

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { t } = await getI18n();
  const persona = await adminDeCargas(request, t);
  if (persona instanceof Response) return persona;
  let accion: unknown;
  let confirmado = false;
  let revision: string | undefined;
  try {
    const crudo = await leerCuerpo(request, 1024);
    const cuerpo = JSON.parse(new TextDecoder().decode(crudo ?? new Uint8Array()));
    accion = cuerpo?.accion;
    confirmado = cuerpo?.confirmado === true;
    revision = typeof cuerpo?.revision === "string" ? cuerpo.revision.slice(0, 80) : undefined;
  } catch {
    accion = null;
  }
  if (!ACCIONES.includes(accion as Accion)) return json({ error: t("Pedido inválido.") }, 400);
  try {
    const { id } = await params;
    const lote = await pedir(dirCargas(), id, accion as Accion, persona, { confirmado, revision });
    if (accion === "publicar" || accion === "deshacer") {
      const hasta = lote.procesador.publicacion?.periodo ?? lote.procesador.revision?.periodo;
      await registrarEvento(accion === "publicar" ? "carga_publicar" : "carga_deshacer", {
        correo: persona.email,
        usuarioId: persona.id,
        ip: ipDe(request.headers),
        detalle: hasta ? `carga ${id} · hasta ${hasta}` : `carga ${id}`, // i18n-ignore (dato de la auditoría)
      });
    }
    return json({ lote });
  } catch (e) {
    return respuestaDeError(e, t);
  }
}
