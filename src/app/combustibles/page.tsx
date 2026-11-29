import Link from "next/link";
import { Marca } from "@/components/dashboard/logo-marca";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NotaDato, PageHeader } from "@/components/dashboard/page-header";
import { Pagina } from "@/components/movimiento/pagina";
import { FiltroPeriodo } from "@/components/dashboard/filtro-periodo";
import { SelectorFuente } from "@/components/dashboard/selector-fuente";
import { TablaRanking } from "@/components/dashboard/tabla-ranking";
import { SerieAniosChart } from "@/components/charts/serie-anios-chart";
import { DistribucionChart } from "@/components/charts/distribucion-chart";
import { StackedBarChart } from "@/components/charts/stacked-bar-chart";
import { Seccion } from "@/components/dashboard/seccion";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  getCobertura, getPorDimension, getRankingMarcas, getRankingModelos,
  getSerieMensual, GRUPO_TECNOLOGIA, TECNOLOGIAS, type FilaDimension, type Fuente,
} from "@/lib/cadam/mercado";
import {
  getCoberturaCorte, getMarcasPorCombustible, getPorCorte, hayCorte,
} from "@/lib/cadam/cortes";
import {
  getCombustibleImportacion, getCoberturaCombustibleImportacion, getCoberturaNev,
  getMixNevPorAnio, getRankingMarcasNev, getRankingModelosNev, getSerieMensualNev,
  getTecnologiasImportacion, recortarANev, RESTO_NEV,
} from "@/lib/cadam/nev";
import { getMarcasPropiasSet } from "@/lib/cadam/config";
import { opcionesConConteo } from "@/lib/cadam/opciones-filtro";
import { conAlternado, hay, listaAUrl, listaDeUrl } from "@/lib/filtro-lista";
import { serieAAnios } from "@/lib/serie";
import { getI18n } from "@/lib/i18n/servidor";
import { N_ } from "@/lib/i18n/traducir";
import type { I18n } from "@/lib/i18n/crear";
import { filtroDesdeUrl, type SearchParams } from "@/lib/periodo";
import { cn } from "@/lib/utils";

/** Las tecnologías que el archivo NEV de importación distingue. */
const TECNOLOGIAS_NEV = ["HEV", "PHEV", "EV"];

/** Los combustibles que manda CADAM (en mayúsculas y sin tilde). Son datos: el valor crudo sigue siendo la clave y el
 *  castellano los muestra tal cual; el inglés los traduce al mostrarlos (combustibleVisible). */
const COMBUSTIBLES: readonly string[] = [
  N_("NAFTA"), N_("GASOIL"), N_("DIESEL"), N_("FLEX"), N_("HIBRIDO"), N_("ELECTRICO"), N_("BIODIESEL"), N_("NO DEFINIDO"),
];

