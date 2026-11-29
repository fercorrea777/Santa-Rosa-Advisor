import { pedir, type Accion } from "@/lib/cargas/almacen";
import { adminDeCargas, dirCargas, json, respuestaDeError } from "@/lib/cargas/puerta";
import { getI18n } from "@/lib/i18n/servidor";
import { leerCuerpo } from "@/lib/peticiones";

/**
 * Lo que se le pide al procesador: revisar, publicar, deshacer o descartar.
 * Publicar con diferencias grandes exige `confirmado: true`.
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
  try {
    const crudo = await leerCuerpo(request, 1024);
    const cuerpo = JSON.parse(new TextDecoder().decode(crudo ?? new Uint8Array()));
    accion = cuerpo?.accion;
    confirmado = cuerpo?.confirmado === true;
  } catch {
    accion = null;
  }
  if (!ACCIONES.includes(accion as Accion)) return json({ error: t("Pedido inválido.") }, 400);
  try {
    const { id } = await params;
    return json({ lote: await pedir(dirCargas(), id, accion as Accion, persona, { confirmado }) });
  } catch (e) {
    return respuestaDeError(e, t);
  }
}
