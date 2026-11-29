import { N_, type T } from "@/lib/i18n/traducir";
import type { Formatos } from "@/lib/i18n/formatos";
import type { Aviso, EstadoLote, VistaLote } from "@/lib/cargas/almacen";

/**
 * Lo que el procesador escribe (códigos y datos) pasado a frases de la pantalla,
 * en el idioma de quien mira. Si aparece un código que acá no está, se muestra el
 * texto en castellano que mandó el procesador.
 */

export const NOMBRE_FUENTE: Record<string, string> = {
  matriculacion: N_("Matriculaciones"),
  movilidad: N_("Matriculaciones por combustible"),
  localidad: N_("Matriculaciones por localidad"),
  importacion: N_("Importación"),
  nev: N_("Importación de energía nueva (NEV)"),
  camion: N_("Importación de camiones"),
};

export const ETIQUETA_ESTADO: Record<EstadoLote, string> = {
  borrador: N_("Sin revisar"),
  en_cola: N_("En cola"),
  procesando: N_("Trabajando"),
  para_revisar: N_("Lista para publicar"),
  bloqueada: N_("No se puede publicar"),
  publicada: N_("Publicada"),
  deshecha: N_("Deshecha"),
  descartada: N_("Descartada"),
  error: N_("Con error"),
};

/** Lo que está haciendo el servidor, según el pedido en vuelo. */
export function enMarcha(lote: VistaLote, t: T): string {
  switch (lote.pedido?.accion) {
    case "publicar":
      return t("Publicando en el tablero…");
    case "deshacer":
      return t("Volviendo a como estaba antes…");
    case "descartar":
      return t("Descartando…");
    default:
      return t("Revisando los archivos en el servidor. Suele tardar menos de un minuto.");
  }
}

/** El nombre de una fuente o de un tipo de archivo, en el idioma de la pantalla. */
export function nombreFuente(clave: string, t: T): string {
  const nombre = NOMBRE_FUENTE[clave];
  return nombre ? t(nombre) : clave;
}

/** «2026-10» → «Oct 2026». */
export function mes(periodo: string | null | undefined, fmt: Formatos): string {
  return periodo ? fmt.etiquetaCorte(periodo) : "—";
}

export function textoAviso(aviso: Aviso, t: T, fmt: Formatos): string {
  const d = (aviso.datos ?? {}) as Record<string, unknown>;
  const s = (k: string) => String(d[k] ?? "");
  const fuente = () => nombreFuente(s("fuente"), t);
  const unidades = (k: string) => fmt.formatUnidades(Number(d[k] ?? 0));
  const periodo = (k: string) => mes(d[k] as string | null, fmt);
  const archivo = s("archivo");
  switch (aviso.codigo) {
    case "incompleto":
      return t("«{archivo}» no llegó completo: sacalo y subilo de nuevo.", { archivo });
    case "no_es_excel":
      return t("«{archivo}» no es un Excel (.xlsx).", { archivo });
    case "muy_grande":
      return t("«{archivo}» es demasiado grande.", { archivo });
    case "no_se_abre":
      return t("No se pudo abrir «{archivo}».", { archivo });
    case "informe":
      return t("«{archivo}» es el informe estadístico de CADAM: acá van solo los archivos de detalle.", { archivo });
    case "desconocido":
      return t("No reconozco «{archivo}»: no es ninguno de los seis archivos de CADAM (le faltan columnas: {faltan}).", { archivo, faltan: s("faltan") });
    case "duplicado": {
      const [a = "", b = ""] = (d.archivos as string[] | undefined) ?? [];
      return t("Hay dos archivos de {tipo}: «{a}» y «{b}». Dejá solo uno.", { tipo: nombreFuente(s("tipo"), t), a, b });
    }
    case "falta":
      return t("Falta el archivo de {tipo} y no hay uno anterior: subilo también.", { tipo: nombreFuente(s("tipo"), t) });
    case "sin_fechas":
      return t("No encontré fechas en los archivos de CADAM.");
    case "anterior":
      return t("Estos archivos llegan hasta {periodo}: son anteriores a lo que ya está publicado ({actual}).", { periodo: periodo("periodo"), actual: periodo("actual") });
    case "enlace":
      return t("Hay algo raro en la carpeta de cargas: avisá a quien administra el tablero.");
    case "ingest":
      return t("La ingesta falló: {detalle}", { detalle: s("detalle") });
    case "retrocede":
      return t("Con estos archivos, {fuente} terminaría en {hasta}, y hoy llega a {hoy}.", { fuente: fuente(), hasta: periodo("hasta"), hoy: periodo("hoy") });
    case "desaparece":
      return t("Con estos archivos desaparece {mes} de {fuente}.", { mes: periodo("mes"), fuente: fuente() });
    case "sin_cambios":
      return t("No hay nada nuevo: con estos archivos los datos quedan iguales.");
    case "mes_cambia":
      return t("{fuente}: {mes} pasa de {antes} a {despues} unidades.", { fuente: fuente(), mes: periodo("mes"), antes: unidades("antes"), despues: unidades("despues") });
    case "caracteres":
      return t("«{valor}» trae los signos < o >: corregilo en el Excel y volvé a subirlo.", { valor: s("valor") });
    case "vacia":
      return t("No hay ningún archivo en esta carga.");
    default:
      return aviso.texto;
  }
}

/** El error que dejó el procesador en el último pedido. */
export function textoError(lote: VistaLote, t: T): string | null {
  const { codigo, mensaje } = lote.procesador;
  if (!codigo && !mensaje) return null;
  const mensajes: Record<string, string> = {
    sin_revision: t("Primero hay que revisar la carga."),
    cambio: t("Los datos publicados cambiaron después de revisar: revisá de nuevo."),
    no_es_la_ultima: t("Solo se puede deshacer la última publicación."),
    cambio_despues: t("Los datos cambiaron después de esta publicación (por ejemplo, una carga hecha por fuera de la web): no se puede deshacer desde acá."),
    trabado: t("El servidor falló dos veces con esta carga. Avisá a quien administra el tablero."),
    otra_revision: t("La revisión cambió después de que la miraste: revisá de nuevo antes de publicar."),
    interno: t("El procesador falló. El detalle quedó en el registro del servidor."),
    enlace: t("Hay algo raro en la carpeta de cargas: avisá a quien administra el tablero."),
  };
  return (codigo && mensajes[codigo]) || mensaje || null;
}
