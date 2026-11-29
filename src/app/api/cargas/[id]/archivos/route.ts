import { agregarArchivo, MAX_BYTES_ARCHIVO, quitarArchivo } from "@/lib/cargas/almacen";
import { adminDeCargas, dirCargas, json, respuestaDeError } from "@/lib/cargas/puerta";
import { getI18n } from "@/lib/i18n/servidor";
import { leerCuerpo } from "@/lib/peticiones";

/**
 * Los archivos de una carga.
 *
 *   PUT    ?nombre=base%20importacion.xlsx   el cuerpo es el Excel (uno por pedido).
 *   DELETE ?guardado=01.xlsx                 saca uno.
 *
 * Uno por pedido y de hasta 9 MB: con proxy.ts, Next corta en silencio los
 * cuerpos de más de 10 MB.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Contexto = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Contexto) {
  const { t } = await getI18n();
  const persona = await adminDeCargas(request, t);
  if (persona instanceof Response) return persona;
  const nombre = new URL(request.url).searchParams.get("nombre")?.slice(0, 200) ?? "";
  const datos = await leerCuerpo(request, MAX_BYTES_ARCHIVO);
  if (!datos) return json({ error: t("«{archivo}» pesa demasiado: el máximo es 9 MB.", { archivo: nombre }) }, 413);
  try {
    const { id } = await params;
    return json({ lote: await agregarArchivo(dirCargas(), id, nombre, datos) });
  } catch (e) {
    return respuestaDeError(e, t);
  }
}

export async function DELETE(request: Request, { params }: Contexto) {
  const { t } = await getI18n();
  const persona = await adminDeCargas(request, t);
  if (persona instanceof Response) return persona;
  const guardado = new URL(request.url).searchParams.get("guardado") ?? "";
  try {
    const { id } = await params;
    return json({ lote: await quitarArchivo(dirCargas(), id, guardado) });
  } catch (e) {
    return respuestaDeError(e, t);
  }
}
