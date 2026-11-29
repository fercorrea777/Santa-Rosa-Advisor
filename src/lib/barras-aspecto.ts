/**
 * La forma de las barras según el aspecto (DESIGN.md, «Dos aspectos»).
 *
 * En «Tarjetas» las barras no apiladas van en píldora (zrender recorta el radio a
 * la mitad del ancho, así que 999 siempre da la píldora). Una pila con cada tramo
 * redondeado se ve rota: no se toca. En Clásico cada barra vuelve al radio que
 * pidió su gráfico, y la que no pidió ninguno lo dice con 0, porque
 * echarts-for-react mezcla las opciones y la píldora quedaría puesta al cambiar.
 * Módulo sin dependencias: se prueba solo con `node --test`.
 */
type Serie = { type?: string; stack?: unknown; itemStyle?: Record<string, unknown> };

export function conBarrasSegunAspecto<T extends { series?: unknown }>(opcion: T, enPildora: boolean): T {
  const series = opcion?.series;
  if (!series) return opcion;
  const ajustar = (s: Serie) =>
    s?.type === "bar" && !s.stack
      ? { ...s, itemStyle: { ...s.itemStyle, borderRadius: enPildora ? 999 : (s.itemStyle?.borderRadius ?? 0) } }
      : s;
  return { ...opcion, series: Array.isArray(series) ? (series as Serie[]).map(ajustar) : ajustar(series as Serie) };
}
