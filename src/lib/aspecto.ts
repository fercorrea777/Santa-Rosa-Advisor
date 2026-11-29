/**
 * El aspecto del marco (DESIGN.md, «Dos aspectos»): «tarjetas», el de
 * Presupuesto y el que se abre por defecto, o «clasico», el de antes.
 *
 * Es una cookie y no localStorage para que el SERVIDOR escriba
 * `<html data-aspecto>` antes de pintar: sin parpadeo. Es un ATRIBUTO y no una
 * clase porque next-themes pone `dark` en la clase desde el navegador: si el
 * aspecto viviera ahí, el siguiente `router.refresh()` reescribiría la clase y
 * apagaría el modo oscuro. Módulo sin dependencias: lo leen el layout
 * (servidor), el selector (cliente) y su prueba (`node --test`).
 */
export const ASPECTOS = ["tarjetas", "clasico"] as const;
export type Aspecto = (typeof ASPECTOS)[number];

export const COOKIE_ASPECTO = "advisor_aspecto";
export const ASPECTO_POR_DEFECTO: Aspecto = "tarjetas";

export function esAspecto(v: unknown): v is Aspecto {
  return typeof v === "string" && (ASPECTOS as readonly string[]).includes(v);
}

/** El aspecto a dibujar. Embebido manda el tablero de afuera: Clásico. */
export function leerAspecto(cookie: string | undefined, { embebido = false } = {}): Aspecto {
  if (embebido) return "clasico";
  return esAspecto(cookie) ? cookie : ASPECTO_POR_DEFECTO;
}
