/* i18n-ignore-file — capa de datos: arma las opciones de los filtros desde la base; no tiene frases de pantalla
   (los rótulos los pone quien llama, con nombreDeSegmento y compañía). */
import type { OpcionFiltroValor } from "../filtro-lista";
import { getPorDimension, type Filtro, type Fuente } from "./mercado";

/**
 * Las opciones de un filtro de varios valores, cada una con sus unidades.
 *
 * El conteo de cada opción respeta el período y los OTROS filtros, no el propio
 * (eso ya lo hace `getPorDimension`: ignora el filtro de su dimensión). Así,
 * con «SUV» elegido el desplegable de marcas muestra cuánto tiene cada marca
 * EN SUV, y al elegir una marca dejan de aparecer los segmentos donde no
 * matriculó nada. Es el comportamiento de presentacion.santarosa.
 *
 * Las opciones sin unidades se esconden, salvo las que ya están elegidas: hay
 * que poder desmarcarlas. Van de más a menos unidades, o en el `orden` que se
 * pase (las tecnologías tienen el suyo: ICE, MHEV, HEV, PHEV, REEV, EV).
 */
export function opcionesConConteo(
  fuente: Fuente,
  dimension: "marca" | "segmento" | "tecnologia",
  f: Filtro,
  etiquetar: (valor: string) => string = (v) => v,
  orden?: readonly string[]
): OpcionFiltroValor[] {
  const filas = getPorDimension(fuente, dimension, f);
  if (orden) filas.sort((a, b) => orden.indexOf(a.valor) - orden.indexOf(b.valor));
  const salida: OpcionFiltroValor[] = filas.map((r) => ({
    valor: r.valor,
    label: etiquetar(r.valor),
    conteo: r.unidades,
  }));
  const vistos = new Set(filas.map((r) => r.valor));
  for (const v of f[dimension] ?? []) {
    if (!vistos.has(v)) salida.push({ valor: v, label: etiquetar(v), conteo: 0 });
  }
  return salida;
}
