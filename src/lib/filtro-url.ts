"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { conAlternado, esFiltroMultiple, listaAUrl, listaDeUrl } from "@/lib/filtro-lista";

/**
 * Todos los filtros del tablero, con la misma mecánica.
 *
 * POR QUÉ EXISTE ESTE HOOK. Los filtros viven en la URL (así son
 * compartibles, sobreviven al refresh y el Server Component vuelve a
 * consultar la base). El problema es que la URL recién cambia cuando ese
 * Server Component termina de consultar y vuelve: medio segundo largo en
 * Operación. Y como cada control leía su valor de la URL, en ese medio
 * segundo seguía mostrando el valor viejo. El reclamo, textual, fue que los
 * filtros «no se quedan quietos»: elegías HAVAL y el desplegable volvía solo
 * a «Todos». El filtro SÍ se aplicaba; no se veía aplicado.
 *
 * `tentativo` guarda lo que se acaba de elegir y manda sobre la URL hasta que
 * la URL trae lo mismo. El `useTransition` da el pendiente para poder mostrar
 * que está trabajando.
 *
 * Estaba resuelto en dos componentes y roto en otros siete —los selectores de
 * año, fuente y dimensión, y los tres gráficos que filtran al hacer clic—.
 * Por eso vive acá: un solo lugar donde arreglarlo.
 */
/** Parámetros de la URL que NO son filtros: «Quitar filtros» no los cuenta
 *  ni los borra. `vista` es la pestaña de las pantallas que se parten en
 *  varias (ver dashboard/selector-vista.tsx). */
const NO_SON_FILTROS = ["vista"] as const;

export function useFiltroUrl() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();

  const [tentativo, setTentativo] = React.useState<Record<string, string | null>>({});
  const [pendiente, iniciar] = React.useTransition();

  const clave = sp.toString();
  React.useEffect(() => {
    setTentativo((t) => {
      // Solo se sueltan las claves que la URL ya alcanzó. Si alguien mueve dos
      // filtros seguidos, la vuelta del primero no puede borrar la elección
      // del segundo, que todavía está viajando.
      const quedan: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(t)) {
        if (sp.get(k) !== v) quedan[k] = v;
      }
      return Object.keys(quedan).length === Object.keys(t).length ? t : quedan;
    });
    // `clave` es la URL serializada: cambia exactamente cuando hay que revisar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave]);

  /** El valor del filtro contando el clic que todavía viaja. */
  const leer = React.useCallback(
    (param: string): string | null =>
      param in tentativo ? tentativo[param] : sp.get(param),
    [tentativo, sp]
  );

  /** Igual que `leer`, para los filtros numéricos. */
  const leerNum = React.useCallback(
    (param: string, porDefecto: number): number => Number(leer(param)) || porDefecto,
    [leer]
  );

  /**
   * Escribe los cambios en la URL. `null` y `"todos"` borran el parámetro:
   * una URL sin el parámetro es «sin filtrar», y dejar `marca=todos` escrito
   * ensucia el enlace que después alguien comparte.
   */
  const setParams = React.useCallback(
    (cambios: Record<string, string | number | null>) => {
      const p = new URLSearchParams(sp.toString());
      const recien: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(cambios)) {
        if (v === null || v === "todos") {
          p.delete(k);
          recien[k] = null;
        } else {
          p.set(k, String(v));
          recien[k] = String(v);
        }
      }
      setTentativo((t) => ({ ...t, ...recien }));
      iniciar(() => {
        const q = p.toString();
        router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
      });
    },
    [pathname, router, sp]
  );

  /** Los valores de un filtro de varios (marca, segmento, tecnología), contando
   *  el clic que todavía viaja. `[]` es «Todos». */
  const leerLista = React.useCallback(
    (param: string): string[] => {
      const valor = leer(param);
      // Solo marca, segmento y tecnología viajan como lista: un modelo o una
      // versión puede llevar una coma en el nombre y no se parte.
      if (!esFiltroMultiple(param)) return valor && valor !== "todos" ? [valor] : [];
      return listaDeUrl(valor) ?? [];
    },
    [leer]
  );

  /** Pone o quita un valor. Es lo que hacen las barras de los gráficos, los
   *  recuadros del Panorama y las celdas del ranking.
   *
   *  En los filtros de varios valores (marca, segmento, tecnología) alterna la
   *  PERTENENCIA: el primer clic lo pone, otro clic en otra marca la suma, y un
   *  clic en una que ya está la saca. Desde «Todos» el primer clic da lo mismo
   *  que antes (esa marca sola). En los demás, si ya está puesto ese mismo, lo
   *  saca; si no, lo reemplaza. */
  const alternar = React.useCallback(
    (param: string, valor: string) => {
      if (esFiltroMultiple(param)) {
        setParams({ [param]: listaAUrl(conAlternado(leerLista(param), valor)) });
        return;
      }
      setParams({ [param]: leer(param) === valor ? null : valor });
    },
    [leer, leerLista, setParams]
  );

  /** Vuelve a la pantalla sin ningún filtro. La pestaña elegida se queda:
   *  no es un filtro, es en qué parte de la pantalla está uno. */
  const limpiar = React.useCallback(() => {
    setTentativo({});
    const p = new URLSearchParams();
    for (const k of NO_SON_FILTROS) {
      const v = sp.get(k);
      if (v !== null) p.set(k, v);
    }
    const q = p.toString();
    iniciar(() => router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false }));
  }, [pathname, router, sp]);

  /** Cuántos filtros hay puestos, contando los que todavía viajan. */
  const puestos = React.useMemo(() => {
    const claves = new Set([...sp.keys()]);
    for (const [k, v] of Object.entries(tentativo)) {
      if (v === null) claves.delete(k);
      else claves.add(k);
    }
    for (const k of NO_SON_FILTROS) claves.delete(k);
    return [...claves];
  }, [sp, tentativo]);

  return { leer, leerLista, leerNum, setParams, alternar, limpiar, puestos, pendiente };
}
