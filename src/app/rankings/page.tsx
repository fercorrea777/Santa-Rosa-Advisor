import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NotaDato, PageHeader } from "@/components/dashboard/page-header";
import { Pagina } from "@/components/movimiento/pagina";
import { FiltroPeriodo } from "@/components/dashboard/filtro-periodo";
import { TablaRanking } from "@/components/dashboard/tabla-ranking";
import { TablaGrupos } from "@/components/dashboard/tabla-grupos";
import { Seccion } from "@/components/dashboard/seccion";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  acotarAFuente, getCobertura, getMarcasDeImportador, getOpcionesFiltro, getRankingGrupos,
  conPuestoDeMercado, getRankingMarcas, getRankingModelos, TECNOLOGIAS,
} from "@/lib/cadam/mercado";
import {
  asignarPrecios, fichasDeModelos, type PrecioCandidato,
} from "@/lib/cadam/bandas";
import { opcionesConConteo } from "@/lib/cadam/opciones-filtro";
import { hay } from "@/lib/filtro-lista";
import { getStockPropio } from "@/lib/informes/propios";
import { getPreciosCompetencia } from "@/lib/informes/precios-competencia";
import { getI18n } from "@/lib/i18n/servidor";
import { filtroDesdeUrl, type SearchParams } from "@/lib/periodo";

