/**
 * Texto de los datos adentro de HTML armado a mano. Los tooltips de ECharts se
 * pintan con innerHTML, y desde la carga web las marcas, modelos y localidades
 * salen de un Excel que alguien sube: sin escapar, un `<img onerror>` en una
 * celda se ejecutaba con la sesión de quien miraba el gráfico.
 */
export function escaparHtml(valor: unknown): string {
  return String(valor ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
