import { latidoProcesador, leerLote } from "@/lib/cargas/almacen";
import { adminDeCargas, dirCargas, json, respuestaDeError } from "@/lib/cargas/puerta";
import { getI18n } from "@/lib/i18n/servidor";

/** El estado de una carga: la pantalla lo consulta mientras el servidor trabaja. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { t } = await getI18n();
  const persona = await adminDeCargas(request, t);
  if (persona instanceof Response) return persona;
  try {
    const dir = dirCargas();
    const { id } = await params;
    const [lote, latido] = await Promise.all([leerLote(dir, id), latidoProcesador(dir)]);
    return json({ lote, latido });
  } catch (e) {
    return respuestaDeError(e, t);
  }
}