export default async function RankingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const { t, tr, fmt } = await getI18n();
  const { mesCorto, etiquetaPeriodo, etiquetaCortes, nombreDeSegmento } = fmt;
  const cobertura = getCobertura();
  // Las dos fuentes conviven en pestanas con un solo filtro. Por defecto
  // el periodo llega hasta el ultimo mes que CADAM publico de CUALQUIERA de
  // las dos: asi lo mas nuevo se ve sin tocar nada (Croman, 15/09/2026:
  // "actualizá lo de agosto importaciones"). Va adelante la importacion o la
  // matriculacion segun el mes (sep-2026 una, oct-2026 la otra). Las
  // pestanas de la fuente que va atras se recortan a su propio ultimo mes y
  // lo avisan: comparar ocho meses de 2026 contra ocho de 2025 cuando solo
  // hay siete cargados daria variaciones falsas.
  const ultMat = cobertura.matriculacion.ultimo;
  const ultImp = cobertura.importacion.ultimo;
  const ultimo =
    ultMat && ultImp && (ultImp.anio > ultMat.anio || (ultImp.anio === ultMat.anio && ultImp.mes > ultMat.mes))
      ? ultImp
      : ultMat;
  const f = filtroDesdeUrl(sp, ultimo);
  const periodo = etiquetaPeriodo(f.anio, f.mesDesde, f.mesHasta);
  const fMat = acotarAFuente("matriculacion", f);
  const fImp = acotarAFuente("importacion", f);
  const matricRecorta = fMat.mesHasta < f.mesHasta;
  const importRecorta = fImp.mesHasta < f.mesHasta;
  const periodoMat = etiquetaPeriodo(fMat.anio, fMat.mesDesde, fMat.mesHasta);
  const periodoImp = etiquetaPeriodo(fImp.anio, fImp.mesDesde, fImp.mesHasta);
  const opciones = getOpcionesFiltro();

  // Con un filtro puesto, cada fila trae además su puesto y su participación en
  // el mercado ENTERO: «Part.» y «#» son sobre lo filtrado, y con Importador:
  // Santa Rosa decían cuánto de Santa Rosa es cada marca, no su share.
  const marcasMat = conPuestoDeMercado("matriculacion", getRankingMarcas("matriculacion", fMat), fMat, "marca");
  const marcasImp = conPuestoDeMercado("importacion", getRankingMarcas("importacion", fImp), fImp, "marca");
  // Por grupo: las marcas juntas por el importador que las representa. Se
  // arma aparte de las marcas porque no respeta Marca ni Importador (ver
  // getRankingGrupos).
  const gruposMat = getRankingGrupos("matriculacion", fMat);
  const gruposImp = getRankingGrupos("importacion", fImp);
  const modelosMat = conPuestoDeMercado("matriculacion", getRankingModelos("matriculacion", fMat, 500), fMat, "modelo");
  const modelosImp = conPuestoDeMercado("importacion", getRankingModelos("importacion", fImp, 500), fImp, "modelo");
  // En importación el importador se infiere por marca (la base no lo trae):
  // se le dice al usuario qué marcas quedaron adentro.
  const marcasDelImportador = f.empresa ? getMarcasDeImportador(f.empresa, f.anio) : [];

  const mesMax: Record<number, number> = {};
  for (const a of [...new Set([...cobertura.matriculacion.anios, ...cobertura.importacion.anios])].sort()) {
    mesMax[a] = a === ultimo?.anio ? ultimo.mes : 12;
  }
  const nota = t("Variación y cambio de posición contra {periodo}.", { periodo: periodoImp.replace(String(f.anio), String(f.anio - 1)) });
  const notaMat = t("Variación y cambio de posición contra {periodo}.", { periodo: periodoMat.replace(String(f.anio), String(f.anio - 1)) });

  // --- ficha de cada modelo, para abrirla desde su fila -------------------
  // Un ranking dice quién vendió más; la pregunta que sigue es contra quién
  // compite ese modelo y a qué precio, y eso ya está calculado (clases.ts +
  // precios de Cars y Datacar). Las filas de MARCA no llevan ficha: la ficha
  // es de un modelo, no de una marca entera.
  let preciosPropios: PrecioCandidato[] = [];
  try {
    preciosPropios = (await getStockPropio())
      .filter((s) => s.precio_usd)
      .map((s) => ({ marca: s.marca, nombre: s.version, precio: s.precio_usd as number }));
  } catch {
    preciosPropios = [];
  }
  const preciosRivales: PrecioCandidato[] = (await getPreciosCompetencia())
    .map((p) => ({ marca: p.marca, nombre: p.version, precio: p.precio_usd }));
  const listasPrecio = [
    { fuente: "cars", lista: preciosPropios },
    { fuente: "datacar", lista: preciosRivales },
  ];
  // Una ficha por fuente: los rivales de un modelo importado son los otros
  // modelos importados, no los matriculados. Son dos mediciones distintas.
  const fichasDe = (filas: typeof modelosMat) =>
    fichasDeModelos(asignarPrecios(filas, listasPrecio));
  const fichasMat = fichasDe(modelosMat);
  const fichasImp = fichasDe(modelosImp);

  return (
    <Pagina>
      <PageHeader
        titulo={t("Rankings")}
        descripcion={`${t("Marcas y modelos, matriculación e importación · {periodo}", { periodo })}${matricRecorta ? ` ${t("(matriculación hasta {mes})", { mes: mesCorto(fMat.mesHasta) })}` : ""}${importRecorta ? ` ${t("(importación hasta {mes})", { mes: mesCorto(fImp.mesHasta) })}` : ""}.`}
        fuente={t("Fuente: CADAM / DNRA · {cortes}.", { cortes: etiquetaCortes(cobertura) })}
      />

      <FiltroPeriodo
        anios={cobertura.matriculacion.anios}
        mesMaximoPorAnio={mesMax}
        opciones={[
          // Marca puntual (pedido de Fernando, 15/09/2026): con una marca
          // elegida las pestañas de modelos son la gama de esa marca.
          { param: "marca", label: t("Marca"), valores: opcionesConConteo("matriculacion", "marca", fMat) },
          { param: "segmento", label: t("Segmento"), valores: opcionesConConteo("matriculacion", "segmento", fMat, nombreDeSegmento) },
          { param: "tecnologia", label: t("Tecnología"), valores: opcionesConConteo("matriculacion", "tecnologia", fMat, undefined, TECNOLOGIAS) },
          { param: "empresa", label: t("Importador"), valores: opciones.empresas },
        ]}
      />

      <NotaDato>
        {tr("CADAM no publica <b>versión, motor, transmisión ni tracción</b> en ninguna de sus fuentes, así que el ranking por versión que pide la spec no es construible. El mayor detalle disponible es el modelo tal como lo escribe la DNRA, que a veces incluye la cilindrada en el texto.")}
      </NotaDato>

      <Tabs defaultValue="marcas-mat">
        <TabsList className="flex-wrap">
          <TabsTrigger value="marcas-mat">{t("Marcas · Matriculación")}</TabsTrigger>
          <TabsTrigger value="marcas-imp">{t("Marcas · Importación")}</TabsTrigger>
          <TabsTrigger value="modelos-mat">{t("Modelos · Matriculación")}</TabsTrigger>
          <TabsTrigger value="modelos-imp">{t("Modelos · Importación")}</TabsTrigger>
        </TabsList>

        <TabsContent value="marcas-mat">
          <Panel
            titulo={t("Marcas por matriculación ({n}) · {periodo}", { n: marcasMat.length, periodo: periodoMat })}
            nota={t("Las marcas ordenadas por chapas puestas. Tocá una y toda la pantalla queda filtrada por ella; tocala de nuevo y se quita.")}
          >
            {matricRecorta && (
              <NotaDato>
                {t("CADAM todavía no publicó la matriculación de {mes}: este ranking llega hasta {hasta}. La importación de {mes} ya está, en las pestañas de importación.", { mes: mesCorto(f.mesHasta), hasta: mesCorto(fMat.mesHasta) })}
              </NotaDato>
            )}
            <TablaRanking filas={marcasMat} notaVariacion={notaMat}
              filtrarPor={{ marca: "marca" }}
              nombreArchivo={`ranking-marcas-matriculacion-${f.anio}`} />
          </Panel>
        </TabsContent>

        <TabsContent value="marcas-imp">
          <Panel
            titulo={t("Marcas por importación ({n}) · {periodo}", { n: marcasImp.length, periodo: periodoImp })}
            nota={t("Lo mismo, pero por unidades que entraron al país. Una marca puede liderar acá y todavía no aparecer en matriculación: es stock en camino.")}
          >
            {importRecorta && (
              <NotaDato>
                {t("CADAM todavía no publicó la importación de {mes}: este ranking llega hasta {hasta}. La matriculación de {mes} ya está, en las pestañas de matriculación.", { mes: mesCorto(f.mesHasta), hasta: mesCorto(fImp.mesHasta) })}
              </NotaDato>
            )}
            <NotasImportacion f={f} marcasDelImportador={marcasDelImportador} />
            <TablaRanking filas={marcasImp} notaVariacion={nota}
              filtrarPor={{ marca: "marca" }}
              nombreArchivo={`ranking-marcas-importacion-${f.anio}`} />
          </Panel>
        </TabsContent>

        <TabsContent value="modelos-mat">
          <Panel
            titulo={t("Modelos por matriculación ({n}) · {periodo}", { n: modelosMat.length, periodo: periodoMat })}
            nota={t("Modelo por modelo, con su segmento. Tocá una fila y se abre contra quién compite ese modelo: su clase, sus rivales y a qué precio.")}
          >
            {matricRecorta && (
              <NotaDato>
                {t("CADAM todavía no publicó la matriculación de {mes}: este ranking llega hasta {hasta}.", { mes: mesCorto(f.mesHasta), hasta: mesCorto(fMat.mesHasta) })}
              </NotaDato>
            )}
            <TablaRanking filas={modelosMat} mostrarModelo mostrarSegmento
              notaVariacion={notaMat}
              fichas={fichasMat}
              periodo={periodoMat}
              filtrarPor={{ marca: "marca" }}
              nombreArchivo={`ranking-modelos-matriculacion-${f.anio}`} />
          </Panel>
        </TabsContent>

        <TabsContent value="modelos-imp">
          <Panel
            titulo={t("Modelos por importación ({n}) · {periodo}", { n: modelosImp.length, periodo: periodoImp })}
            nota={t("Los modelos por unidades importadas. Sirve para ver qué se está trayendo antes de que llegue al mercado.")}
          >
            {importRecorta && (
              <NotaDato>
                {t("CADAM todavía no publicó la importación de {mes}: este ranking llega hasta {hasta}.", { mes: mesCorto(f.mesHasta), hasta: mesCorto(fImp.mesHasta) })}
              </NotaDato>
            )}
            <NotasImportacion f={f} marcasDelImportador={marcasDelImportador} />
            <TablaRanking filas={modelosImp} mostrarModelo mostrarSegmento
              notaVariacion={nota}
              fichas={fichasImp}
              periodo={periodoImp}
              fuente="importacion"
              filtrarPor={{ marca: "marca" }}
              nombreArchivo={`ranking-modelos-importacion-${f.anio}`} />
          </Panel>
        </TabsContent>
      </Tabs>

      {/* Más abajo, aparte: el ranking de arriba es de marcas y modelos; este
          es de grupos (pedido de Croman, 20/10/2026: «¿en qué puesto estaba
          Garden, Toyota, Santa Rosa?»). */}
      <Seccion
        id="grupos"
        titulo={t("Ranking por grupo")}
        nota={t("Las marcas juntas por el importador que las representa: en qué puesto está cada grupo y en cuál estaba hace un año. Respeta Año, Meses, Segmento y Tecnología; no Marca ni Importador, porque compara a los grupos entre sí.")}
      >
        <Tabs defaultValue="grupos-mat">
          <TabsList className="flex-wrap">
            <TabsTrigger value="grupos-mat">{t("Matriculación")}</TabsTrigger>
            <TabsTrigger value="grupos-imp">{t("Importación")}</TabsTrigger>
          </TabsList>

          <TabsContent value="grupos-mat">
            <Panel
              titulo={t("Grupos por matriculación ({n}) · {periodo}", { n: gruposMat.length, periodo: periodoMat })}
              nota={t("Quién puso más chapas, sumando todas las marcas que representa.")}
            >
              {matricRecorta && (
                <NotaDato>
                  {t("CADAM todavía no publicó la matriculación de {mes}: este ranking llega hasta {hasta}.", { mes: mesCorto(f.mesHasta), hasta: mesCorto(fMat.mesHasta) })}
                </NotaDato>
              )}
              <TablaGrupos filas={gruposMat} anioAnterior={f.anio - 1} />
            </Panel>
          </TabsContent>

          <TabsContent value="grupos-imp">
            <Panel
              titulo={t("Grupos por importación ({n}) · {periodo}", { n: gruposImp.length, periodo: periodoImp })}
              nota={t("Quién trajo más unidades al país. Un grupo puede liderar acá y todavía no en matriculación: es stock en camino.")}
            >
              {importRecorta && (
                <NotaDato>
                  {t("CADAM todavía no publicó la importación de {mes}: este ranking llega hasta {hasta}.", { mes: mesCorto(f.mesHasta), hasta: mesCorto(fImp.mesHasta) })}
                </NotaDato>
              )}
              {hay(f.tecnologia) && (
                <NotaDato>
                  {t("El filtro de tecnología solo aplica a matriculación: la base de importación no dice si el vehículo es híbrido o eléctrico.")}
                </NotaDato>
              )}
              <TablaGrupos filas={gruposImp} anioAnterior={f.anio - 1} />
            </Panel>
          </TabsContent>
        </Tabs>
      </Seccion>
    </Pagina>
  );
}

