/**
 * Filtros de VARIOS valores: marca, segmento y tecnología.
 *
 * Nace del desplegable de casillas de presentacion.santarosa (elegís varias
 * marcas a la vez, cada opción dice cuántas unidades tiene, hay «Todos» y
 * «Ninguno»). En la URL viajan en un solo parámetro, separados por coma:
 * `?marca=TOYOTA,KIA`. Ningún valor de CADAM lleva coma (se comprobó contra las
 * 111 marcas, los 8 segmentos y las 6 tecnologías), así que no hace falta
 * escapar. Un parámetro repetido (`?marca=A&marca=B`) también se entiende.
 *
 * Una lista VACÍA es lo mismo que «sin filtro» («Todos»): por eso `listaDeUrl`
 * devuelve `undefined` y no `[]`, y todo el que pregunte «¿hay filtro?» lo hace
 * con `hay()`, nunca con la verdad de un arreglo (un `[]` es verdadero y
 * filtraría a nada).
 *
 * Este archivo no importa nada del servidor: lo usan las consultas, las
 * pantallas y los componentes de cliente.
 */

/** Una opción de un desplegable de filtro. */
export interface OpcionFiltroValor {
  /** Lo que viaja a la URL. */
  valor: string;
  /** Lo que se lee. */
  label: string;
  /** Unidades de esta opción en el período, con los OTROS filtros puestos. */
  conteo?: number;
}

/** Los filtros del tablero que aceptan varios valores. */
export const FILTROS_MULTIPLES = ["marca", "segmento", "tecnologia"] as const;
export type FiltroMultiple = (typeof FILTROS_MULTIPLES)[number];

export function esFiltroMultiple(param: string): param is FiltroMultiple {
  return (FILTROS_MULTIPLES as readonly string[]).includes(param);
}

/**
 * «TOYOTA,KIA» → ["TOYOTA", "KIA"]. Sin duplicados, en el orden en que vienen.
 * `undefined` si no queda ningún valor (vacío, «todos» o solo comas).
 */
export function listaDeUrl(valor: string | readonly string[] | null | undefined): string[] | undefined {
  if (valor === null || valor === undefined) return undefined;
  const crudo = typeof valor === "string" ? [valor] : valor;
  const vistos = new Set<string>();
  const lista: string[] = [];
  for (const parte of crudo.flatMap((s) => s.split(","))) {
    const v = parte.trim();
    if (!v || v === "todos" || vistos.has(v)) continue;
    vistos.add(v);
    lista.push(v);
  }
  return lista.length ? lista : undefined;
}

/** ["TOYOTA", "KIA"] → «TOYOTA,KIA»; `null` si no hay nada (el parámetro se borra). */
export function listaAUrl(valores: readonly string[] | null | undefined): string | null {
  return valores && valores.length ? valores.join(",") : null;
}

/** ¿Hay algo elegido? (`undefined` y `[]` son «Todos».) */
export function hay<T>(lista: readonly T[] | null | undefined): lista is readonly [T, ...T[]] {
  return !!lista && lista.length > 0;
}

/** El único valor elegido, o `undefined` si no hay ninguno o hay varios. Para lo
 *  que solo tiene sentido con UNA marca (el portafolio, «Filtrar por Jetour»). */
export function unica<T>(lista: readonly T[] | null | undefined): T | undefined {
  return lista && lista.length === 1 ? lista[0] : undefined;
}

/** Pone el valor si no está y lo saca si está (el clic sobre una casilla). */
export function conAlternado(lista: readonly string[] | null | undefined, valor: string): string[] {
  const actual = lista ?? [];
  return actual.includes(valor) ? actual.filter((v) => v !== valor) : [...actual, valor];
}

/**
 * Las mismas marcas, sin importar el orden: «A,B» y «B,A» son el mismo filtro.
 * Para saber si dos listas dicen lo mismo (el chip de un gráfico que ya está
 * puesto, la URL que todavía viaja…).
 */
export function mismaLista(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v) => y.includes(v));
}

/** El fragmento SQL de un filtro de lista: `col = ?` si es uno, `col IN (?,?)` si son varios. */
export function condicionLista(columna: string, valores: readonly string[]): { sql: string; args: string[] } {
  return valores.length === 1
    ? { sql: `${columna} = ?`, args: [valores[0]] }
    : { sql: `${columna} IN (${valores.map(() => "?").join(",")})`, args: [...valores] };
}
