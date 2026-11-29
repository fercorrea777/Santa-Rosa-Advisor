import { crearLote, latidoProcesador, listarLotes } from "@/lib/cargas/almacen";
import { adminDeCargas, dirCargas, json, respuestaDeError } from "@/lib/cargas/puerta";
import { getI18n } from "@/lib/i18n/servidor";

/**
 * La carga web de CADAM.
 *
 *   GET   las últimas cargas y la señal de vida del procesador del servidor.
 *   POST  empieza una carga nueva (vacía).
 *
 * La app solo guarda archivos y pedidos: procesa el servidor (ver
 * lib/cargas/almacen.ts).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { t } = await getI18n();
  const persona = await adminDeCargas(request, t);
  if (persona instanceof Response) return persona;
  try {
    const dir = dirCargas();
    const [lotes, latido] = await Promise.all([listarLotes(dir, 10), latidoProcesador(dir)]);
    return json({ lotes, latido });
  } catch (e) {
    return respuestaDeError(e, t);
  }
}

export async function POST(request: Request) {
  const { t } = await getI18n();
  const persona = await adminDeCargas(request, t);
  if (persona instanceof Response) return persona;
  try {
    return json({ lote: await crearLote(dirCargas(), persona) }, 201);
  } catch (e) {
    return respuestaDeError(e, t);
  }
}