/** Qué pasa con los filtros que la base de importación no trae. Tecnología
 *  no se puede; importador se infiere por marca y se dice cuáles. */
async function NotasImportacion({
  f, marcasDelImportador,
}: { f: { anio: number; tecnologia?: string[]; empresa?: string }; marcasDelImportador: string[] }) {
  const { t, tr } = await getI18n();
  return (
    <>
      {hay(f.tecnologia) && (
        <NotaDato>
          {t("El filtro de tecnología solo aplica a matriculación: la base de importación no dice si el vehículo es híbrido o eléctrico.")}
        </NotaDato>
      )}
      {f.empresa && (
        <NotaDato>
          {tr("La base de importación no dice quién importa. Se muestran las marcas que <b>{empresa}</b> representa —la empresa que más las matriculó en {anio1} y {anio2}—: {marcas}.", {
            empresa: f.empresa,
            anio1: f.anio - 1,
            anio2: f.anio,
            marcas: marcasDelImportador.length ? marcasDelImportador.join(", ") : t("ninguna con matriculación todavía"),
          })}
        </NotaDato>
      )}
    </>
  );
}

function Panel({
  titulo, nota, children,
}: { titulo: string; nota?: string; children: React.ReactNode }) {
  return (
    <Card className="mt-3">
      <CardHeader>
        <CardTitle>{titulo}</CardTitle>
        {nota ? <p className="text-xs text-muted-foreground">{nota}</p> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">{children}</CardContent>
    </Card>
  );
}