export default async function CombustiblesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const i18n = await getI18n();
  const { t, tr, fmt } = i18n;
  const { formatPct, formatPuntosPct, formatUnidades, etiquetaPeriodo, mesCorto, etiquetaCorte, etiquetaCortes, nombreDeSegmento } = fmt;
  /** Lo que se LEE de un combustible y de la tecnología «por diferencia»: el valor crudo sigue siendo la clave. */
  const combustibleVisible = (c: string) => (COMBUSTIBLES.includes(c) ? t(c) : c);
  const tecnologiaVisible = (v: string) => (v === RESTO_NEV ? t(RESTO_NEV) : v);
  const cobertura = getCobertura();
  // Dos fuentes (pedido de Fernando, 15/09/2026: "que se pueda ver
  // importaciones también"). Matriculación trae la tecnología de cada
  // unidad; importación no, y se arma desde el archivo NEV (EV/HEV/PHEV)
  // y el informe estadístico (combustible). Ver lib/cadam/nev.ts.
  const fuente: Fuente = sp.fuente === "importacion" ? "importacion" : "matriculacion";
  const esImportacion = fuente === "importacion";
  const etiquetaFuente = esImportacion ? t("importaciones") : t("matriculaciones");
  const f = filtroDesdeUrl(sp, cobertura[fuente].ultimo);
  const periodo = etiquetaPeriodo(f.anio, f.mesDesde, f.mesHasta);
  const propias = getMarcasPropiasSet();

  // En importación, todo lo que sea tecnología se mide hasta donde llega el
  // archivo NEV (suele venir un mes atrás del informe de importación).
  const cobNev = getCoberturaNev();
  const fNev = esImportacion ? recortarANev(f) : { ...f, recortado: false };
  const periodoTec = etiquetaPeriodo(fNev.anio, fNev.mesDesde, fNev.mesHasta);

  const tecnologias: FilaDimension[] = esImportacion
    ? getTecnologiasImportacion(fNev)
    : getPorDimension("matriculacion", "tecnologia", f);
  // Orden fijo de la app (ICE -> MHEV -> ... -> EV); el resto por
  // diferencia, al final.
  const orden = new Map(TECNOLOGIAS.map((tec, i) => [tec as string, i]));
  tecnologias.sort((a, b) => (orden.get(a.valor) ?? 99) - (orden.get(b.valor) ?? 99));

  // Una tecnología se puede abrir (evolución, marcas, modelos) si la fuente
  // la distingue por unidad: en matriculación todas; en importación solo
  // las del archivo NEV — el resto es una resta, no tiene marcas.
  const abrible = (tec: string) => !esImportacion || TECNOLOGIAS_NEV.includes(tec);

  const propiasPorTec = new Map<string, number | null>();
  for (const tec of tecnologias) {
    if (!abrible(tec.valor)) {
      propiasPorTec.set(tec.valor, null);
      continue;
    }
    const marcas = esImportacion
      ? getRankingMarcasNev({ ...fNev, tecnologia: [tec.valor], marca: undefined })
      : getRankingMarcas("matriculacion", { ...f, tecnologia: [tec.valor], marca: undefined });
    const u = marcas.filter((m) => propias.has(m.marca)).reduce((a, m) => a + m.unidades, 0);
    const total = marcas.reduce((a, m) => a + m.unidades, 0);
    propiasPorTec.set(tec.valor, total ? u / total : 0);
  }

  // Serie historica de cada tecnologia: un anio por serie no sirve aca,
  // lo interesante es ver la adopcion a lo largo de los anios.
  const anios = cobertura[fuente].anios;
  const aniosSerie = esImportacion ? cobNev.anios : anios;
  // Las tecnologías elegidas que la fuente distingue por unidad (en importación
  // solo las del archivo NEV). El detalle de abajo vale para el conjunto.
  const abribles = (f.tecnologia ?? []).filter(abrible);
  const seleccionadas = hay(abribles) ? abribles : undefined;
  const seleccionada = seleccionadas ? seleccionadas.map(tecnologiaVisible).join(" + ") : undefined;
  const marcaElegida = hay(f.marca) ? f.marca.join(", ") : "";
  const serie = seleccionadas
    ? serieAAnios(
        esImportacion
          ? getSerieMensualNev(aniosSerie, { tecnologia: seleccionadas, marca: f.marca })
          : getSerieMensual("matriculacion", aniosSerie, { tecnologia: seleccionadas, marca: f.marca }),
        aniosSerie
      )
    : [];
  // Marcas líderes SIN el filtro de marca: al tocar una marca, la tabla de
  // marcas sigue entera (con la elegida resaltada) y la de modelos pasa a
  // ser la composición de esa marca. Pedido de Fernando: "al tildar en las
  // marcas me tire cuál es la composición de los modelos".
  const fTec = { ...fNev, tecnologia: seleccionadas };
  const marcasTec = seleccionadas
    ? esImportacion
      ? getRankingMarcasNev({ ...fTec, marca: undefined })
      : getRankingMarcas("matriculacion", { ...f, marca: undefined })
    : [];
  const modelosTec = seleccionadas
    ? esImportacion
      ? getRankingModelosNev(fTec, 100)
      : getRankingModelos("matriculacion", f, 100)
    : [];

  // Agrupacion opcional, sin perder el detalle.
  const grupos = new Map<string, number>();
  for (const tec of tecnologias) {
    const g = tec.valor === RESTO_NEV ? N_("Combustión") : GRUPO_TECNOLOGIA[tec.valor] ?? "Otras";
    grupos.set(g, (grupos.get(g) ?? 0) + tec.unidades);
  }

  // Mix de tecnología por AÑO (año completo): la electrificación en el
  // tiempo. La columna de tecnología existe para todas las filas de
  // matriculación (todo lo no-NEV cae en ICE), así que el apilado por año
  // suma el total real de ese año, no un subconjunto. Antes de 2024
  // prácticamente todo es Combustión; los híbridos/eléctricos emergen
  // después — que es justo la historia que cuenta el gráfico. En
  // importación el archivo NEV arranca en 2024 y Combustión sale por resta.
  const GRUPOS_ORDEN = [N_("Combustión"), N_("Híbridos"), N_("Eléctricos")] as const;
  const mixPorAnio = esImportacion
    ? getMixNevPorAnio(aniosSerie)
    : aniosSerie.map((y) => {
        const techs = getPorDimension("matriculacion", "tecnologia", { anio: y, mesDesde: 1, mesHasta: 12 });
        const porGrupo: Record<string, number> = {};
        for (const tec of techs) {
          const g = GRUPO_TECNOLOGIA[tec.valor] ?? "Otras";
          porGrupo[g] = (porGrupo[g] ?? 0) + tec.unidades;
        }
        return porGrupo;
      });
  const capasMix = GRUPOS_ORDEN.map((g) => ({
    nombre: t(g),
    datos: mixPorAnio.map((m) => m[g] ?? 0),
  }));

  const mesMax: Record<number, number> = {};
  for (const a of anios) {
    mesMax[a] = a === cobertura[fuente].ultimo?.anio ? cobertura[fuente].ultimo.mes : 12;
  }

  // COMBUSTIBLE: otro archivo de CADAM y otra taxonomia que `tecnologia`.
  // En matriculación arranca en 2025, mientras que la fuente principal
  // llega hasta 2022, asi que la seccion se apaga sola en los años que el
  // archivo no cubre en vez de mostrar una tarjeta vacia. En importación
  // sale del informe estadístico (Cuadro 10): totales por mes, sin marca
  // y sin año anterior.
  const cobComb = esImportacion ? getCoberturaCombustibleImportacion() : getCoberturaCorte("combustible");
  const combDisponible = esImportacion
    ? cobComb.anios.includes(f.anio)
    : hayCorte("combustible") && cobComb.anios.includes(f.anio);
  const combImp = esImportacion && combDisponible ? getCombustibleImportacion(f) : null;
  const comb = combImp
    ? { filas: combImp.filas, total: combImp.total, totalAnterior: 0, baseDisponible: false }
    : !esImportacion && combDisponible
      ? getPorCorte("combustible", f)
      : { filas: [], total: 0, totalAnterior: 0, baseDisponible: false };
  // Solo se abre el detalle de marcas de los combustibles con peso real: la
  // cola (BIODIESEL con 1 unidad, NO DEFINIDO con 13) daria tarjetas de una
  // marca sola que no dicen nada. Siguen contadas en el grafico y la tabla.
  // (Solo matriculación: el informe de importación no baja a marca.)
  const combConMarcas = esImportacion
    ? []
    : comb.filas
        .filter((c) => c.participacion >= 0.01)
        .map((c) => ({
          combustible: c.valor,
          unidades: c.unidades,
          marcas: getMarcasPorCombustible(c.valor, f, 5),
        }));

  // Los dos archivos NO coinciden en que es un electrico, y la diferencia se
  // ve a simple vista entre dos tarjetas de esta misma pantalla. Se calcula
  // en vivo para nombrarla con los numeros del periodo que se este mirando,
  // en vez de dejar que parezca que una de las dos tarjetas esta rota.
  const electricoComb = comb.filas.find((c) => c.valor === "ELECTRICO")?.unidades ?? 0;
  const electricoTec = tecnologias
    .filter((tec) => GRUPO_TECNOLOGIA[tec.valor] === "Eléctricos")
    .reduce((s, tec) => s + tec.unidades, 0);
  const enchufablesTec = tecnologias
    .filter((tec) => tec.valor === "PHEV")
    .reduce((s, tec) => s + tec.unidades, 0);


  return (
    <Pagina>
      <PageHeader
        titulo={t("Combustibles y tecnologías")}
        descripcion={t("Adopción por tecnología de propulsión sobre {fuente} · {periodo}.", { fuente: etiquetaFuente, periodo })}
        fuente={t("Fuente: CADAM / DNRA · {cortes}.", { cortes: etiquetaCortes(cobertura) })}
      />

      {/* Misma fila pegajosa que Resumen del mercado: el selector de fuente
          al lado del filtro, con fondo propio. */}
      <div
        data-revelar=""
        className="-mx-1 flex flex-col gap-3 rounded-xl px-1 py-1 sm:sticky sm:top-(--tope-pegajoso) sm:z-30 sm:flex-row sm:flex-wrap sm:items-end sm:bg-background/85 sm:backdrop-blur-md"
      >
        <SelectorFuente porDefecto="matriculacion" fuente={fuente} tecnologiasImportacion={TECNOLOGIAS_NEV} />
        <div className="min-w-0 sm:flex-1">
          <FiltroPeriodo
            pegajoso={false}
            anios={anios}
            mesMaximoPorAnio={mesMax}
            opciones={[
              { param: "marca", label: t("Marca"), valores: opcionesConConteo(fuente, "marca", f) },
              { param: "segmento", label: t("Segmento"), valores: opcionesConConteo(fuente, "segmento", f, nombreDeSegmento) },
              {
                param: "tecnologia",
                label: t("Tecnología"),
                valores: esImportacion
                  ? TECNOLOGIAS_NEV.map((v) => ({ valor: v, label: v, conteo: tecnologias.find((x) => x.valor === v)?.unidades ?? 0 }))
                  : opcionesConConteo("matriculacion", "tecnologia", f, undefined, TECNOLOGIAS),
              },
            ]}
          />
        </div>
      </div>

      <NotaDato>
        {tr("Cada tecnología se muestra por separado y nunca se mezclan categorías incompatibles: <b>MHEV no es HEV</b>, <b>PHEV no es HEV</b> y <b>REEV no es EV</b>. La agrupación de abajo es solo una vista opcional; el detalle original no se pierde.")}
      </NotaDato>

      {esImportacion && (
        <NotaDato>
          {tr("<b>Cómo se arma la importación.</b> La base de importación de CADAM no dice si el vehículo es híbrido o eléctrico. EV, HEV y PHEV salen del archivo de vehículos de energía nueva (desde 2024), que es un subconjunto de la misma importación; el resto —«{resto}»— es la importación total menos esos tres, y junta combustión con los MHEV, que ese archivo no separa.", { resto: t(RESTO_NEV) })}
          {fNev.recortado && cobNev.ultimo ? (
            <>
              {" "}{tr("El archivo NEV llega hasta <b>{mes}</b>, así que las tecnologías se miden en {periodo}; el combustible, que sale del informe estadístico, sí llega a {hasta}.", { mes: mesCorto(cobNev.ultimo.mes), periodo: periodoTec, hasta: mesCorto(f.mesHasta) })}
            </>
          ) : null}
          {hay(f.tecnologia) && !seleccionadas ? (
            <>
              {" "}{tr("La tecnología <b>{tec}</b> no existe en el archivo NEV: solo se puede abrir HEV, PHEV o EV.", { tec: f.tecnologia?.join(", ") ?? "" })}
            </>
          ) : null}
        </NotaDato>
      )}

      {/* ---------------------------------------------------- COMBUSTIBLE --
          Va primero porque es la primera palabra del título de la pantalla, y
          hasta ahora la página prometía "combustibles" y sólo mostraba
          tecnologías. Son ejes distintos: lo que el auto QUEMA vs. su tren
          motriz. Un híbrido nafta es 'HIBRIDO' acá y 'HEV' abajo. */}
      {combDisponible ? (
        <Seccion titulo={t("Por combustible")}>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t("Por combustible — {periodo}", { periodo })}</CardTitle>
                <p className="text-xs text-muted-foreground">
                  {esImportacion
                    ? combImp?.informe
                      ? t("Lo que el vehículo quema, según el informe estadístico de CADAM ({corte}).", { corte: etiquetaCorte(combImp.informe) })
                      : t("Lo que el vehículo quema, según el informe estadístico de CADAM.")
                    : t("Lo que el vehículo quema, según el registro de la DNRA.")}
                </p>
              </CardHeader>
              <CardContent>
                <DistribucionChart
                  datos={comb.filas.map((c) => ({ nombre: combustibleVisible(c.valor), valor: c.unidades }))}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  {esImportacion ? t("Unidades por combustible — {periodo}", { periodo }) : t("Contra el mismo período de {anio}", { anio: f.anio - 1 })}
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  {esImportacion
                    ? t("El informe estadístico solo trae el año en curso: no hay año anterior contra el que comparar.")
                    : comb.baseDisponible
                      ? t("Misma ventana de meses en los dos años ({periodo} vs. {anio}), no un año entero contra medio.", { periodo, anio: f.anio - 1 })
                      : t("{anio} no tiene esta ventana cargada: no hay contra qué comparar.", { anio: f.anio - 1 })}
                </p>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Combustible")}</TableHead>
                      <TableHead className="text-right" nota={esImportacion ? t("importadas en el período") : t("matriculadas en el período")}>{t("Unidades")}</TableHead>
                      <TableHead className="text-right" nota={t("su parte del mercado")}>{t("Part.")}</TableHead>
                      {!esImportacion && (
                        <>
                          <TableHead className="text-right" nota={t("contra el año pasado")}>{t("Var.")}</TableHead>
                          <TableHead className="text-right" nota={t("puntos que ganó o perdió")}>{t("Δ part.")}</TableHead>
                        </>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {comb.filas.map((c) => (
                      <TableRow key={c.valor}>
                        <TableCell className="font-medium">{combustibleVisible(c.valor)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatUnidades(c.unidades)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPct(c.participacion)}
                        </TableCell>
                        {!esImportacion && (
                          <>
                            <TableCell
                              className={cn(
                                "text-right tabular-nums",
                                c.variacion !== null &&
                                  (c.variacion > 0
                                    ? "text-emerald-700 dark:text-emerald-400"
                                    : "text-rose-700 dark:text-rose-400")
                              )}
                            >
                              {/* null = entrante o sin base: nunca 0% ni un
                                  porcentaje gigante que en realidad es ∞. */}
                              {c.variacion === null
                                ? comb.baseDisponible && c.unidadesAnterior === 0
                                  ? t("nuevo")
                                  : "—"
                                : formatPct(c.variacion, { signed: true })}
                            </TableCell>
                            <TableCell
                              className={cn(
                                "text-right tabular-nums",
                                c.deltaParticipacion !== null &&
                                  (c.deltaParticipacion > 0
                                    ? "text-emerald-700 dark:text-emerald-400"
                                    : "text-rose-700 dark:text-rose-400")
                              )}
                            >
                              {c.deltaParticipacion === null
                                ? "—"
                                : formatPuntosPct(c.deltaParticipacion)}
                            </TableCell>
                          </>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>

          {combConMarcas.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>{t("Marcas líderes de cada combustible — {periodo}", { periodo })}</CardTitle>
                <p className="text-xs text-muted-foreground">
                  {t("Top 5 por combustible; la participación es sobre ese combustible, no sobre el mercado. Se omiten los que no llegan al 1% del período (siguen contados arriba).")}
                </p>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-3">
                  {combConMarcas.map((c) => (
                    <div key={c.combustible} className="flex flex-col gap-1.5">
                      <div className="flex items-baseline justify-between gap-2 border-b pb-1.5">
                        <span className="text-sm font-semibold">{combustibleVisible(c.combustible)}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {t("{n} u.", { n: formatUnidades(c.unidades) })}
                        </span>
                      </div>
                      {c.marcas.map((m, i) => (
                        <div
                          key={m.marca}
                          className="flex items-baseline justify-between gap-2 text-sm"
                        >
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="w-3 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                              {i + 1}
                            </span>
                            <span
                              className={cn(
                                "min-w-0 truncate",
                                propias.has(m.marca) && "font-semibold text-propio"
                              )}
                            >
                              <Marca marca={m.marca} />
                            </span>
                          </span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">
                            {formatUnidades(m.unidades)} · {formatPct(m.participacion)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <NotaDato>
            {tr("<b>Combustible no es tecnología, y los dos archivos no coinciden.</b> Arriba se clasifica lo que el vehículo quema (nafta, gasoil, flex, híbrido, eléctrico); abajo, su tren motriz (ICE, MHEV, HEV, PHEV, REEV, EV). Un híbrido nafta cuenta como «HIBRIDO» arriba y como «HEV» abajo: son dos ejes del mismo vehículo, no dos nombres de lo mismo, y no se suman.")}
            {electricoComb > 0 && electricoTec > 0 && (
              <>
                {" "}{tr("Por eso este período muestra <b>{comb}</b> «ELECTRICO» por combustible y sólo <b>{tec}</b> entre EV y REEV por tecnología: ninguna de las dos cifras está mal, cuentan cosas distintas. La brecha se explica en buena parte por los {enchufables} PHEV, que enchufan pero también queman combustible. <b>Sin confirmar con CADAM:</b> no documentan el criterio, y al cruzar los dos archivos aparecen casos que no cierran (unidades marcadas «ELECTRICO» que del otro lado figuran como ICE). Para contar eléctricos puros, la cifra buena es la de tecnología.", {
                  comb: formatUnidades(electricoComb), tec: formatUnidades(electricoTec), enchufables: formatUnidades(enchufablesTec),
                })}
              </>
            )}
            {esImportacion ? (
              <>
                {" "}{t("En importación el combustible es un total del informe estadístico: los filtros de marca, segmento y tecnología no lo tocan y no se abre por marca.")}
              </>
            ) : hay(f.tecnologia) ? (
              <>
                {" "}{tr("El filtro de tecnología <b>{tec}</b> no se aplica a esta sección: el archivo de combustible no trae columna de tecnología, así que los dos cortes no se pueden cruzar fila a fila.", { tec: f.tecnologia?.join(", ") ?? "" })}
              </>
            ) : null}{" "}
            {t("Cobertura del corte: {desde}–{hasta}.", { desde: cobComb.anios[0], hasta: cobComb.anios.at(-1)! })}
          </NotaDato>
        </Seccion>
      ) : (
        <NotaDato>
          {cobComb.anios.length
            ? t("El corte por combustible sólo está cargado para {rango}, y estás viendo {anio}.", { rango: `${cobComb.anios[0]}–${cobComb.anios.at(-1)}`, anio: f.anio })
            : t("El corte por combustible sólo está cargado para ningún año todavía, y estás viendo {anio}.", { anio: f.anio })}{" "}
          {esImportacion
            ? t("Sale del informe estadístico de CADAM, que solo trae el año en curso.")
            : t("Viene en un archivo aparte de CADAM, más corto que la serie principal.")}{" "}
          {esImportacion
            ? t("Lo de abajo —el corte por tecnología— cubre {rango}.", { rango: `${aniosSerie[0]}–${aniosSerie.at(-1)}` })
            : t("Lo de abajo —el corte por tecnología— cubre todos los años igual.")}
        </NotaDato>
      )}

      <Seccion titulo={t("Por tecnología")}>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("Por grupo — {periodo}", { periodo: periodoTec })}</CardTitle>
            <p className="text-xs text-muted-foreground">
              {t("Combustión, híbridos y eléctricos del período, sin perder el detalle de cada tecnología (tabla de abajo).")}
            </p>
          </CardHeader>
          <CardContent>
            {/* `paleta`: los tres grupos se repiten en el apilado por año de
                al lado, asi que cada uno conserva SU color. `grupos` se
                arma recorriendo TECNOLOGIAS (ICE -> MHEV -> ... -> EV), asi
                que el orden de insercion ya es Combustion/Hibridos/
                Electricos, el mismo GRUPOS_ORDEN que usa el apilado. */}
            <DistribucionChart
              datos={GRUPOS_ORDEN.filter((g) => grupos.has(g)).map((g) => ({ nombre: t(g), valor: grupos.get(g) ?? 0 }))}
              paleta
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("Mix por año — {fuente}", { fuente: etiquetaFuente })}</CardTitle>
            <p className="text-xs text-muted-foreground">
              {t("La composición de cada año completo: cómo se mueve la electrificación en el tiempo.")}
              {esImportacion ? ` ${t("Desde 2024, que es cuando arranca el archivo NEV.")}` : ""}
            </p>
          </CardHeader>
          <CardContent>
            <StackedBarChart categorias={aniosSerie.map(String)} series={capasMix} altura={260} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {t("Ranking por tecnología — {fuente}", { fuente: etiquetaFuente })}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {t("Hacé clic en una tecnología para filtrar toda la página; abajo aparecen su evolución y sus marcas y modelos líderes. Otro clic lo quita.")}
            {esImportacion ? ` ${t("«{resto}» no se abre: es una resta, no tiene marcas.", { resto: t(RESTO_NEV) })}` : ""}
          </p>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col divide-y sm:hidden">
            {tecnologias.map((tec) => (
              <Link
                key={tec.valor}
                href={abrible(tec.valor) ? hrefToggleTec(sp, tec.valor) : hrefToggleTec(sp, "")}
                scroll={false}
                className={cn(
                  "flex flex-col gap-1.5 py-3 transition-colors hover:bg-muted/30",
                  (seleccionadas?.includes(tec.valor) ?? false) && "-mx-3 rounded-md bg-primary/5 px-3"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate font-medium">{tecnologiaVisible(tec.valor)}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      · {grupoDe(tec.valor, t)}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs tabular-nums">
                    {tec.variacion === null ? "—" : formatPct(tec.variacion, { signed: true })}
                  </span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-lg font-semibold tabular-nums">
                    {formatUnidades(tec.unidades)}
                  </span>
                  <span className="flex items-center gap-3 text-xs text-muted-foreground">
                    <span className="tabular-nums">{formatPct(tec.participacion)}</span>
                    <span className="tabular-nums">
                      Δ {tec.deltaParticipacion === null ? "—" : formatPuntosPct(tec.deltaParticipacion)}
                    </span>
                  </span>
                </div>
                <div className="text-xs text-muted-foreground">
                  {t("Marcas propias: {pct}", { pct: pctPropias(propiasPorTec.get(tec.valor), fmt) })}
                </div>
              </Link>
            ))}
          </div>
          <div className="hidden overflow-x-auto sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Tecnología")}</TableHead>
                  <TableHead nota={t("combustión, híbrido o eléctrico")}>{t("Grupo")}</TableHead>
                  <TableHead className="text-right" nota={esImportacion ? t("importadas en el período") : t("matriculadas en el período")}>{t("Unidades")}</TableHead>
                  <TableHead className="text-right" nota={t("su parte del mercado")}>{t("Participación")}</TableHead>
                  <TableHead className="text-right" nota={t("cuánto creció o cayó la tecnología")}>{t("Var. vs {anio}", { anio: f.anio - 1 })}</TableHead>
                  <TableHead className="text-right" nota={t("puntos que ganó o perdió")}>{t("Δ participación")}</TableHead>
                  <TableHead className="text-right" nota={t("cuánto de esa tecnología es nuestro")}>{t("Marcas propias")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tecnologias.map((tec) => (
                  <TableRow
                    key={tec.valor}
                    className={cn(
                      "transition-colors hover:bg-muted/30",
                      (seleccionadas?.includes(tec.valor) ?? false) && "bg-primary/5"
                    )}
                  >
                    <TableCell className="font-medium">
                      {abrible(tec.valor) ? (
                        <Link
                          href={hrefToggleTec(sp, tec.valor)}
                          scroll={false}
                          className={cn(
                            "underline-offset-4 hover:underline",
                            (seleccionadas?.includes(tec.valor) ?? false) ? "text-primary underline" : "text-foreground"
                          )}
                        >
                          {tecnologiaVisible(tec.valor)}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">{tecnologiaVisible(tec.valor)}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {grupoDe(tec.valor, t)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatUnidades(tec.unidades)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatPct(tec.participacion)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {tec.variacion === null ? "—" : formatPct(tec.variacion, { signed: true })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {tec.deltaParticipacion === null ? "—" : formatPuntosPct(tec.deltaParticipacion)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {pctPropias(propiasPorTec.get(tec.valor), fmt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {seleccionada ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                {t("Evolución histórica — {tec} en {fuente} ({desde}–{hasta})", { tec: seleccionada, fuente: etiquetaFuente, desde: aniosSerie[0], hasta: aniosSerie[aniosSerie.length - 1] })}
                {marcaElegida ? ` · ${marcaElegida}` : ""}
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("Una línea por año: dice si esa tecnología está creciendo de verdad o si solo creció el mercado entero.")}
              </p>
            </CardHeader>
            <CardContent><SerieAniosChart series={serie} altura={320} /></CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t("Marcas líderes en {tec}", { tec: seleccionada })}</CardTitle>
                <p className="text-xs text-muted-foreground">
                  {t("Quién se está quedando con esa tecnología. Las marcas propias van resaltadas. Tocá una marca y al lado aparece la composición de sus modelos; tocala de nuevo y se quita.")}
                </p>
              </CardHeader>
              <CardContent>
                <TablaRanking
                  filas={marcasTec}
                  filtrarPor={{ marca: "marca" }}
                  nombreArchivo={`tecnologia-${seleccionadas?.join("+")}-marcas`}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>
                  {marcaElegida ? t("Modelos de {marca} en {tec}", { marca: marcaElegida, tec: seleccionada }) : t("Modelos líderes en {tec}", { tec: seleccionada })}
                </CardTitle>
                <p className="text-xs text-muted-foreground">
                  {marcaElegida
                    ? t("La composición de {marca} en esa tecnología: qué modelos, y cuánto pesa cada uno dentro de la marca.", { marca: marcaElegida })
                    : t("Los modelos concretos que se venden con esa tecnología: es el nivel al que se arma una respuesta de producto.")}
                </p>
              </CardHeader>
              <CardContent>
                <TablaRanking filas={modelosTec} mostrarModelo mostrarSegmento={!esImportacion}
                  filtrarPor={{ marca: "marca" }}
                  nombreArchivo={`tecnologia-${seleccionadas?.join("+")}-modelos${marcaElegida ? `-${marcaElegida.replace(", ", "+")}` : ""}`} />
              </CardContent>
            </Card>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("Hacé clic en una tecnología de la tabla (o usá el filtro de arriba) para ver su evolución histórica y sus marcas y modelos líderes.")}
        </p>
      )}

      <NotaDato>
        {esImportacion
          ? tr("Estos cortes salen del archivo de vehículos de energía nueva de CADAM, que cubre EV, HEV y PHEV desde 2024 y es un <b>subconjunto</b> de la importación (no se suma). No distingue MHEV ni REEV, y tampoco trae segmento: por eso las tablas de modelos no lo muestran y con un segmento elegido el resto por diferencia no se calcula.")
          : tr("Estos cortes salen de la matriculación, que es la única fuente con el detalle de tecnología por unidad. La base de importación no trae esa columna, y el archivo de vehículos de energía nueva es un <b>subconjunto</b> de ella (no se suma) y solo cubre EV/HEV/PHEV desde 2024. Tampoco se puede separar nafta de diésel: ambas van como ICE.")}
      </NotaDato>
      </Seccion>
    </Pagina>
  );
}

function grupoDe(tecnologia: string, t: I18n["t"]): string {
  if (tecnologia === RESTO_NEV) return t("Combustión");
  const grupo = GRUPO_TECNOLOGIA[tecnologia];
  return grupo ? t(grupo) : "—";
}

/** null = no se puede saber (el resto por diferencia no tiene marcas). */
function pctPropias(v: number | null | undefined, fmt: I18n["fmt"]): string {
  return v === null || v === undefined ? "—" : fmt.formatPct(v);
}

/** URL que activa/desactiva una tecnología en el filtro (que admite varias)
 *  conservando el resto de los parámetros. Clic en una ya elegida = la saca;
 *  valor vacío = saca el filtro entero. */
function hrefToggleTec(sp: SearchParams, valor: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const val = Array.isArray(v) ? v[0] : v;
    if (val) q.set(k, val);
  }
  // Alterna la pertenencia: la tecnología se suma a las ya elegidas o se saca.
  const nueva = valor ? listaAUrl(conAlternado(listaDeUrl(q.get("tecnologia")) ?? [], valor)) : null;
  if (nueva) q.set("tecnologia", nueva);
  else q.delete("tecnologia");
  const qs = q.toString();
  return qs ? `/combustibles?${qs}` : "/combustibles";
}
